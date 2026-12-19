import path from "node:path";

import { APP_VERSION } from "@/lib/constants";
import { getSwitchyRootDirectory } from "@/lib/state/layout";

import { readJsonFile } from "./atomic-file";

interface LaunchRecord {
  pid: number;
  instanceId: string;
  version?: string;
}

function isMatchingLaunchRecord(
  record: LaunchRecord | null,
  instanceId: string,
  requireVersion: boolean
): boolean {
  if (!record || record.pid !== process.pid || record.instanceId !== instanceId) {
    return false;
  }
  if (typeof record.version === "string" && record.version.length > 0) {
    return record.version === APP_VERSION;
  }
  return !requireVersion;
}

export async function hasValidLaunchRecord(
  options: { requireInstanceId?: boolean; requireVersion?: boolean } = {}
): Promise<boolean> {
  const instanceId = process.env.SWITCHY_INSTANCE_ID;
  if (!instanceId) return !options.requireInstanceId;
  const file = path.join(getSwitchyRootDirectory(), "runtime/process.json");
  const record = await readJsonFile<LaunchRecord>(file).catch(() => null);
  const requireVersion = options.requireVersion ?? Boolean(options.requireInstanceId);
  return isMatchingLaunchRecord(record, instanceId, requireVersion);
}

/** A detached candidate must not open SQLite after its launcher died before publication. */
export async function verifyLaunchRecord(): Promise<void> {
  const instanceId = process.env.SWITCHY_INSTANCE_ID;
  if (!instanceId) return;
  for (let attempt = 0; attempt < 40; attempt++) {
    if (await hasValidLaunchRecord()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("The launcher did not publish this Switchy instance; startup was stopped");
}
