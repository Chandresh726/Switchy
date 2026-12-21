import { execFile, spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
} from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const projectDirectory = process.cwd();
const target = process.env.SWITCHY_TARGET
  ?? `${process.platform}-${process.arch}`;
const runtimeArchive = path.join(
  projectDirectory,
  "dist",
  "release-assets",
  `switchy-${JSON.parse(
    await readFile(
      path.join(projectDirectory, "packages", "cli", "package.json"),
      "utf8"
    )
  ).version}-${target}.tar.gz`
);
const cli = path.join(projectDirectory, "packages", "cli", "dist", "cli.js");
const switchyHome = await mkdtemp(path.join(os.tmpdir(), "switchy-smoke-"));
const runtimeDirectory = path.join(switchyHome, "runtime-source");
const openCodeExecutable = path.join(
  projectDirectory,
  "tests",
  "fixtures",
  "ai",
  "fake-opencode-cli.mjs"
);
const openCodePidPath = path.join(switchyHome, "opencode.pid");
await mkdir(runtimeDirectory, { recursive: true });
await execute(
  "tar",
  ["-xzf", runtimeArchive, "-C", runtimeDirectory],
  { timeout: 120_000 }
);

async function availablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Unable to allocate a smoke-test port");
  }
  const { port } = address;
  await new Promise((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve())
  );
  return port;
}

const port = await availablePort();
const environment = {
  ...process.env,
  SWITCHY_HOME: switchyHome,
  SWITCHY_RUNTIME_SOURCE: runtimeDirectory,
  SWITCHY_SKIP_BROWSER_INSTALL: "1",
  SWITCHY_DISABLE_LIFECYCLE: "0",
  SWITCHY_OPENCODE_CLI_PATH: openCodeExecutable,
  SWITCHY_FAKE_OPENCODE_PID_PATH: openCodePidPath,
};

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

async function waitForProcessExit(pid, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!processIsAlive(pid)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (processIsAlive(pid)) {
    throw new Error(`OpenCode helper ${pid} did not stop with Switchy`);
  }
}

async function waitFor(check, message) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(message);
}

