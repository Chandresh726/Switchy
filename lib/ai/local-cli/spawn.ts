import {
  spawn,
  type ChildProcess,
  type ChildProcessByStdio,
  type SpawnOptions,
  type SpawnOptionsWithStdioTuple,
  type StdioNull,
  type StdioPipe,
} from "node:child_process";
import path from "node:path";
import type { Readable, Writable } from "node:stream";

const NODE_SCRIPT_EXTENSION = /\.(?:mjs|cjs|js)$/iu;

/**
 * Resolves the executable and arguments so Node scripts work on Windows
 * without a shell, while native binaries still execute directly.
 */
function resolveSpawnInvocation(
  executable: string,
  args: readonly string[]
): { command: string; args: string[] } {
  if (process.platform === "win32" && NODE_SCRIPT_EXTENSION.test(executable)) {
    return { command: process.execPath, args: [executable, ...args] };
  }
  return { command: executable, args: [...args] };
}

export function spawnLocalCLI(
  executable: string,
  args: readonly string[],
  options: Omit<SpawnOptionsWithStdioTuple<StdioPipe, StdioPipe, StdioPipe>, "shell">
): ChildProcessByStdio<Writable, Readable, Readable>;
export function spawnLocalCLI(
  executable: string,
  args: readonly string[],
  options: Omit<SpawnOptionsWithStdioTuple<StdioNull, StdioPipe, StdioPipe>, "shell">
): ChildProcessByStdio<null, Readable, Readable>;
export function spawnLocalCLI(
  executable: string,
  args: readonly string[],
  options?: Omit<SpawnOptions, "shell">
): ChildProcess;
export function spawnLocalCLI(
  executable: string,
  args: readonly string[],
  options: Omit<SpawnOptions, "shell"> = {}
): ChildProcess {
  const invocation = resolveSpawnInvocation(executable, args);
  return spawn(invocation.command, invocation.args, {
    windowsHide: true,
    ...options,
    shell: false,
  });
}

/**
 * Terminates a local CLI process and any descendants it spawned. On Windows,
 * package-manager shims (such as nvm) start the real CLI as a grandchild, so
 * killing only the shim would leave the CLI server running in the background.
 */
export function terminateLocalCLI(
  child: ChildProcess | null | undefined,
  signal: NodeJS.Signals = "SIGTERM"
): void {
  if (!child?.pid) return;
  if (child.exitCode !== null || child.signalCode !== null) return;

  if (process.platform === "win32") {
    const systemRoot = process.env.SystemRoot ?? process.env.windir;
    const taskkill = systemRoot
      ? path.join(systemRoot, "System32", "taskkill.exe")
      : "taskkill";
    const killer = spawn(
      taskkill,
      ["/pid", String(child.pid), "/T", "/F"],
      { stdio: "ignore", windowsHide: true, shell: false }
    );
    killer.once("error", () => {
      child.kill(signal);
    });
    killer.unref();
    return;
  }

  child.kill(signal);
}
