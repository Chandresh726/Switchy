import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { getSwitchyRootDirectory } from "@/lib/state/layout";

import { processIsAlive } from "./process-identity";
import { processSingleton } from "./process-singleton";

function runtimeFile(name: string): string {
  return path.join(getSwitchyRootDirectory(), "runtime", name);
}

export function isUpdateMaintenance(): boolean {
  return getUpdatePhase() !== null;
}

export function isUpdateInstalling(): boolean {
  return getUpdatePhase() === "installing";
}

function getAIActivity() {
  return processSingleton("aiExecutionActivity", () => ({ active: 0 }));
}

export async function trackAIExecution<T>(execution: Promise<T>): Promise<T> {
  const activity = getAIActivity();
  activity.active += 1;
  try {
    return await execution;
  } finally {
    activity.active -= 1;
  }
}

export function hasActiveAIExecution(): boolean {
  return getAIActivity().active > 0;
}

function getUpdatePhase(): "draining" | "installing" | null {
  if (process.env.NODE_ENV !== "production") return null;
  try {
    const marker = JSON.parse(readFileSync(runtimeFile("update-maintenance.json"), "utf8"));
    if (marker?.phase !== "draining") return "installing";
    return marker.expiresAt > Date.now() && Number.isInteger(marker.pid) && marker.pid > 0
      && processIsAlive(marker.pid) ? "draining" : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return "installing";
  }
}

export function recordMutationActivity(): void {
  if (process.env.NODE_ENV !== "production") return;
  const file = runtimeFile("last-mutation");
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, "", { mode: 0o600 });
}

export function hasRecentMutation(): boolean {
  try {
    return Date.now() - statSync(runtimeFile("last-mutation")).mtimeMs < 60_000;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
