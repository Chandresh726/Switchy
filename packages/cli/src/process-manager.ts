import { open } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

import { isRecordedProcessActive } from "../../../lib/runtime/process-identity.js";
import { RUNTIME_VERSION_PATTERN } from "../../../lib/runtime/release-version.js";
import {
  DEFAULT_HOSTNAME,
  SHUTDOWN_TIMEOUT_MS,
  STARTUP_TIMEOUT_MS,
} from "./config.js";
import {
  processIsAlive,
  readJsonFile,
  removeFile,
  withDirectoryLock,
  writeJsonFileAtomic,
} from "./files.js";
import { predatesCurrentBoot } from "./lifecycle-state.js";
import { rotateLog } from "./logs.js";
import { runtimeEnvironment } from "./startup-environment.js";
import type { ProcessRecord, SwitchyPaths } from "./types.js";

export async function readProcessRecord(
  paths: SwitchyPaths
): Promise<ProcessRecord | null> {
  const record = await readJsonFile<ProcessRecord>(paths.processRecord)
    .catch(() => null);
  if (
    !record
    || record.schemaVersion !== 1
    || !Number.isInteger(record.pid)
    || record.pid <= 0
    || typeof record.instanceId !== "string"
    || record.instanceId.length === 0
    || typeof record.version !== "string"
    || !RUNTIME_VERSION_PATTERN.test(record.version)
    || record.hostname !== DEFAULT_HOSTNAME
    || !Number.isInteger(record.port)
    || record.port < 1
    || record.port > 65_535
    || !Number.isFinite(Date.parse(record.startedAt))
  ) {
    return null;
  }
  return record;
}

export async function fetchLiveness(record: ProcessRecord): Promise<{
  status: "live";
  version: string;
  instanceId: string | null;
} | null> {
  try {
    const response = await fetch(
      `http://${record.hostname}:${record.port}/api/health/live`,
      { signal: AbortSignal.timeout(2_000) }
    );
    if (!response.ok) return null;
    const value = await response.json() as {
      status?: unknown;
      version?: unknown;
      instanceId?: unknown;
    };
    if (value.status !== "live" || typeof value.version !== "string") return null;
    return {
      status: "live",
      version: value.version,
      instanceId: typeof value.instanceId === "string" ? value.instanceId : null,
    };
  } catch {
    return null;
  }
}

function runtimeLockPath(paths: SwitchyPaths, pid: number): string {
  return path.join(paths.runtime, "coordination", `.switchy-runtime-${pid}.json`);
}

export async function getRunningProcess(
  paths: SwitchyPaths
): Promise<{ record: ProcessRecord; live: Awaited<ReturnType<typeof fetchLiveness>> } | null> {
  const record = await readProcessRecord(paths);
  if (!record || predatesCurrentBoot(record.startedAt) || !processIsAlive(record.pid)) return null;
  const live = await fetchLiveness(record);
  if (live && live.instanceId === record.instanceId && live.version === record.version) {
    return { record, live };
  }
  const active = await isRecordedProcessActive({
    pid: record.pid,
    startedAt: record.startedAt,
    entrypoint: "server.js",
    instanceId: record.instanceId,
    switchyHome: paths.root,
  }, "process-record");
  if (!active) return null;
  if (live && (live.instanceId !== record.instanceId || live.version !== record.version)) {
    throw new Error("The recorded port belongs to another application instance");
  }
  return { record, live };
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!processIsAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return !processIsAlive(pid);
}

async function signalProcessTree(
  pid: number,
  signal: "SIGTERM" | "SIGKILL"
): Promise<void> {
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, signal);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      try {
        process.kill(pid, signal);
      } catch (fallbackError) {
        if ((fallbackError as NodeJS.ErrnoException).code !== "ESRCH") {
          throw fallbackError;
        }
      }
      return;
    }
  }

  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      "taskkill",
      [
        "/PID",
        String(pid),
        "/T",
        "/F",
      ],
      { stdio: "ignore", windowsHide: true }
    );
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0 || !processIsAlive(pid)) resolve();
      else reject(new Error(`taskkill exited with code ${code}`));
    });
  });
}

export async function stopSwitchy(
  paths: SwitchyPaths,
  force = false
): Promise<boolean> {
  const running = await getRunningProcess(paths);
  if (!running) return false;
  if (
    !force
    && (
      !running.live
      || running.live.instanceId !== running.record.instanceId
    )
  ) {
    throw new Error(
      "The recorded process could not be verified as Switchy. Re-run with stop --force."
    );
  }

  await signalProcessTree(
    running.record.pid,
    force ? "SIGKILL" : "SIGTERM"
  );
  if (!(await waitForExit(running.record.pid, SHUTDOWN_TIMEOUT_MS))) {
    throw new Error("Switchy did not stop in time. Re-run with stop --force.");
  }
  await removeFile(paths.processRecord);
  await removeFile(runtimeLockPath(paths, running.record.pid));
  return true;
}

