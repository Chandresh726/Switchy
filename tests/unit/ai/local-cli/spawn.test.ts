import { spawn } from "node:child_process";

import { describe, expect, it } from "vitest";

import { terminateLocalCLI } from "@/lib/ai/local-cli/spawn";

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

describe("terminateLocalCLI", () => {
  it.skipIf(process.platform !== "win32")(
    "terminates the CLI process and any descendants on Windows",
    async () => {
      const parent = spawn(
        process.execPath,
        [
          "-e",
          [
            "const { spawn } = require('node:child_process');",
            "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
            "process.stdout.write(String(child.pid));",
            "process.on('SIGTERM', () => {});",
            "setInterval(() => {}, 1000);",
          ].join(" "),
        ],
        { stdio: ["ignore", "pipe", "ignore"], windowsHide: true }
      );
      let childPid: number | undefined;
      try {
        const spawnedChildPid = await new Promise<number>((resolve, reject) => {
          let output = "";
          parent.stdout.on("data", (chunk: Buffer) => {
            output += chunk.toString("utf8");
            const parsed = Number(output.trim());
            if (Number.isInteger(parsed) && parsed > 0) resolve(parsed);
          });
          parent.once("error", reject);
          parent.once("exit", (code) => {
            if (!output.trim()) reject(new Error(`Parent exited early with ${code}`));
          });
        });
        childPid = spawnedChildPid;

        expect(parent.pid).toBeDefined();
        expect(processIsAlive(parent.pid!)).toBe(true);
        expect(processIsAlive(spawnedChildPid)).toBe(true);

        terminateLocalCLI(parent);

        await expect.poll(() => processIsAlive(parent.pid!), { timeout: 5_000 }).toBe(false);
        await expect.poll(() => processIsAlive(spawnedChildPid), { timeout: 5_000 }).toBe(false);
      } finally {
        if (parent.pid && processIsAlive(parent.pid)) process.kill(parent.pid);
        if (childPid && processIsAlive(childPid)) process.kill(childPid);
      }
    }
  );
});
