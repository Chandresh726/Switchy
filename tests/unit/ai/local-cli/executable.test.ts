import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ settingValue: undefined as string | undefined }));

vi.mock("@/lib/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => mocks.settingValue === undefined
            ? []
            : [{ value: mocks.settingValue }],
        }),
      }),
    }),
  },
}));

import { resolveCLIExecutable } from "@/lib/ai/local-cli/executable";

const executable = path.join(process.cwd(), "tests", "fixtures", "ai", "fake-codex-cli.mjs");
const originalPath = process.env.PATH;
const originalCodexPath = process.env.SWITCHY_CODEX_CLI_PATH;

beforeAll(async () => {
  await chmod(executable, 0o755);
});

afterEach(() => {
  mocks.settingValue = undefined;
  process.env.PATH = originalPath;
  if (originalCodexPath === undefined) delete process.env.SWITCHY_CODEX_CLI_PATH;
  else process.env.SWITCHY_CODEX_CLI_PATH = originalCodexPath;
});

describe("local CLI executable resolution", () => {
  it("prefers the Advanced setting over the environment and PATH", async () => {
    mocks.settingValue = executable;
    process.env.SWITCHY_CODEX_CLI_PATH = "/missing/environment/codex";
    process.env.PATH = "/missing/path";
    await expect(resolveCLIExecutable("codex_cli")).resolves.toBe(executable);
  });

  it("uses the environment override when no setting is present", async () => {
    process.env.SWITCHY_CODEX_CLI_PATH = executable;
    process.env.PATH = "/missing/path";
    await expect(resolveCLIExecutable("codex_cli")).resolves.toBe(executable);
  });

  it("does not silently fall back when an explicit override is invalid", async () => {
    mocks.settingValue = "/missing/advanced/codex";
    process.env.SWITCHY_CODEX_CLI_PATH = executable;
    await expect(resolveCLIExecutable("codex_cli")).resolves.toBeNull();
  });

  it("uses native Windows executables and discovers the standalone Codex installation", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
    const home = await mkdtemp(path.join(os.tmpdir(), "switchy-cli-path-"));
    try {
      Object.defineProperty(process, "platform", { ...descriptor, value: "win32" });
      vi.spyOn(os, "homedir").mockReturnValue(home);
      delete process.env.SWITCHY_CODEX_CLI_PATH;
      process.env.PATH = home;
      const standalone = path.join(home, ".codex", "packages", "standalone", "current", "bin");
      await mkdir(standalone, { recursive: true });
      await writeFile(path.join(home, "opencode"), "#!/bin/sh", { mode: 0o755 });
      await writeFile(path.join(home, "opencode.exe"), "", { mode: 0o755 });
      await writeFile(path.join(standalone, "codex.exe"), "", { mode: 0o755 });
      await expect(resolveCLIExecutable("opencode_cli")).resolves.toBe(path.join(home, "opencode.exe"));
      await expect(resolveCLIExecutable("codex_cli")).resolves.toBe(path.join(standalone, "codex.exe"));
    } finally {
      Object.defineProperty(process, "platform", descriptor);
      vi.restoreAllMocks();
      await rm(home, { recursive: true, force: true });
    }
  });
});
