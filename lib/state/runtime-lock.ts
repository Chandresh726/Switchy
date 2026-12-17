import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { buildProcessLockMetadata, isRecordedProcessActive } from "../runtime/process-identity";
import { getStateCoordinationDir } from "./paths";

const RUNTIME_LOCK_PREFIX = ".switchy-runtime-";
const RUNTIME_LOCK_SUFFIX = ".json";
const RESTORE_LOCK_DIRECTORY = "restore.lock";
const RESTORE_OWNER_FILE = "owner.json";
const registeredLocks = new Set<string>();

const processLockSchema = z.object({
  pid: z.number().int().positive(),
  startedAt: z.iso.datetime(),
  processStartedAt: z.iso.datetime().optional(),
  executablePath: z.string().min(1).optional(),
  entrypoint: z.string().min(1).optional(),
  instanceId: z.string().min(1).optional(),
  switchyHome: z.string().min(1).optional(),
});

type ProcessLockData = z.infer<typeof processLockSchema>;

function runtimeLockPath(coordinationDirectory: string, pid: number): string {
  return path.join(
    coordinationDirectory,
    `${RUNTIME_LOCK_PREFIX}${pid}${RUNTIME_LOCK_SUFFIX}`
  );
}

function restoreLockPath(coordinationDirectory: string): string {
  return path.join(coordinationDirectory, RESTORE_LOCK_DIRECTORY);
}

function writeLockFileAtomicSync(lockPath: string, payload: unknown): void {
  const temporaryPath = `${lockPath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporaryPath, `${JSON.stringify(payload)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    renameSync(temporaryPath, lockPath);
  } finally {
    rmSync(temporaryPath, { force: true });
  }
}

type ReadLockResult =
  | { status: "missing" }
  | { status: "invalid" }
  | { status: "valid"; data: ProcessLockData };

async function readProcessLock(lockPath: string): Promise<ReadLockResult> {
  try {
    const contents = await readFile(lockPath, "utf8");
    const parsed = processLockSchema.safeParse(JSON.parse(contents) as unknown);
    return parsed.success
      ? { status: "valid", data: parsed.data }
      : { status: "invalid" };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { status: "missing" };
    }
    return { status: "invalid" };
  }
}

export function registerRuntimeLock(
  coordinationDirectory = getStateCoordinationDir()
): () => void {
  mkdirSync(coordinationDirectory, { recursive: true, mode: 0o700 });
  const exclusiveRestoreLock = restoreLockPath(coordinationDirectory);
  if (existsSync(exclusiveRestoreLock)) {
    throw new Error("Local state restore is in progress; application startup was stopped");
  }

  const lockPath = runtimeLockPath(coordinationDirectory, process.pid);
  if (!registeredLocks.has(lockPath)) {
    writeLockFileAtomicSync(lockPath, buildProcessLockMetadata());
    if (existsSync(exclusiveRestoreLock)) {
      rmSync(lockPath, { force: true });
      throw new Error("Local state restore is in progress; application startup was stopped");
    }
    registeredLocks.add(lockPath);
    process.once("exit", () => {
      rmSync(lockPath, { force: true });
      registeredLocks.delete(lockPath);
    });
  }

  return () => {
    rmSync(lockPath, { force: true });
    registeredLocks.delete(lockPath);
  };
}

async function acquireExclusiveDirectory(coordinationDirectory: string): Promise<string> {
  const exclusiveRestoreLock = restoreLockPath(coordinationDirectory);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const candidateDirectory = path.join(
      coordinationDirectory,
      `.restore-lock-candidate-${randomUUID()}`
    );
    await mkdir(candidateDirectory, { mode: 0o700 });
    try {
      await writeFile(
        path.join(candidateDirectory, RESTORE_OWNER_FILE),
        `${JSON.stringify(buildProcessLockMetadata())}\n`,
        { mode: 0o600 }
      );
      await rename(candidateDirectory, exclusiveRestoreLock);
      return exclusiveRestoreLock;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && code !== "ENOTEMPTY" && !(code === "EPERM" && existsSync(exclusiveRestoreLock))) {
        throw error;
      }

      const existingOwner = await readProcessLock(
        path.join(exclusiveRestoreLock, RESTORE_OWNER_FILE)
      );
      if (
        existingOwner.status === "valid"
        && await isRecordedProcessActive(existingOwner.data, "lock-owner")
      ) {
        throw new Error("Another local state restore is already in progress");
      }
      await rm(exclusiveRestoreLock, { recursive: true, force: true });
    } finally {
      await rm(candidateDirectory, { recursive: true, force: true });
    }
  }
  throw new Error("Unable to acquire the local state restore lock");
}

export async function acquireRestoreLock(
  coordinationDirectory: string
): Promise<() => Promise<void>> {
  await mkdir(coordinationDirectory, { recursive: true, mode: 0o700 });
  const exclusiveRestoreLock = await acquireExclusiveDirectory(coordinationDirectory);
  try {
    const entries = await readdir(coordinationDirectory);
    const runtimeLocks = entries.filter(
      (name) => name.startsWith(RUNTIME_LOCK_PREFIX) && name.endsWith(RUNTIME_LOCK_SUFFIX)
    );
    for (const lockName of runtimeLocks) {
      const lockPath = path.join(coordinationDirectory, lockName);
      const parsed = await readProcessLock(lockPath);
      if (parsed.status === "missing") continue;
      if (parsed.status === "invalid") {
        throw new Error(`Cannot verify application shutdown because ${lockName} is invalid`);
      }
      if (await isRecordedProcessActive(parsed.data, "runtime-lock")) {
        throw new Error("Switchy is running. Stop the application before restoring local state");
      }
      await rm(lockPath, { force: true });
    }
  } catch (error) {
    await rm(exclusiveRestoreLock, { recursive: true, force: true });
    throw error;
  }

  let released = false;
  return async () => {
    if (released) return;
    released = true;
    await rm(exclusiveRestoreLock, { recursive: true, force: true });
  };
}
