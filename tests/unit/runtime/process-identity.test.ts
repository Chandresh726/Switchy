import { afterEach, describe, expect, it, vi } from "vitest";

const childProcessMocks = vi.hoisted(() => ({
  execFile: vi.fn(),
  execFileSync: vi.fn(),
}));

vi.mock("node:child_process", async (original) => ({
  ...await original<typeof import("node:child_process")>(),
  execFile: childProcessMocks.execFile,
  execFileSync: childProcessMocks.execFileSync,
}));

import {
  buildProcessLockMetadata,
  isRecordedProcessActive,
  isRecordedProcessActiveSync,
} from "@/lib/runtime/process-identity";

const originalPlatform = process.platform;

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", {
    value: platform,
    configurable: true,
  });
}

function mockExecResults(
  stdout: string,
  error: (Error & { code?: number | string; status?: number }) | null = null
): void {
  childProcessMocks.execFile.mockImplementation((
    _file: string,
    _args: unknown,
    _options: unknown,
    callback?: (err: Error | null, stdout: string, stderr: string) => void
  ) => {
    const cb = typeof _options === "function" ? (_options as typeof callback) : callback;
    cb?.(error, stdout, error ? "command failed" : "");
    return {};
  });

  childProcessMocks.execFileSync.mockImplementation(() => {
    if (error) {
      throw Object.assign(error, { stdout, stderr: "command failed" });
    }
    return stdout;
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  childProcessMocks.execFile.mockReset();
  childProcessMocks.execFileSync.mockReset();
  setPlatform(originalPlatform);
});

describe("process identity verification", () => {
  it("returns false for dead PIDs (ESRCH) without shelling out", async () => {
    const esrch = Object.assign(new Error("ESRCH"), { code: "ESRCH" });
    vi.spyOn(process, "kill").mockImplementation(() => { throw esrch; });

    await expect(isRecordedProcessActive({
      pid: 5684,
      startedAt: new Date().toISOString(),
    }, "runtime-lock")).resolves.toBe(false);
    expect(childProcessMocks.execFile).not.toHaveBeenCalled();
  });

  it("rejects PID reuse by t3-resource-monitor.exe on Windows even when process.kill succeeds or throws EPERM", async () => {
    setPlatform("win32");
    const lockStartedAt = new Date(Date.now() - 60_000).toISOString();
    const reusedCreatedAt = Date.now() - 5_000;

    mockExecResults(JSON.stringify({
      ProcessId: 5684,
      Name: "t3-resource-monitor.exe",
      ExecutablePath: null,
      CommandLine: null,
      CreationDateMs: reusedCreatedAt,
    }));

    // Case 1: process.kill throws EPERM
    const eperm = Object.assign(new Error("EPERM"), { code: "EPERM" });
    vi.spyOn(process, "kill").mockImplementation(() => { throw eperm; });
    await expect(isRecordedProcessActive({
      pid: 5684,
      startedAt: lockStartedAt,
    }, "runtime-lock")).resolves.toBe(false);

    // Case 2: process.kill succeeds (same user)
    vi.spyOn(process, "kill").mockImplementation(() => true);
    mockExecResults(JSON.stringify({
      ProcessId: 5684,
      Name: "t3-resource-monitor.exe",
      ExecutablePath: "C:\\Tools\\t3-resource-monitor.exe",
      CommandLine: "C:\\Tools\\t3-resource-monitor.exe --watch",
      CreationDateMs: Date.now() - 120_000,
    }));
    await expect(isRecordedProcessActive({
      pid: 5684,
      startedAt: lockStartedAt,
    }, "runtime-lock")).resolves.toBe(false);
  });

  it("never treats unverified EPERM as an active runtime", async () => {
    setPlatform("win32");
    const eperm = Object.assign(new Error("EPERM"), { code: "EPERM" });
    vi.spyOn(process, "kill").mockImplementation(() => { throw eperm; });

    // Unavailable inspection
    mockExecResults("", new Error("WMI unavailable"));
    await expect(isRecordedProcessActive({
      pid: 5684,
      startedAt: new Date().toISOString(),
    }, "runtime-lock")).resolves.toBe(false);

    // Node process with inaccessible commandLine/executablePath on a legacy lock
    mockExecResults(JSON.stringify({
      ProcessId: 5684,
      Name: "node.exe",
      ExecutablePath: null,
      CommandLine: null,
      CreationDateMs: Date.now() - 120_000,
    }));
    await expect(isRecordedProcessActive({
      pid: 5684,
      startedAt: new Date().toISOString(),
    }, "runtime-lock")).resolves.toBe(false);
  });

  it("rejects another unrelated Node process reusing the PID", async () => {
    setPlatform("win32");
    vi.spyOn(process, "kill").mockImplementation(() => true);
    const lockStartedAt = new Date(Date.now() - 30_000).toISOString();

    mockExecResults(JSON.stringify({
      ProcessId: 5684,
      Name: "node.exe",
      ExecutablePath: "C:\\Program Files\\nodejs\\node.exe",
      CommandLine: "\"C:\\Program Files\\nodejs\\node.exe\" C:\\other-app\\worker.js",
      CreationDateMs: Date.now() - 60_000,
    }));

    // Legacy lock
    await expect(isRecordedProcessActive({
      pid: 5684,
      startedAt: lockStartedAt,
    }, "runtime-lock")).resolves.toBe(false);

    // Enriched lock
    await expect(isRecordedProcessActive({
      pid: 5684,
      startedAt: lockStartedAt,
      processStartedAt: new Date(Date.now() - 31_000).toISOString(),
      executablePath: "C:\\Users\\kchan\\.switchy\\app\\host\\node-24.24.0.exe",
      entrypoint: "C:\\Users\\kchan\\.switchy\\app\\versions\\1.3.33\\server.js",
      switchyHome: "C:\\Users\\kchan\\.switchy",
    }, "runtime-lock")).resolves.toBe(false);
  });

  it("accepts backward-compatible legacy locks for active Switchy runtimes on Windows and POSIX", async () => {
    vi.spyOn(process, "kill").mockImplementation(() => true);
    const lockStartedAt = new Date(Date.now() - 5_000).toISOString();

    setPlatform("win32");
    mockExecResults(JSON.stringify({
      ProcessId: 17744,
      Name: "node-24.24.0.exe",
      ExecutablePath: "C:\\Users\\kchan\\.switchy\\app\\host\\node-24.24.0.exe",
      CommandLine: "C:\\Users\\kchan\\.switchy\\app\\host\\node-24.24.0.exe C:\\Users\\kchan\\.switchy\\app\\versions\\1.3.32\\server.js",
      CreationDateMs: Date.now() - 60_000,
    }));
    await expect(isRecordedProcessActive({
      pid: 17744,
      startedAt: lockStartedAt,
    }, "runtime-lock")).resolves.toBe(true);

    // Branded POSIX Switchy title from brandStandaloneServer
    setPlatform("darwin");
    const psTime = new Date(Date.now() - 60_000).toString().slice(0, 24);
    mockExecResults(`${psTime} Switchy\n`);
    await expect(isRecordedProcessActive({
      pid: 17744,
      startedAt: lockStartedAt,
    }, "runtime-lock")).resolves.toBe(true);
  });

  it("verifies enriched lock metadata and distinguishes Switchy homes", async () => {
    setPlatform("win32");
    vi.spyOn(process, "kill").mockImplementation(() => true);
    const procStart = Date.now() - 60_000;

    mockExecResults(JSON.stringify({
      ProcessId: 9001,
      Name: "node-24.24.0.exe",
      ExecutablePath: "C:\\Users\\kchan\\.switchy\\app\\host\\node-24.24.0.exe",
      CommandLine: "C:\\Users\\kchan\\.switchy\\app\\host\\node-24.24.0.exe C:\\Users\\kchan\\.switchy\\app\\versions\\1.3.33\\server.js",
      CreationDateMs: procStart,
    }));

    await expect(isRecordedProcessActive({
      pid: 9001,
      startedAt: new Date(procStart + 1_000).toISOString(),
      processStartedAt: new Date(procStart).toISOString(),
      executablePath: "C:\\Users\\kchan\\.switchy\\app\\host\\node-24.24.0.exe",
      entrypoint: "C:\\Users\\kchan\\.switchy\\app\\versions\\1.3.33\\server.js",
      switchyHome: "C:\\Users\\kchan\\.switchy",
    }, "runtime-lock")).resolves.toBe(true);

    await expect(isRecordedProcessActive({
      pid: 9001,
      startedAt: new Date(procStart + 1_000).toISOString(),
      processStartedAt: new Date(procStart).toISOString(),
      executablePath: "C:\\Users\\kchan\\.switchy\\app\\host\\node-24.24.0.exe",
      entrypoint: "C:\\OtherHome\\.switchy\\app\\versions\\1.3.33\\server.js",
      switchyHome: "C:\\OtherHome\\.switchy",
    }, "runtime-lock")).resolves.toBe(false);
  });

  it("supports synchronous verification for legacy layout migration checks", () => {
    setPlatform("win32");
    const eperm = Object.assign(new Error("EPERM"), { code: "EPERM" });
    vi.spyOn(process, "kill").mockImplementation(() => { throw eperm; });
    mockExecResults(JSON.stringify({
      ProcessId: 5684,
      Name: "t3-resource-monitor.exe",
      ExecutablePath: null,
      CommandLine: null,
      CreationDateMs: Date.now() - 1_000,
    }));

    expect(isRecordedProcessActiveSync({
      pid: 5684,
      startedAt: new Date(Date.now() - 60_000).toISOString(),
    }, "runtime-lock")).toBe(false);
  });

  it("builds enriched process lock metadata with backward-compatible fields", () => {
    const metadata = buildProcessLockMetadata({ token: "abc" });
    expect(metadata).toMatchObject({
      pid: process.pid,
      token: "abc",
      executablePath: process.execPath,
    });
    expect(Number.isFinite(Date.parse(metadata.startedAt))).toBe(true);
    expect(Number.isFinite(Date.parse(metadata.processStartedAt))).toBe(true);
  });
});
