import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Script } from "node:vm";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { createTempDirectoryTracker } from "@test/helpers/temp-directory";

import { readJsonFile, withDirectoryLock, writeJsonFileAtomic } from "../../../packages/cli/src/files";
import { compareVersions, lifecycleFiles, readPreferences } from "../../../packages/cli/src/lifecycle-state";
import { ensureSwitchyDirectories, getSwitchyPaths } from "../../../packages/cli/src/paths";
import { installHost, startupPlist } from "../../../packages/cli/src/startup";
import { downloadUpdate, installUpdate, recoverInterruptedUpdate } from "../../../packages/cli/src/updater";

const processManager = vi.hoisted(() => ({
  getRunningProcess: vi.fn(), stopSwitchy: vi.fn(), startSwitchyProcess: vi.fn(), fetchLiveness: vi.fn(),
}));
vi.mock("../../../packages/cli/src/process-manager", () => processManager);
vi.mock("../../../packages/cli/src/cleanup", async (original) => {
  const actual = await original<typeof import("../../../packages/cli/src/cleanup")>();
  return { ...actual, pruneInstallArtifacts: vi.fn(actual.pruneInstallArtifacts) };
});
vi.mock("../../../packages/cli/src/release", () => ({
  installRuntime: vi.fn(async (_version, paths) => path.join(paths.versions, "1.1.0")),
  setCurrentVersion: vi.fn(async (paths, version) => writeJsonFileAtomic(paths.currentVersion, { schemaVersion: 1, version })),
}));
vi.mock("../../../packages/cli/src/runtime", async (original) => ({
  ...await original<typeof import("../../../packages/cli/src/runtime")>(),
  ensurePlaywrightBrowser: vi.fn(), runDatabaseMigration: vi.fn(),
}));

const tempDirs = createTempDirectoryTracker("switchy-update-test-");
let root: string;
let paths: ReturnType<typeof getSwitchyPaths>;

beforeEach(async () => {
  vi.clearAllMocks();
  processManager.getRunningProcess.mockResolvedValue(null);
  root = await tempDirs.create();
  paths = getSwitchyPaths(root);
  await ensureSwitchyDirectories(paths);
  await mkdir(paths.productionData, { recursive: true });
  await mkdir(path.join(paths.versions, "1.1.0/bin"), { recursive: true });
  await writeFile(path.join(paths.versions, "1.1.0/bin/lifecycle.cjs"), "");
  await writeJsonFileAtomic(path.join(paths.versions, "1.1.0/switchy-runtime.json"), { lifecycleProtocol: 2 });
  await writeFile(path.join(paths.productionData, "switchy.db"), "before migration");
  await writeJsonFileAtomic(paths.currentVersion, { schemaVersion: 1, version: "1.0.0" });
});

