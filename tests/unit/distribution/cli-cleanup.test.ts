import { existsSync } from "node:fs";
import { mkdir, utimes, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { createTempDirectoryTracker } from "@test/helpers/temp-directory";
import {
  RETAINED_UPDATE_SNAPSHOTS,
  pruneInstallArtifacts,
} from "../../../packages/cli/src/cleanup";
import { getSwitchyPaths } from "../../../packages/cli/src/paths";

const tempDirs = createTempDirectoryTracker("switchy-cli-cleanup-");

async function temporaryPaths() {
  const root = await tempDirs.create();
  const paths = getSwitchyPaths(root);
  for (const directory of [
    paths.versions,
    paths.downloads,
    paths.updateSnapshots,
  ]) {
    await mkdir(directory, { recursive: true });
  }
  return paths;
}

describe("Switchy CLI install cleanup", () => {
  it("keeps only the active and previous runtimes and their archives", async () => {
    const paths = await temporaryPaths();
    for (const version of ["1.0.0", "1.1.0", "1.2.0", "1.2.1-before-fix"]) {
      await mkdir(path.join(paths.versions, version));
    }
    await mkdir(path.join(paths.app, ".install-1.2.0-stale"));
    for (const version of ["1.0.0", "1.1.0", "1.2.0"]) {
      await writeFile(
        path.join(paths.downloads, `switchy-${version}-darwin-arm64.tar.gz`),
        "archive"
      );
      for (const suffix of [".part", ".part.json"]) await writeFile(path.join(paths.downloads, `switchy-${version}-darwin-arm64.tar.gz${suffix}`), "partial");
    }

    const result = await pruneInstallArtifacts(paths, ["1.2.0", "1.1.0"]);

    expect(result.versions).toEqual(["1.0.0"]);
    expect(result.downloads.sort()).toEqual(["switchy-1.0.0-darwin-arm64.tar.gz", "switchy-1.0.0-darwin-arm64.tar.gz.part", "switchy-1.0.0-darwin-arm64.tar.gz.part.json"]);
    expect(existsSync(path.join(paths.downloads, "switchy-1.2.0-darwin-arm64.tar.gz.part"))).toBe(true);
    expect(existsSync(path.join(paths.versions, "1.1.0"))).toBe(true);
    expect(existsSync(path.join(paths.versions, "1.2.0"))).toBe(true);
    expect(existsSync(path.join(paths.versions, "1.2.1-before-fix"))).toBe(true);
    expect(existsSync(path.join(paths.app, ".install-1.2.0-stale"))).toBe(false);
  });

  it("keeps the newest update snapshots and never touches layout snapshots", async () => {
    const paths = await temporaryPaths();
    const snapshotCount = RETAINED_UPDATE_SNAPSHOTS + 2;
    for (let index = 0; index < snapshotCount; index += 1) {
      const snapshot = path.join(paths.updateSnapshots, `update-${index}`);
      await mkdir(snapshot);
      const modifiedAt = new Date(Date.UTC(2026, 0, index + 1));
      await utimes(snapshot, modifiedAt, modifiedAt);
    }
    await mkdir(path.join(paths.updateSnapshots, "layout-v1-2026"));
    await mkdir(path.join(paths.updateSnapshots, "windows-preflight-20261216-abc"));

    const result = await pruneInstallArtifacts(paths, ["1.2.0", null]);

    expect(result.snapshots.sort()).toEqual(["update-0", "update-1", "windows-preflight-20261216-abc"]);
    expect(existsSync(path.join(paths.updateSnapshots, `update-${snapshotCount - 1}`))).toBe(true);
    expect(existsSync(path.join(paths.updateSnapshots, "windows-preflight-20261216-abc"))).toBe(false);
    expect(existsSync(path.join(paths.updateSnapshots, "layout-v1-2026"))).toBe(true);
  });
});