async function checkWindowsSleepHelper() {
  const executable = path.join(runtimeDirectory, "bin/switchy-sleep-inhibitor.exe");
  await new Promise((resolve, reject) => {
    const helper = spawn(executable, [], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
    let output = "";
    const timeout = setTimeout(() => helper.kill(), 5_000);
    helper.stdout.on("data", (chunk) => {
      output += chunk.toString();
      if (output.trim() === "ready") helper.stdin.end();
    });
    helper.once("error", (error) => { clearTimeout(timeout); reject(error); });
    helper.once("close", (code) => {
      clearTimeout(timeout);
      if (code === 0 && output.trim() === "ready") resolve();
      else reject(new Error("Windows did not grant or release the sleep assertion"));
    });
  });
}

const lifecycleUrl = `http://127.0.0.1:${port}/api/lifecycle`;
const supervisorLock = path.join(switchyHome, "runtime", "supervisor.lock");
let windowsStartupEnabled = false;
async function setStartup(enabled) {
  const response = await fetch(lifecycleUrl, {
    method: "PATCH",
    headers: { "content-type": "application/json", "x-switchy-request": "true" },
    body: JSON.stringify({ startAtLogin: enabled }),
  });
  if (!response.ok) throw new Error(`Could not ${enabled ? "enable" : "disable"} Windows startup`);
  const status = await response.json();
  if (status.preferences.startAtLogin !== enabled) throw new Error("Windows startup preference was not saved");
}

try {
  await execute(
    process.execPath,
    [cli, "start", "--port", String(port)],
    { env: environment, timeout: 120_000 }
  );
  const status = await execute(
    process.execPath,
    [cli, "status"],
    { env: environment, timeout: 30_000 }
  );
  if (!status.stdout.includes("is running")) {
    throw new Error(`Unexpected status output: ${status.stdout}`);
  }
  // A freshly installed runtime starts as an update candidate and transitions
  // through post-commit initialization after the maintenance barrier clears,
  // during which readiness can briefly report 503. Poll until it settles.
  let lastReadinessFailure = "no response";
  try {
    await waitFor(async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/health/ready`);
        if (response.ok) return true;
        lastReadinessFailure = `${response.status} ${await response.text()}`;
        return false;
      } catch (error) {
        lastReadinessFailure = error instanceof Error ? error.message : String(error);
        return false;
      }
    }, "Readiness did not become ready");
  } catch (error) {
    throw new Error(`Readiness did not become ready: ${lastReadinessFailure}`, { cause: error });
  }
  await waitFor(async () => {
    const lifecycle = await fetch(lifecycleUrl);
    return lifecycle.ok && (await lifecycle.json()).managerRunning === true;
  }, "The installed application did not start its lifecycle supervisor");
  if (target === "win32-x64") {
    const lifecycle = await (await fetch(lifecycleUrl)).json();
    if (!lifecycle.keepAwakeSupported || !lifecycle.startupSupported || lifecycle.nativeNotificationsSupported) {
      throw new Error(`Incorrect Windows host capabilities: ${JSON.stringify(lifecycle)}`);
    }
    await checkWindowsSleepHelper();
    windowsStartupEnabled = true;
    await setStartup(true);
    await setStartup(false);
    windowsStartupEnabled = false;
  }
  if (target.startsWith("darwin-")) {
    const notificationResponse = await fetch(
      `http://127.0.0.1:${port}/api/notifications/native`
    );
    const notificationStatus = await notificationResponse.json();
    if (
      !notificationResponse.ok
      || notificationStatus.success !== true
      || !["granted", "denied", "not_determined", "unavailable"]
        .includes(notificationStatus.permission)
    ) {
      throw new Error(
        `Unexpected native notification status: ${JSON.stringify(notificationStatus)}`
      );
    }
  }
  const guardedMutationResponse = await fetch(
    `http://127.0.0.1:${port}/api/jobs/0`,
    {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        origin: `http://127.0.0.1:${port}`,
        referer: `http://127.0.0.1:${port}/jobs/0`,
        "x-switchy-request": "true",
      },
      body: "{}",
    }
  );
  const guardedMutationResult = await guardedMutationResponse.json();
  if (
    guardedMutationResponse.status !== 400
    || guardedMutationResult.code !== "invalid_request"
  ) {
    throw new Error(
      `Loopback mutation guard returned ${guardedMutationResponse.status}: `
      + JSON.stringify(guardedMutationResult)
    );
  }
  const openCodeResponse = await fetch(
    `http://127.0.0.1:${port}/api/providers/local-cli/status?provider=opencode_cli`
  );
  if (!openCodeResponse.ok) {
    throw new Error(`OpenCode status returned ${openCodeResponse.status}`);
  }
  const openCodeStatus = await openCodeResponse.json();
  let openCodePid;
  if (openCodeStatus.status === "ready") {
    if (openCodeStatus.cliVersion !== "2.0.7") {
      throw new Error(
        `Unexpected OpenCode status: ${JSON.stringify(openCodeStatus)}`
      );
    }
    openCodePid = Number((await readFile(openCodePidPath, "utf8")).trim());
  } else if (
    process.platform !== "win32"
    || openCodeStatus.status !== "error"
    || openCodeStatus.selectable !== false
  ) {
    throw new Error(
      `Unexpected OpenCode status: ${JSON.stringify(openCodeStatus)}`
    );
  }
  await execute(
    process.execPath,
    [cli, "stop"],
    { env: environment, timeout: 30_000 }
  );
  if (openCodePid) await waitForProcessExit(openCodePid);
  const stopped = await execute(
    process.execPath,
    [cli, "status"],
    { env: environment, timeout: 30_000 }
  );
  if (!stopped.stdout.includes("is stopped")) {
    throw new Error(`Unexpected stopped output: ${stopped.stdout}`);
  }
} catch (error) {
  console.error("Runtime smoke check failed:", error);
  const logPath = path.join(switchyHome, "logs", "switchy.log");
  const log = await readFile(logPath, "utf8").catch(() => "");
  if (log) console.error(log.slice(-10_000));
  throw error;
} finally {
  if (windowsStartupEnabled) {
    await execute(process.execPath, [cli, "startup", "disable"], { env: environment, timeout: 30_000 }).catch(() => undefined);
  }
  await execute(
    process.execPath,
    [cli, "stop", "--force"],
    { env: environment, timeout: 30_000 }
  ).catch(() => undefined);
  await waitFor(async () => {
    return !await stat(supervisorLock).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
  }, "The lifecycle supervisor stayed active after Switchy stopped");
  await waitFor(async () => {
    try {
      await rm(switchyHome, { recursive: true, force: true });
      return true;
    } catch (error) {
      if (process.platform === "win32" && (error.code === "EPERM" || error.code === "EBUSY")) {
        return false;
      }
      throw error;
    }
  }, `Could not remove smoke-test directory ${switchyHome}`);
}