describe("Switchy lifecycle", () => {
  it("defaults to explicit opt-in and compares versions numerically", async () => {
    expect(await readPreferences(paths)).toMatchObject({ startAtLogin: false, automaticUpdates: false });
    expect(compareVersions("1.10.0", "1.9.9")).toBe(1);
    expect(compareVersions("1.0.0", "1.0.1")).toBe(-1);
    expect(compareVersions("1.4.0-beta.1", "1.3.36")).toBe(1);
    expect(compareVersions("1.4.0-beta.2", "1.4.0-beta.10")).toBe(-1);
    expect(compareVersions("1.4.0", "1.4.0-beta.10")).toBe(1);
    expect(() => compareVersions("../unsafe", "1.0.0")).toThrow();
  });

  it("uses persistent paths and escapes the startup item without a shell", () => {
    const plist = startupPlist(getSwitchyPaths(path.join(root, "a & b's home")));
    expect(plist).toContain("a &amp; b&apos;s home");
    expect(plist).toContain(path.join("app", "host", "node"));
    expect(plist).not.toContain("npx");
    expect(plist).not.toContain("/bin/sh");
  });

  it("installs an automatic update when work is idle even if an older browser is open", async () => {
    await writeJsonFileAtomic(lifecycleFiles(paths).preferences, { ...await readPreferences(paths), automaticUpdates: true });
    const browserDirectory = path.join(paths.runtime, "browser-heartbeats");
    await mkdir(browserDirectory);
    await writeFile(path.join(browserDirectory, "tab"), "");
    processManager.getRunningProcess.mockResolvedValue({ record: { port: 6767, instanceId: "original" }, live: { instanceId: "original" } });
    vi.stubGlobal("fetch", vi.fn(async () => {
      const maintenance = await readJsonFile<{ phase?: string }>(lifecycleFiles(paths).maintenance);
      return Response.json({ idle: Boolean(maintenance), canDrain: true, draining: maintenance?.phase === "draining" });
    }));
    processManager.startSwitchyProcess.mockImplementationOnce(async () => {
      processManager.getRunningProcess.mockResolvedValue({ record: { instanceId: "candidate" } });
    });
    processManager.fetchLiveness.mockResolvedValue({ version: "1.1.0", instanceId: "candidate" });
    expect(await installUpdate(paths, "1.1.0", false)).toBe(true);
    expect(await readJsonFile(paths.currentVersion)).toMatchObject({ version: "1.1.0" });
    expect(processManager.stopSwitchy).toHaveBeenCalledOnce();
  });

  it("never installs an older or identical release", async () => {
    expect(await installUpdate(paths, "1.0.0", true)).toBe(false);
    expect(await installUpdate(paths, "0.9.9", true)).toBe(false);
  });

  it("fails closed when active work cannot be checked", async () => {
    processManager.getRunningProcess.mockResolvedValue({ record: { port: 6767, instanceId: "abc" }, live: { instanceId: "abc" } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("unavailable", { status: 503 })));
    await expect(installUpdate(paths, "1.1.0", true)).rejects.toThrow("Could not check");
    expect(processManager.stopSwitchy).not.toHaveBeenCalled();
  });

  it("restores both data and version after an interrupted migrated candidate", async () => {
    const snapshot = path.join(paths.updateSnapshots, "update-test");
    await mkdir(path.join(snapshot, "production"), { recursive: true });
    await writeFile(path.join(snapshot, "production/switchy.db"), "original database");
    await writeFile(path.join(paths.productionData, "switchy.db"), "incompatible migrated database");
    await writeJsonFileAtomic(lifecycleFiles(paths).transaction, {
      fromVersion: "1.0.0", toVersion: "1.1.0", snapshot, port: 6767, stage: "starting",
    });
    await writeJsonFileAtomic(lifecycleFiles(paths).maintenance, {});
    expect(await recoverInterruptedUpdate(paths)).toBe(true);
    expect(await readFile(path.join(paths.productionData, "switchy.db"), "utf8")).toBe("original database");
    expect(await readJsonFile(paths.currentVersion)).toMatchObject({ version: "1.0.0" });
    expect(await readJsonFile(lifecycleFiles(paths).state)).toMatchObject({ failedVersion: "1.1.0" });
    expect(await readJsonFile(lifecycleFiles(paths).transaction)).toBeNull();
  });

  it("preserves the gate and recovery record when the snapshot cannot be restored", async () => {
    await writeJsonFileAtomic(lifecycleFiles(paths).transaction, {
      fromVersion: "1.0.0", toVersion: "1.1.0", snapshot: "/invalid", stage: "starting",
    });
    await writeJsonFileAtomic(lifecycleFiles(paths).maintenance, {});
    await expect(recoverInterruptedUpdate(paths)).rejects.toThrow("Invalid update recovery");
    expect((await stat(lifecycleFiles(paths).maintenance)).isFile()).toBe(true);
    expect(await readJsonFile(lifecycleFiles(paths).transaction)).not.toBeNull();
  });

  it("keeps committed data after power loss between commit and cleanup", async () => {
    await writeFile(path.join(paths.productionData, "switchy.db"), "committed database");
    await writeJsonFileAtomic(lifecycleFiles(paths).transaction, {
      fromVersion: "1.0.0", toVersion: "1.1.0", stage: "committed", snapshot: null,
    });
    await writeJsonFileAtomic(lifecycleFiles(paths).maintenance, {});
    await recoverInterruptedUpdate(paths);
    expect(await readFile(path.join(paths.productionData, "switchy.db"), "utf8")).toBe("committed database");
    expect(processManager.stopSwitchy).not.toHaveBeenCalled();
  });
});

