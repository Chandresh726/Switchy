import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { APP_VERSION } from "@/lib/constants";
import * as atomicFile from "@/lib/runtime/atomic-file";
import { writeJsonFileAtomic } from "@/lib/runtime/atomic-file";
import { hasValidLaunchRecord, verifyLaunchRecord } from "@/lib/runtime/launch-record";

let root: string;
afterEach(async () => { vi.useRealTimers(); vi.unstubAllEnvs(); if (root) await rm(root, { recursive: true, force: true }); });

it("admits only the process whose launch identity and build version were published", async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "switchy-launch-record-"));
  vi.stubEnv("SWITCHY_HOME", root);
  vi.stubEnv("SWITCHY_INSTANCE_ID", "candidate");
  await mkdir(path.join(root, "runtime"));
  const file = path.join(root, "runtime/process.json");
  await writeJsonFileAtomic(file, { pid: process.pid, instanceId: "candidate", version: APP_VERSION });
  await expect(verifyLaunchRecord()).resolves.toBeUndefined();
  await expect(hasValidLaunchRecord({ requireInstanceId: true })).resolves.toBe(true);

  await writeJsonFileAtomic(file, { pid: process.pid, instanceId: "candidate", version: "0.0.0-mismatch" });
  await expect(hasValidLaunchRecord({ requireInstanceId: true })).resolves.toBe(false);

  await writeJsonFileAtomic(file, { pid: process.pid, instanceId: "candidate" });
  await expect(hasValidLaunchRecord({ requireInstanceId: true })).resolves.toBe(false);

  await writeJsonFileAtomic(file, { pid: process.pid, instanceId: "another-instance", version: APP_VERSION });
  const read = vi.spyOn(atomicFile, "readJsonFile").mockResolvedValue({ pid: process.pid, instanceId: "another-instance", version: APP_VERSION });
  vi.useFakeTimers();
  try {
    const rejected = expect(verifyLaunchRecord()).rejects.toThrow("launcher did not publish");
    await vi.advanceTimersByTimeAsync(3000);
    await rejected;
  } finally { read.mockRestore(); }
});
