import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import { getSwitchyRootDirectory } from "@/lib/state/layout";
import { supportsNativeNotifications } from "@/lib/notifications/native-notifier";

import { supportsDeviceSleepInhibition } from "./device-sleep-inhibitor";
import { isDirectoryLockHeld } from "./file-lock";
import { lifecycleFiles, readPreferences, readUpdateState } from "./lifecycle-state";
import { supportsStartupRegistration } from "./startup-platform";
import { enqueueUpdateRequest } from "./update-requests";

const execute = promisify(execFile);

function paths() {
  const root = getSwitchyRootDirectory();
  return { root, runtime: path.join(root, "runtime"), app: path.join(root, "app") };
}

export function isLifecycleSupported(): boolean {
  return process.env.NODE_ENV === "production" && existsSync(path.join(process.cwd(), "bin/lifecycle.cjs"));
}

export async function getLifecycleStatus() {
  const statePaths = paths();
  const supported = isLifecycleSupported();
  const [startupSupported, managerRunning, preferences, update] = await Promise.all([
    supported && supportsStartupRegistration(),
    supported && isDirectoryLockHeld(lifecycleFiles(statePaths).supervisorLock),
    readPreferences(statePaths),
    readUpdateState(statePaths),
  ]);
  return {
    supported, startupSupported, managerRunning, preferences, update,
    keepAwakeSupported: supportsDeviceSleepInhibition(),
    nativeNotificationsSupported: supportsNativeNotifications(),
  };
}

export async function changeLifecyclePreferences(changes: Record<string, boolean>): Promise<void> {
  if (!(await getLifecycleStatus()).supported) throw new Error("Startup and updates require a packaged production build");
  await execute(process.execPath, [path.join(process.cwd(), "bin/lifecycle.cjs"), "configure", JSON.stringify(changes)], {
    env: { ...process.env, SWITCHY_HOME: getSwitchyRootDirectory() }, timeout: 30_000,
  });
}

export async function requestLifecycleUpdate(action: "check" | "download" | "install"): Promise<void> {
  if (!(await getLifecycleStatus()).supported) throw new Error("Updates require a packaged production build");
  const state = await readUpdateState(paths());
  await enqueueUpdateRequest(paths(), action, action === "check" ? undefined : state.latestVersion ?? undefined);
}
