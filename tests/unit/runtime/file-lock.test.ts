import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createTempDirectoryTracker } from "@test/helpers/temp-directory";

const { renameMock, readdirMock } = vi.hoisted(() => ({
  renameMock: vi.fn(),
  readdirMock: vi.fn(),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  readdirMock.mockImplementation(actual.readdir);
  return {
    ...actual,
    rename: renameMock,
    readdir: readdirMock,
  };
});

import { LockBusyError, withDirectoryLock } from "@/lib/runtime/file-lock";

describe("withDirectoryLock", () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

  afterEach(async () => {
    const actualFs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    renameMock.mockReset();
    readdirMock.mockReset();
    readdirMock.mockImplementation(actualFs.readdir);
    if (originalPlatform) {
      Object.defineProperty(process, "platform", originalPlatform);
    }
    await tempDirs.cleanup();
  });

  const tempDirs = createTempDirectoryTracker("switchy-lock-");

  it("times out instead of busy-spinning on repeated win32 EPERM when lockPath does not exist", async () => {
    const tempDir = await tempDirs.create("switchy-lock-eperm-");
    const lockPath = path.join(tempDir, "runtime.lock");
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });

    const epermError = Object.assign(new Error("operation not permitted"), {
      code: "EPERM",
    });
    renameMock.mockRejectedValue(epermError);

    const startedAt = Date.now();
    await expect(
      withDirectoryLock(lockPath, async () => "never", { timeoutMs: 250 })
    ).rejects.toBeInstanceOf(LockBusyError);
    const elapsedMs = Date.now() - startedAt;

    expect(elapsedMs).toBeGreaterThanOrEqual(200);
    expect(renameMock.mock.calls.length).toBeLessThan(20);
  });

  it("acquires and releases the lock normally", async () => {
    const actualFs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    renameMock.mockImplementation(actualFs.rename);
    const tempDir = await tempDirs.create("switchy-lock-ok-");
    const lockPath = path.join(tempDir, "runtime.lock");

    const value = await withDirectoryLock(lockPath, async () => "acquired");

    expect(value).toBe("acquired");
  });

  it("retries transient win32 EPERM from readdir during stale-lock reclaim", async () => {
    const actualFs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    renameMock.mockImplementation(actualFs.rename);
    const tempDir = await tempDirs.create("switchy-lock-readdir-transient-");
    const lockPath = path.join(tempDir, "stale.lock");
    await mkdir(lockPath);
    await writeFile(
      path.join(lockPath, "owner.json"),
      JSON.stringify({ pid: 2_147_483_647, token: "stale" })
    );
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });

    const epermError = Object.assign(new Error("operation not permitted"), {
      code: "EPERM",
    });
    readdirMock
      .mockRejectedValueOnce(epermError)
      .mockRejectedValueOnce(epermError)
      .mockImplementation(actualFs.readdir);

    const value = await withDirectoryLock(lockPath, async () => "reclaimed", {
      timeoutMs: 2_000,
    });

    expect(value).toBe("reclaimed");
    expect(readdirMock).toHaveBeenCalledTimes(3);
  });

  it("propagates persistent win32 EPERM from readdir during stale-lock reclaim", async () => {
    const actualFs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    renameMock.mockImplementation(actualFs.rename);
    const tempDir = await tempDirs.create("switchy-lock-readdir-persistent-");
    const lockPath = path.join(tempDir, "stale.lock");
    await mkdir(lockPath);
    await writeFile(
      path.join(lockPath, "owner.json"),
      JSON.stringify({ pid: 2_147_483_647, token: "stale" })
    );
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });

    const epermError = Object.assign(new Error("operation not permitted"), {
      code: "EPERM",
    });
    readdirMock.mockRejectedValue(epermError);

    const startedAt = Date.now();
    await expect(
      withDirectoryLock(lockPath, async () => "never", { timeoutMs: 5_000 })
    ).rejects.toMatchObject({ code: "EPERM" });

    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(readdirMock).toHaveBeenCalledTimes(5);
  });

  it("reclaims a stale lock and acquires immediately even when timeoutMs is 0", async () => {
    const actualFs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    renameMock.mockImplementation(actualFs.rename);
    const tempDir = await tempDirs.create("switchy-lock-stale-zero-");
    const lockPath = path.join(tempDir, "supervisor.lock");
    await mkdir(lockPath);
    await writeFile(
      path.join(lockPath, "owner-00000000-0000-0000-0000-000000000000.json"),
      JSON.stringify({ pid: 2_147_483_647, token: "stale" })
    );

    const value = await withDirectoryLock(lockPath, async () => "acquired-after-reclaim", {
      timeoutMs: 0,
    });

    expect(value).toBe("acquired-after-reclaim");
  });

  it("retries transient win32 EPERM from readdir during stale-lock reclaim when timeoutMs is 0", async () => {
    const actualFs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    renameMock.mockImplementation(actualFs.rename);
    const tempDir = await tempDirs.create("switchy-lock-readdir-zero-");
    const lockPath = path.join(tempDir, "supervisor.lock");
    await mkdir(lockPath);
    await writeFile(
      path.join(lockPath, "owner-00000000-0000-0000-0000-000000000000.json"),
      JSON.stringify({ pid: 2_147_483_647, token: "stale" })
    );
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });

    const epermError = Object.assign(new Error("operation not permitted"), {
      code: "EPERM",
    });
    readdirMock
      .mockRejectedValueOnce(epermError)
      .mockImplementation(actualFs.readdir);

    const value = await withDirectoryLock(lockPath, async () => "reclaimed-zero", {
      timeoutMs: 0,
    });

    expect(value).toBe("reclaimed-zero");
    expect(readdirMock).toHaveBeenCalledTimes(2);
  });
});