it("restores the previous database and restarts the previous runtime after migration failure", async () => {
  const { runDatabaseMigration } = await import("../../../packages/cli/src/runtime");
  vi.mocked(runDatabaseMigration).mockImplementationOnce(async () => {
    await writeFile(path.join(paths.productionData, "switchy.db"), "broken schema");
    throw new Error("migration failed");
  });
  await expect(installUpdate(paths, "1.1.0", true)).rejects.toThrow("migration failed");
  expect(await readFile(path.join(paths.productionData, "switchy.db"), "utf8")).toBe("before migration");
  expect(processManager.startSwitchyProcess).toHaveBeenCalledWith(expect.objectContaining({ version: "1.0.0" }));
  expect(await readJsonFile(lifecycleFiles(paths).transaction)).toBeNull();
  expect(await readJsonFile(lifecycleFiles(paths).state)).toMatchObject({ failedVersion: "1.1.0" });
});

it("closes admission before migration and commits before allowing new writes", async () => {
  const { pruneInstallArtifacts } = await import("../../../packages/cli/src/cleanup");
  vi.mocked(pruneInstallArtifacts).mockImplementationOnce(async () => {
    expect(await readJsonFile(lifecycleFiles(paths).maintenance)).toBeNull();
    expect(await readJsonFile(lifecycleFiles(paths).transaction)).toBeNull();
    expect(await readJsonFile(paths.currentVersion)).toMatchObject({ version: "1.1.0" });
    return { versions: [], downloads: [], snapshots: [] };
  });
  const { runDatabaseMigration } = await import("../../../packages/cli/src/runtime");
  vi.mocked(runDatabaseMigration).mockImplementationOnce(async () => {
    expect(await readJsonFile(lifecycleFiles(paths).maintenance)).not.toBeNull();
    expect(await readJsonFile(paths.currentVersion)).toMatchObject({ version: "1.0.0" });
    await writeFile(path.join(paths.productionData, "switchy.db"), "new schema");
  });
  processManager.startSwitchyProcess.mockImplementationOnce(async () => {
    expect(await readJsonFile(lifecycleFiles(paths).maintenance)).not.toBeNull();
    processManager.getRunningProcess.mockResolvedValue({ record: { instanceId: "candidate" } });
  });
  processManager.fetchLiveness.mockResolvedValue({ version: "1.1.0", instanceId: "candidate" });
  expect(await installUpdate(paths, "1.1.0", true)).toBe(true);
  expect(await readJsonFile(paths.currentVersion)).toMatchObject({ version: "1.1.0" });
  expect(await readJsonFile(lifecycleFiles(paths).maintenance)).toBeNull();
  expect(await readJsonFile(lifecycleFiles(paths).transaction)).toBeNull();
  expect(await readFile(path.join(paths.productionData, "switchy.db"), "utf8")).toBe("new schema");
});

it("does not prepare automatic updates without consent", async () => {
  const { installRuntime } = await import("../../../packages/cli/src/release");
  expect(await installUpdate(paths, "1.1.0", false)).toBe(false);
  expect(installRuntime).not.toHaveBeenCalled();
});

it("prepares updates during active work without entering maintenance", async () => {
  await writeJsonFileAtomic(lifecycleFiles(paths).preferences, { ...await readPreferences(paths), automaticUpdates: true });
  processManager.getRunningProcess.mockResolvedValue({ record: { port: 6767, instanceId: "abc" }, live: { instanceId: "abc" } });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ idle: false })));
  expect(await installUpdate(paths, "1.1.0", false)).toBe(false);
  expect(await readJsonFile(lifecycleFiles(paths).state)).toMatchObject({ phase: "waiting", downloadedVersion: "1.1.0" });
  expect(await readJsonFile(lifecycleFiles(paths).maintenance)).toBeNull();
  expect(processManager.stopSwitchy).not.toHaveBeenCalled();
});

it("keeps snapshot files independent from changes to the live data", async () => {
  const { createUpdateSnapshot } = await import("../../../packages/cli/src/runtime");
  await writeFile(path.join(paths.productionData, "encryption.secret"), "original secret");
  const snapshot = await createUpdateSnapshot(paths, "1.0.0", "1.1.0");
  expect(snapshot).not.toBeNull();
  await writeFile(path.join(paths.productionData, "switchy.db"), "new data");
  expect(await readFile(path.join(snapshot!, "production/switchy.db"), "utf8")).toBe("before migration");
  await writeFile(path.join(snapshot!, "production/encryption.secret"), "changed snapshot");
  expect(await readFile(path.join(paths.productionData, "encryption.secret"), "utf8")).toBe("original secret");
});

