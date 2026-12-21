import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { writeJsonFileAtomicSync } from "../runtime/atomic-file";
import { buildProcessLockMetadata, isRecordedProcessActiveSync } from "../runtime/process-identity";

export type SwitchyEnvironment = "development" | "production";

const SWITCHY_LAYOUT_VERSION = 1;

const DATA_DIRECTORY = "data";
const PRODUCTION_DIRECTORY = "production";
const DEVELOPMENT_DIRECTORY = "development";
const RUNTIME_DIRECTORY = "runtime";
const LAYOUT_FILE = "layout.json";
const LAYOUT_LOCK_DIRECTORY = "layout.lock";
const LAYOUT_LOCK_OWNER_FILE = "owner.json";
const INVALID_LAYOUT_LOCK_GRACE_MS = 30_000;
const LAYOUT_LOCK_TIMEOUT_MS = 60_000;
const LEGACY_COORDINATION_SUFFIX = ".coordination";
const DATA_ARTIFACTS = [
  "switchy.db",
  "switchy.db-shm",
  "switchy.db-wal",
  "uploads",
  "encryption.secret",
] as const;

interface LayoutLockOwner {
  pid: number;
  token: string;
  startedAt?: string | number;
  processStartedAt?: string | number;
  executablePath?: string;
  entrypoint?: string;
  instanceId?: string;
  switchyHome?: string;
}

function joinRuntimePath(...segments: string[]): string {
  return path.join(/* turbopackIgnore: true */ ...segments);
}

function assertRegularDirectory(directoryPath: string, label: string): void {
  if (!existsSync(directoryPath)) return;
  const stats = lstatSync(directoryPath);
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new Error(`${label} must be a regular directory`);
  }
}

function assertNoLegacyLayoutArtifacts(rootDirectory: string): void {
  const legacyPaths = [
    ...DATA_ARTIFACTS.map((name) => joinRuntimePath(rootDirectory, name)),
    ...DATA_ARTIFACTS.map((name) => joinRuntimePath(rootDirectory, "dev", name)),
    `${rootDirectory}${LEGACY_COORDINATION_SUFFIX}`,
  ];
  const detected = legacyPaths.find((candidate) => existsSync(candidate));
  if (detected) {
    throw new Error(
      `Unsupported legacy pre-v1 Switchy layout detected at ${detected}. ` +
      "Automatic pre-v1 layout migration has been retired; migrate with Switchy v1.3.x before starting."
    );
  }
}

export function getSwitchyRootDirectory(
  homeDirectory = os.homedir(),
  configuredRoot = process.env.SWITCHY_HOME
): string {
  const override = configuredRoot?.trim();
  if (!override) {
    return joinRuntimePath(homeDirectory, ".switchy");
  }
  if (!path.isAbsolute(override)) {
    throw new Error("SWITCHY_HOME must be an absolute path");
  }
  return path.normalize(override);
}

export function getEnvironmentDataDirectory(
  environment: SwitchyEnvironment,
  rootDirectory = getSwitchyRootDirectory()
): string {
  return joinRuntimePath(
    rootDirectory,
    DATA_DIRECTORY,
    environment === "production" ? PRODUCTION_DIRECTORY : DEVELOPMENT_DIRECTORY
  );
}

export function getRuntimeDirectory(
  rootDirectory = getSwitchyRootDirectory()
): string {
  return joinRuntimePath(
    rootDirectory,
    RUNTIME_DIRECTORY
  );
}

function readLayoutLockOwner(lockDirectory: string): LayoutLockOwner | null {
  try {
    const value = JSON.parse(
      readFileSync(
        joinRuntimePath(lockDirectory, LAYOUT_LOCK_OWNER_FILE),
        "utf8"
      )
    ) as Partial<LayoutLockOwner>;
    if (
      !Number.isInteger(value.pid)
      || (value.pid ?? 0) <= 0
      || typeof value.token !== "string"
      || value.token.length === 0
    ) {
      return null;
    }
    return value as LayoutLockOwner;
  } catch {
    return null;
  }
}

function acquireLayoutLock(
  rootDirectory: string,
  timeoutMs: number
): () => void {
  const lockDirectory = joinRuntimePath(
    getRuntimeDirectory(rootDirectory),
    LAYOUT_LOCK_DIRECTORY
  );
  const token = randomUUID();
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      mkdirSync(lockDirectory, { mode: 0o700 });
      writeJsonFileAtomicSync(
        joinRuntimePath(lockDirectory, LAYOUT_LOCK_OWNER_FILE),
        buildProcessLockMetadata({ token })
      );
      return () => {
        if (readLayoutLockOwner(lockDirectory)?.token === token) {
          rmSync(lockDirectory, { recursive: true, force: true });
        }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const owner = readLayoutLockOwner(lockDirectory);
      let lockAgeMs: number;
      try {
        lockAgeMs = Date.now() - lstatSync(lockDirectory).mtimeMs;
      } catch (lockError) {
        if ((lockError as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw lockError;
      }
      if (
        (owner && !isRecordedProcessActiveSync(owner, "lock-owner"))
        || (!owner && lockAgeMs > INVALID_LAYOUT_LOCK_GRACE_MS)
      ) {
        rmSync(lockDirectory, { recursive: true, force: true });
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error("Timed out waiting for Switchy layout initialization");
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

export function ensureSwitchyLayoutSync(
  rootDirectory = getSwitchyRootDirectory(),
  lockTimeoutMs = LAYOUT_LOCK_TIMEOUT_MS
): void {
  assertRegularDirectory(rootDirectory, "Switchy home");
  mkdirSync(rootDirectory, { recursive: true, mode: 0o700 });
  const runtimeDirectory = getRuntimeDirectory(rootDirectory);
  assertRegularDirectory(runtimeDirectory, "Switchy layout path");
  mkdirSync(runtimeDirectory, { recursive: true, mode: 0o700 });
  const releaseLayoutLock = acquireLayoutLock(rootDirectory, lockTimeoutMs);
  try {
    assertNoLegacyLayoutArtifacts(rootDirectory);

    for (const directory of [
      joinRuntimePath(rootDirectory, DATA_DIRECTORY),
      getEnvironmentDataDirectory("production", rootDirectory),
      getEnvironmentDataDirectory("development", rootDirectory),
      joinRuntimePath(rootDirectory, "app"),
      joinRuntimePath(rootDirectory, "app", "versions"),
      joinRuntimePath(rootDirectory, "logs"),
      joinRuntimePath(rootDirectory, "cache"),
      joinRuntimePath(rootDirectory, "cache", "downloads"),
      joinRuntimePath(rootDirectory, "cache", "playwright"),
      joinRuntimePath(rootDirectory, "update-snapshots"),
    ]) {
      assertRegularDirectory(directory, "Switchy layout path");
      mkdirSync(directory, { recursive: true, mode: 0o700 });
    }

    writeJsonFileAtomicSync(
      joinRuntimePath(rootDirectory, LAYOUT_FILE),
      { version: SWITCHY_LAYOUT_VERSION }
    );
  } finally {
    releaseLayoutLock();
  }
}
