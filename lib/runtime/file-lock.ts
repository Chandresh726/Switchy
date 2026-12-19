import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { syncDirectory } from "./atomic-file";
import { buildProcessLockMetadata, isRecordedProcessActive } from "./process-identity";

export { processIsAlive } from "./process-identity";

const LOCK_TIMEOUT_MS = 60_000;
const INVALID_LOCK_GRACE_MS = 30_000;
const WIN32_READDIR_RETRY_DELAYS_MS = [15, 30, 60, 100];
const OWNER_FILE = /^owner(?:-[a-f0-9-]+)?\.json$/u;

function isTransientWin32DirectoryError(error: NodeJS.ErrnoException): boolean {
  return process.platform === "win32" && (error.code === "EPERM" || error.code === "EBUSY");
}

interface LockOwner {
  pid: number;
  token: string;
  startedAt?: string | number;
  processStartedAt?: string | number;
  executablePath?: string;
  entrypoint?: string;
  instanceId?: string;
  switchyHome?: string;
}

async function readLockOwner(directory: string, name: string): Promise<LockOwner | null> {
  return readFile(path.join(directory, name), "utf8")
    .then((value) => JSON.parse(value) as LockOwner)
    .catch(() => null);
}

function isValidOwner(owner: LockOwner | null): owner is LockOwner {
  return !!owner && Number.isInteger(owner.pid) && owner.pid > 0;
}

export async function isDirectoryLockHeld(directory: string): Promise<boolean> {
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const name of names.filter((name) => OWNER_FILE.test(name))) {
    const owner = await readLockOwner(directory, name);
    if (isValidOwner(owner) && await isRecordedProcessActive(owner, "lock-owner")) return true;
  }
  return false;
}

export class LockBusyError extends Error {}

async function removeEmptyDirectory(directory: string): Promise<void> {
  await rmdir(directory).catch((error: NodeJS.ErrnoException) => {
    const allowed = ["ENOENT", "ENOTEMPTY", "EEXIST", ...(process.platform === "win32" ? ["EPERM", "EBUSY"] : [])];
    if (!allowed.includes(error.code ?? "")) throw error;
  });
}

async function readLockDirectoryForReclaim(
  lockPath: string,
  deadline: number
): Promise<string[] | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await readdir(lockPath);
    } catch (error) {
      const errno = error as NodeJS.ErrnoException;
      if (errno.code === "ENOENT") return null;
      const delayMs = WIN32_READDIR_RETRY_DELAYS_MS[attempt];
      const remainingMs = deadline - Date.now();
      if (!isTransientWin32DirectoryError(errno) || delayMs === undefined || remainingMs <= 0) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(delayMs, remainingMs)));
    }
  }
}

async function reclaimStaleLock(lockPath: string, deadline: number): Promise<void> {
  const names = await readLockDirectoryForReclaim(lockPath, deadline);
  if (names === null) return;
  const lockStats = await stat(lockPath).catch(() => null);
  if (names.length === 0 && lockStats && Date.now() - lockStats.mtimeMs < INVALID_LOCK_GRACE_MS) return;
  for (const name of names) {
    if (!OWNER_FILE.test(name)) continue;
    const ownerPath = path.join(lockPath, name);
    const owner = await readLockOwner(lockPath, name);
    const stale = isValidOwner(owner)
      ? !(await isRecordedProcessActive(owner, "lock-owner"))
      : lockStats && Date.now() - lockStats.mtimeMs > INVALID_LOCK_GRACE_MS;
    if (stale) await unlink(ownerPath).catch((error: NodeJS.ErrnoException) => {
      const ignored = error.code === "ENOENT" || isTransientWin32DirectoryError(error);
      if (!ignored) throw error;
    });
  }
  // Never recursively remove a published lock. A competing reclaimer may
  // already have acquired it; its unique owner file makes rmdir fail safely.
  await removeEmptyDirectory(lockPath);
}

export async function removeFile(filePath: string): Promise<void> {
  try { await unlink(filePath); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  await syncDirectory(path.dirname(filePath)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

export async function withDirectoryLock<T>(
  lockPath: string,
  operation: () => Promise<T>,
  { timeoutMs = LOCK_TIMEOUT_MS }: { timeoutMs?: number } = {}
): Promise<T> {
  await mkdir(path.dirname(lockPath), { recursive: true, mode: 0o700 });
  const token = randomUUID();
  const ownerName = `owner-${token}.json`;
  const candidate = `${lockPath}.candidate-${token}`;
  await mkdir(candidate, { mode: 0o700 });
  let acquired = false;
  try {
    await writeFile(
      path.join(candidate, ownerName),
      JSON.stringify(buildProcessLockMetadata({ token })),
      { mode: 0o600 }
    );
    const deadline = Date.now() + timeoutMs;
    while (true) {
      try {
        // Publish a populated directory atomically, with no ownerless window.
        await rename(candidate, lockPath);
        acquired = true;
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(code ?? "")) throw error;
        if (code === "EPERM" && !(await stat(lockPath).catch(() => null))) {
          if (!(process.platform === "win32" && await stat(path.dirname(lockPath)).catch(() => null))) {
            throw error;
          }
        } else {
          await reclaimStaleLock(lockPath, deadline);
          if (!(await stat(lockPath).catch(() => null)) && Date.now() < deadline) {
            continue;
          }
        }
        if (Date.now() >= deadline) throw new LockBusyError(`Timed out waiting for ${path.basename(lockPath)}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    return await operation();
  } finally {
    if (acquired) {
      await unlink(path.join(lockPath, ownerName)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      await removeEmptyDirectory(lockPath);
    } else {
      await rm(candidate, { recursive: true, force: true });
    }
  }
}