it("packages a syntactically valid supervisor without relying on the CLI installation", async () => {
  const host = lifecycleFiles(paths).host;
  await mkdir(host, { recursive: true });
  await writeFile(path.join(host, `node-${process.versions.node}${process.platform === "win32" ? ".exe" : ""}`), "fixture");
  expect(await installHost(paths, path.join(paths.versions, "1.1.0"))).toBe(true);
  const supervisor = await readFile(path.join(host, "supervisor.cjs"), "utf8");
  expect(() => new Script(supervisor)).not.toThrow();
  expect(supervisor).toContain("bin/lifecycle.cjs");
  await rm(paths.currentVersion);
  const spawn = vi.fn();
  const timer = vi.fn();
  new Script(supervisor).runInNewContext({
    require: (id: string) => id === "node:fs" ? fs : id === "node:path" ? path : { spawn },
    process: { env: { SWITCHY_HOME: root }, argv: [], once: vi.fn() },
    setTimeout: timer,
  });
  expect(spawn).not.toHaveBeenCalled();
  expect(timer).not.toHaveBeenCalled();
});

it("stages downloads without stopping the app or changing the selected version", async () => {
  await downloadUpdate(paths, "1.1.0");
  expect(processManager.stopSwitchy).not.toHaveBeenCalled();
  expect(processManager.startSwitchyProcess).not.toHaveBeenCalled();
  expect(await readJsonFile(paths.currentVersion)).toMatchObject({ version: "1.0.0" });
  expect(await readJsonFile(lifecycleFiles(paths).state)).toMatchObject({ phase: "ready", downloadedVersion: "1.1.0" });
});

it("waits for an orphaned migration before restoring its database", async () => {
  const snapshot = path.join(paths.updateSnapshots, "update-orphan");
  await mkdir(path.join(snapshot, "production"), { recursive: true });
  await writeFile(path.join(snapshot, "production/switchy.db"), "original");
  await writeFile(path.join(paths.productionData, "switchy.db"), "migration in progress");
  await writeJsonFileAtomic(lifecycleFiles(paths).transaction, {
    fromVersion: "1.0.0", toVersion: "1.1.0", snapshot, port: 6767, stage: "starting",
  });
  let entered!: () => void;
  let finish!: () => void;
  const active = new Promise<void>((resolve) => { entered = resolve; });
  const done = new Promise<void>((resolve) => { finish = resolve; });
  const migration = withDirectoryLock(path.join(paths.runtime, "migration.lock"), async () => { entered(); await done; });
  await active;
  const recovery = recoverInterruptedUpdate(paths);
  try {
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await readFile(path.join(paths.productionData, "switchy.db"), "utf8")).toBe("migration in progress");
  } finally { finish(); }
  await Promise.all([migration, recovery]);
  expect(await readFile(path.join(paths.productionData, "switchy.db"), "utf8")).toBe("original");
});

it.each([true, false])("honors an explicit stop during preparation, initially running=%s", async (running) => {
  const { requestRuntimeStop } = await import("../../../packages/cli/src/preferences");
  const { ensurePlaywrightBrowser, runDatabaseMigration } = await import("../../../packages/cli/src/runtime");
  await writeJsonFileAtomic(lifecycleFiles(paths).preferences, { ...await readPreferences(paths), running });
  vi.mocked(ensurePlaywrightBrowser).mockImplementationOnce(async () => { await requestRuntimeStop(paths); });
  expect(await installUpdate(paths, "1.1.0", true)).toBe(false);
  expect(runDatabaseMigration).not.toHaveBeenCalled();
  expect(processManager.startSwitchyProcess).not.toHaveBeenCalled();
  expect(await readJsonFile(paths.currentVersion)).toMatchObject({ version: "1.0.0" });
});

