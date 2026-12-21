import { mkdtempSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach } from "vitest";

export function createTempDirectoryTracker(prefix: string) {
  const directories: string[] = [];

  const cleanup = async (): Promise<void> => {
    await Promise.all(
      directories
        .splice(0)
        .map((directory) => rm(directory, { recursive: true, force: true }))
    );
  };

  afterEach(cleanup);

  return {
    async create(customPrefix = prefix): Promise<string> {
      const directory = await mkdtemp(path.join(os.tmpdir(), customPrefix));
      directories.push(directory);
      return directory;
    },
    createSync(customPrefix = prefix): string {
      const directory = mkdtempSync(path.join(os.tmpdir(), customPrefix));
      directories.push(directory);
      return directory;
    },
    track(directory: string): string {
      directories.push(directory);
      return directory;
    },
    cleanup,
  };
}