async function waitUntilReady(record: ProcessRecord): Promise<void> {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!processIsAlive(record.pid)) {
      throw new Error("Switchy exited before becoming ready");
    }
    try {
      const response = await fetch(
        `http://${record.hostname}:${record.port}/api/health/ready`,
        { signal: AbortSignal.timeout(2_000) }
      );
      if (response.ok) {
        const live = await fetchLiveness(record);
        if (live?.instanceId === record.instanceId && live.version === record.version) return;
      }
    } catch {
      // The server may still be starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Switchy did not become ready within 60 seconds");
}

export async function startSwitchyProcess({
  paths,
  runtimeDirectory,
  version,
  port,
  foreground,
  candidate = false,
}: {
  paths: SwitchyPaths;
  runtimeDirectory: string;
  version: string;
  port: number;
  foreground: boolean;
  candidate?: boolean;
}): Promise<ProcessRecord> {
  const instanceId = randomUUID();
  const environment: NodeJS.ProcessEnv = {
    ...await runtimeEnvironment(paths),
    ...(candidate ? { SWITCHY_UPDATE_CANDIDATE: "1" } : { SWITCHY_UPDATE_CANDIDATE: "" }),
    NODE_ENV: "production",
    HOSTNAME: DEFAULT_HOSTNAME,
    PORT: String(port),
    SWITCHY_HOME: paths.root,
    SWITCHY_INSTANCE_ID: instanceId,
    SWITCHY_MACOS_NOTIFICATION_HELPER: path.join(
      runtimeDirectory,
      "bin",
      "Switchy Notifications.app",
      "Contents",
      "MacOS",
      "SwitchyNotifier"
    ),
    PLAYWRIGHT_BROWSERS_PATH: paths.playwright,
  };
  const serverPath = path.join(runtimeDirectory, "server.js");
  if (!foreground) await rotateLog(paths.logFile);
  const logHandle = foreground
    ? null
    : await open(paths.logFile, "a", 0o600);
  const child = spawn(process.execPath, [serverPath], {
    cwd: runtimeDirectory,
    detached: true,
    env: environment,
    stdio: foreground
      ? "inherit"
      : ["ignore", logHandle!.fd, logHandle!.fd],
    windowsHide: !foreground,
  });
  const exited = new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => code === 0 || code === null ? resolve() : reject(new Error(`Switchy exited with code ${code}`)));
  });
  // Startup observes failure through readiness. Keep an early exit from becoming
  // an unhandled rejection before a foreground caller starts waiting.
  void exited.catch(() => undefined);
  await logHandle?.close();
  if (!child.pid) throw new Error("Switchy did not return a process ID");

  const record: ProcessRecord = {
    schemaVersion: 1,
    pid: child.pid,
    instanceId,
    version,
    hostname: DEFAULT_HOSTNAME,
    port,
    startedAt: new Date().toISOString(),
  };
  try {
    await writeJsonFileAtomic(paths.processRecord, record);

    if (foreground) {
      const terminate = () => { void signalProcessTree(record.pid, "SIGTERM").catch(console.error); };
      process.once("SIGINT", terminate);
      process.once("SIGTERM", terminate);
      const completion = exited.finally(async () => {
        process.removeListener("SIGINT", terminate);
        process.removeListener("SIGTERM", terminate);
        await withDirectoryLock(paths.startLock, async () => {
          const current = await readProcessRecord(paths);
          if (current?.instanceId === record.instanceId) {
            await removeFile(paths.processRecord);
            await removeFile(runtimeLockPath(paths, record.pid));
          }
        });
      });
      void completion.catch(() => undefined);
      foregroundProcesses.set(record.instanceId, completion);
    } else {
      child.unref();
    }
    await waitUntilReady(record);
    return record;
  } catch (error) {
    if (processIsAlive(record.pid)) {
      await signalProcessTree(record.pid, "SIGTERM");
      if (!(await waitForExit(record.pid, SHUTDOWN_TIMEOUT_MS))) {
        await signalProcessTree(record.pid, "SIGKILL");
        if (!(await waitForExit(record.pid, SHUTDOWN_TIMEOUT_MS))) {
          throw new Error(
            `Switchy failed to start and process ${record.pid} could not be stopped`,
            { cause: error }
          );
        }
      }
    }
    await removeFile(paths.processRecord);
    await removeFile(runtimeLockPath(paths, record.pid));
    throw error;
  }
}

const foregroundProcesses = new Map<string, Promise<void>>();

export async function waitForForegroundExit(record: ProcessRecord): Promise<void> {
  const completion = foregroundProcesses.get(record.instanceId);
  if (!completion) return;
  try { await completion; } finally { foregroundProcesses.delete(record.instanceId); }
}