it("cleans up stale dead-PID runtime lock files during update and recovery", async () => {
  const coordinationDir = path.join(paths.runtime, "coordination");
  await mkdir(coordinationDir, { recursive: true });
  const deadLock = path.join(coordinationDir, ".switchy-runtime-2147483647.json");
  await writeJsonFileAtomic(deadLock, { pid: 2_147_483_647, startedAt: new Date().toISOString() });

  const snapshot = path.join(paths.updateSnapshots, "update-stale");
  await mkdir(path.join(snapshot, "production"), { recursive: true });
  await writeFile(path.join(snapshot, "production/switchy.db"), "original");
  await writeJsonFileAtomic(lifecycleFiles(paths).transaction, {
    fromVersion: "1.0.0", toVersion: "1.1.0", snapshot, port: 6767, stage: "starting",
  });
  await writeJsonFileAtomic(lifecycleFiles(paths).maintenance, {});

  expect(await recoverInterruptedUpdate(paths)).toBe(true);
  expect(fs.existsSync(deadLock)).toBe(false);
});

it("ignores and cleans up a runtime lock whose PID was reused by a non-Switchy process", async () => {
  const coordinationDir = path.join(paths.runtime, "coordination");
  await mkdir(coordinationDir, { recursive: true });

  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
    windowsHide: true,
  });
  try {
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    const staleLock = path.join(coordinationDir, `.switchy-runtime-${child.pid}.json`);
    await writeJsonFileAtomic(staleLock, {
      pid: child.pid,
      startedAt: new Date(Date.now() - 60_000).toISOString(),
    });

    const snapshot = path.join(paths.updateSnapshots, "update-reused-pid");
    await mkdir(path.join(snapshot, "production"), { recursive: true });
    await writeFile(path.join(snapshot, "production/switchy.db"), "original");
    await writeJsonFileAtomic(lifecycleFiles(paths).transaction, {
      fromVersion: "1.0.0", toVersion: "1.1.0", snapshot, port: 6767, stage: "starting",
    });
    await writeJsonFileAtomic(lifecycleFiles(paths).maintenance, {});

    expect(await recoverInterruptedUpdate(paths)).toBe(true);
    expect(fs.existsSync(staleLock)).toBe(false);

    // Also ensure installUpdate succeeds when a non-Switchy process reused the PID
    await writeJsonFileAtomic(staleLock, {
      pid: child.pid,
      startedAt: new Date().toISOString(),
      executablePath: path.join(paths.app, "host", "node-24.0.0"),
      entrypoint: path.join(paths.versions, "1.0.0", "server.js"),
    });
    processManager.startSwitchyProcess.mockImplementationOnce(async () => {
      processManager.getRunningProcess.mockResolvedValue({ record: { instanceId: "candidate" } });
    });
    processManager.fetchLiveness.mockResolvedValue({ version: "1.1.0", instanceId: "candidate" });

    expect(await installUpdate(paths, "1.1.0", true)).toBe(true);
    expect(fs.existsSync(staleLock)).toBe(false);
  } finally {
    if (child.pid && !child.killed) {
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
    }
  }
});

it("still blocks update when an active Switchy-compatible runtime lock is present", async () => {
  const coordinationDir = path.join(paths.runtime, "coordination");
  await mkdir(coordinationDir, { recursive: true });
  const activeLock = path.join(coordinationDir, `.switchy-runtime-${process.pid}.json`);
  await writeJsonFileAtomic(activeLock, {
    pid: process.pid,
    startedAt: new Date().toISOString(),
  });

  await expect(installUpdate(paths, "1.1.0", true)).rejects.toThrow("Another Switchy runtime is using local data");
  expect(fs.existsSync(activeLock)).toBe(true);
});

it("force-stops an unresponsive verified runtime during update recovery instead of wedging", async () => {
  const snapshot = path.join(paths.updateSnapshots, "update-unresponsive");
  await mkdir(path.join(snapshot, "production"), { recursive: true });
  await writeFile(path.join(snapshot, "production/switchy.db"), "original");
  await writeJsonFileAtomic(lifecycleFiles(paths).transaction, {
    fromVersion: "1.0.0", toVersion: "1.1.0", snapshot, port: 6767, stage: "starting",
  });
  processManager.getRunningProcess.mockResolvedValueOnce({
    record: { pid: 12345, instanceId: "candidate", port: 6767 },
    live: null,
  });

  expect(await recoverInterruptedUpdate(paths)).toBe(true);
  expect(processManager.stopSwitchy).toHaveBeenCalledWith(paths, true);
});
