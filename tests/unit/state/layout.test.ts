import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  ensureSwitchyLayoutSync,
  getSwitchyRootDirectory,
} from "@/lib/state/layout";
import { createTempDirectoryTracker } from "@test/helpers/temp-directory";

const tempDirs = createTempDirectoryTracker("switchy-layout-");
const temporaryDirectory = () => tempDirs.createSync();

describe("Switchy local layout", () => {
  it("uses a configured root and creates operational subdirectories", () => {
    const root = path.join(temporaryDirectory(), "custom-switchy");

    expect(getSwitchyRootDirectory("/ignored", root)).toBe(root);
    ensureSwitchyLayoutSync(root);

    for (const relativePath of [
      "data",
      "app/versions",
      "runtime",
      "logs",
      "cache/downloads",
      "cache/playwright",
      "update-snapshots",
    ]) {
      expect(existsSync(path.join(root, relativePath))).toBe(true);
    }
    expect(JSON.parse(readFileSync(path.join(root, "layout.json"), "utf8")))
      .toEqual({ version: 1 });
  });

  it("refuses to initialize when legacy flat root data exists", () => {
    const root = path.join(temporaryDirectory(), ".switchy");
    mkdirSync(root, { recursive: true });
    writeFileSync(path.join(root, "switchy.db"), "legacy");

    expect(() => ensureSwitchyLayoutSync(root)).toThrow(
      "Unsupported legacy pre-v1 Switchy layout detected"
    );
  });

  it("refuses to initialize when legacy development data exists", () => {
    const root = path.join(temporaryDirectory(), ".switchy");
    mkdirSync(path.join(root, "dev"), { recursive: true });
    writeFileSync(path.join(root, "dev", "switchy.db"), "development");

    expect(() => ensureSwitchyLayoutSync(root)).toThrow(
      "Unsupported legacy pre-v1 Switchy layout detected"
    );
  });

  it("refuses to initialize when a legacy coordination directory exists", () => {
    const root = path.join(temporaryDirectory(), ".switchy");
    mkdirSync(root, { recursive: true });
    mkdirSync(`${root}.coordination`, { recursive: true });

    expect(() => ensureSwitchyLayoutSync(root)).toThrow(
      "Unsupported legacy pre-v1 Switchy layout detected"
    );
  });

  it("times out rather than replacing a live layout migration lock", () => {
    const root = path.join(temporaryDirectory(), ".switchy");
    const lockDirectory = path.join(root, "runtime", "layout.lock");
    mkdirSync(lockDirectory, { recursive: true });
    writeFileSync(
      path.join(lockDirectory, "owner.json"),
      JSON.stringify({ pid: process.pid, token: crypto.randomUUID() })
    );

    const startedAt = Date.now();
    expect(() => ensureSwitchyLayoutSync(root, 100)).toThrow(
      "Timed out waiting for Switchy layout initialization"
    );
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(100);
  });
});
