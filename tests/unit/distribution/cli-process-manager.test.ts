import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { writeJsonFileAtomic } from "../../../packages/cli/src/files";
import { ensureSwitchyDirectories, getSwitchyPaths } from "../../../packages/cli/src/paths";
import { getRunningProcess, stopSwitchy } from "../../../packages/cli/src/process-manager";

const tempDirs: string[] = [];
const children: ChildProcess[] = [];

async function makeTempPaths() {
  const root = await mkdtemp(path.join(os.tmpdir(), "switchy-pm-test-"));
  tempDirs.push(root);
  const paths = getSwitchyPaths(root);
  await ensureSwitchyDirectories(paths);
  return paths;
}

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.pid && !child.killed) {
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
    }
  }
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

describe("Switchy CLI process manager", () => {
  it("cleans up the runtime lock file when stopSwitchy stops a process", async () => {
    const paths = await makeTempPaths();
    const coordinationDir = path.join(paths.runtime, "coordination");
    await mkdir(coordinationDir, { recursive: true });

    const serverScript = [
      "const http = require('node:http');",
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "const server = http.createServer((req, res) => {",
      "  if (req.url === '/api/health/live') {",
      "    res.writeHead(200, { 'content-type': 'application/json' });",
      "    res.end(JSON.stringify({ status: 'live', version: '1.3.32', instanceId: 'test-instance' }));",
      "    return;",
      "  }",
      "  res.writeHead(404).end();",
      "});",
      "server.listen(0, '127.0.0.1', () => {",
      "  const port = server.address().port;",
      "  console.log(String(port));",
      "});",
    ].join(" ");

    const child = spawn(process.execPath, ["-e", serverScript], {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    children.push(child);

    const port = await new Promise<number>((resolve, reject) => {
      let buffer = "";
      child.once("error", reject);
      child.stdout?.on("data", (chunk: Buffer) => {
        buffer += chunk.toString();
        const line = buffer.trim().split(/\r?\n/u)[0];
        if (line && /^\d+$/u.test(line)) resolve(Number(line));
      });
    });

    const lockPath = path.join(coordinationDir, `.switchy-runtime-${child.pid}.json`);
    await writeJsonFileAtomic(lockPath, {
      pid: child.pid,
      startedAt: new Date().toISOString(),
    });
    await writeJsonFileAtomic(paths.processRecord, {
      schemaVersion: 1,
      pid: child.pid,
      instanceId: "test-instance",
      version: "1.3.32",
      hostname: "127.0.0.1",
      port,
      startedAt: new Date().toISOString(),
    });

    expect(await stopSwitchy(paths)).toBe(true);
    expect(existsSync(paths.processRecord)).toBe(false);
    expect(existsSync(lockPath)).toBe(false);
  });

  it("ignores a stale process.json whose PID was reused by an unrelated process", async () => {
    const paths = await makeTempPaths();
    const server = http.createServer((_req, res) => res.writeHead(404).end());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    try {
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
        windowsHide: true,
      });
      children.push(child);
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", reject);
      });

      await writeFile(paths.processRecord, JSON.stringify({
        schemaVersion: 1,
        pid: child.pid,
        instanceId: "dead-instance",
        version: "1.3.32",
        hostname: "127.0.0.1",
        port,
        startedAt: new Date(Date.now() - 60_000).toISOString(),
      }));

      await expect(getRunningProcess(paths)).resolves.toBeNull();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
