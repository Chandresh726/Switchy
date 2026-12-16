import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { Socket } from "node:net";
import path from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const CAFFEINATE_PATH = "/usr/bin/caffeinate";
const MAX_RESTART_DELAY_MS = 30_000;

export interface DeviceSleepInhibitorLease {
  release(): Promise<void>;
}

export interface DeviceSleepInhibitor {
  acquire(): Promise<DeviceSleepInhibitorLease>;
}

type SpawnProcess = (command: string, args: string[]) => ChildProcess;
type ConfirmAssertion = (child: ChildProcess) => Promise<boolean>;

async function confirmAssertion(child: ChildProcess): Promise<boolean> {
  if (!child.pid) return false;
  const deadline = Date.now() + 2_000;
  do {
    const { stdout } = await execute("/usr/bin/pmset", ["-g", "assertions"], { timeout: 2_000 });
    if (stdout.split("\n").some((line) =>
      line.includes(`pid ${child.pid}(caffeinate):`) && line.includes("PreventUserIdleSystemSleep")
    )) return true;
    if (child.exitCode !== null || child.killed) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  return false;
}

class ProcessDeviceSleepInhibitor implements DeviceSleepInhibitor {
  constructor(
    private readonly start: (() => ChildProcess) | undefined,
    private readonly confirm: ConfirmAssertion
  ) {}

  async acquire(): Promise<DeviceSleepInhibitorLease> {
    const start = this.start;
    if (!start) return { release: async () => undefined };

    let activeProcess: ChildProcess | null = null;
    let restartTimer: ReturnType<typeof setTimeout> | null = null;
    let restartDelayMs = 1_000;
    let released = false;

    const stopProcess = (child: ChildProcess | null) => {
      if (!child || child.killed || child.exitCode !== null) return;
      try {
        child.kill();
      } catch (error) {
        console.warn("[DeviceSleepInhibitor] Failed to stop sleep assertion:", error);
      }
    };

    const scheduleRestart = () => {
      if (released || restartTimer || activeProcess) return;
      restartTimer = setTimeout(() => {
        restartTimer = null;
        void startAssertion();
      }, restartDelayMs);
      restartTimer.unref();
      restartDelayMs = Math.min(MAX_RESTART_DELAY_MS, restartDelayMs * 2);
    };

    const startAssertion = async () => {
      if (released || activeProcess) return;
      let child: ChildProcess | null = null;
      try {
        child = start();
        activeProcess = child;
        const current = child;
        const spawned = new Promise<void>((resolve, reject) => {
          current.once("spawn", resolve);
          current.once("error", reject);
          current.once("exit", () => reject(new Error("Sleep inhibitor exited before acquisition")));
        });
        const onFailure = () => {
          if (released || activeProcess !== current) return;
          activeProcess = null;
          console.warn("[DeviceSleepInhibitor] Helper exited; restoring sleep protection.");
          stopProcess(current);
          scheduleRestart();
        };
        current.once("exit", onFailure);
        current.once("error", onFailure);
        current.unref();
        await spawned;
        if (released || activeProcess !== current) return;
        const confirmed = await this.confirm(current);
        if (released || activeProcess !== current) return;
        if (!confirmed) throw new Error("The host did not confirm the sleep assertion");
        restartDelayMs = 1_000;
      } catch (error) {
        if (child && activeProcess !== child) return;
        if (activeProcess === child) {
          activeProcess = null;
          stopProcess(child);
        }
        if (!released) {
          console.warn("[DeviceSleepInhibitor] Failed to start sleep assertion:", error);
          scheduleRestart();
        }
      }
    };

    await startAssertion();
    return {
      release: async () => {
        if (released) return;
        released = true;
        if (restartTimer) clearTimeout(restartTimer);
        restartTimer = null;
        const child = activeProcess;
        activeProcess = null;
        stopProcess(child);
      },
    };
  }
}

export class CaffeinateDeviceSleepInhibitor extends ProcessDeviceSleepInhibitor {
  constructor(
    platform: NodeJS.Platform = process.platform,
    spawnProcess: SpawnProcess = (command, args) => spawn(command, args, { stdio: "ignore" }),
    confirm: ConfirmAssertion = confirmAssertion
  ) {
    // The assertion is also bounded to the server lifetime if it crashes.
    super(platform === "darwin" ? () => spawnProcess(CAFFEINATE_PATH, ["-i", "-w", String(process.pid)]) : undefined, confirm);
  }
}

function windowsHelperPath(): string {
  return path.join(process.cwd(), "bin", "switchy-sleep-inhibitor.exe");
}

export function supportsDeviceSleepInhibition(): boolean {
  if (process.platform === "darwin") return existsSync(CAFFEINATE_PATH);
  return process.platform === "win32" && existsSync(windowsHelperPath());
}

async function confirmWindowsAssertion(child: ChildProcess): Promise<boolean> {
  const output = child.stdout;
  if (!output) return false;

  return new Promise((resolve) => {
    let line = "";
    const finish = (confirmed: boolean) => {
      clearTimeout(timeout);
      child.off("exit", onExit);
      output.destroy();
      resolve(confirmed);
    };
    const onExit = () => finish(false);
    const timeout = setTimeout(onExit, 2_000);
    child.once("exit", onExit);
    output.on("data", (chunk: Buffer) => {
      line += chunk.toString();
      if (line.includes("\n") || line.length > 16) finish(line.trim() === "ready");
    });
  });
}

export function createDeviceSleepInhibitor(): DeviceSleepInhibitor {
  if (process.platform === "win32") {
    const helper = windowsHelperPath();
    return new ProcessDeviceSleepInhibitor(existsSync(helper) ? () => {
      const child = spawn(helper, [], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
      // Keep the pipe open for the assertion without preventing server exit.
      if (child.stdin instanceof Socket) child.stdin.unref();
      return child;
    } : undefined, confirmWindowsAssertion);
  }
  return new CaffeinateDeviceSleepInhibitor();
}
