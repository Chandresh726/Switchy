import {
  spawn,
  type ChildProcess,
  type ChildProcessByStdio,
  type SpawnOptions,
  type SpawnOptionsWithStdioTuple,
  type StdioNull,
  type StdioPipe,
} from "node:child_process";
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
    ...options,
    shell: false,
  });
}
