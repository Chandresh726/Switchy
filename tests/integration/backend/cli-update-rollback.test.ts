import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { beforeEach, expect, it, vi } from "vitest";

import { migrateLocalDatabase } from "@/lib/db/migrations";
import * as schema from "@/lib/db/schema";
import { settings } from "@/lib/db/schema";
import { createTempDirectoryTracker } from "@test/helpers/temp-directory";
import { writeJsonFileAtomic } from "../../../packages/cli/src/files";
import { ensureSwitchyDirectories, getSwitchyPaths } from "../../../packages/cli/src/paths";
import { installUpdate } from "../../../packages/cli/src/updater";

vi.mock("../../../packages/cli/src/process-manager", () => ({
  getRunningProcess: async () => null, stopSwitchy: vi.fn(), startSwitchyProcess: vi.fn(), fetchLiveness: vi.fn(),
}));
vi.mock("../../../packages/cli/src/release", async (original) => ({
  ...await original<typeof import("../../../packages/cli/src/release")>(),
  installRuntime: async (version: string, paths: ReturnType<typeof getSwitchyPaths>) => path.join(paths.versions, version),
}));
vi.mock("../../../packages/cli/src/runtime", async (original) => ({
  ...await original<typeof import("../../../packages/cli/src/runtime")>(), ensurePlaywrightBrowser: vi.fn(), runDatabaseMigration: vi.fn(),
}));
const tempDirs = createTempDirectoryTracker("switchy-sqlite-update-");
let paths: ReturnType<typeof getSwitchyPaths>;
beforeEach(async () => {
  const root = await tempDirs.create();
  paths = getSwitchyPaths(root);
  await ensureSwitchyDirectories(paths);
  await mkdir(paths.productionData);
  await writeJsonFileAtomic(paths.currentVersion, { schemaVersion: 1, version: "1.0.0" });
});

it.each(["1.1.0", "1.1.0-beta.2"])("restores SQLite, uploads and the encryption secret after a failed %s migration", async (version) => {
  const runtimeDirectory = path.join(paths.versions, version);
  await mkdir(path.join(runtimeDirectory, "bin"), { recursive: true });
  await writeFile(path.join(runtimeDirectory, "bin/lifecycle.cjs"), "");
  await writeJsonFileAtomic(path.join(runtimeDirectory, "switchy-runtime.json"), { lifecycleProtocol: 2 });
  const databasePath = path.join(paths.productionData, "switchy.db");
  const seed = new Database(databasePath);
  try {
    const database = drizzle(seed, { schema });
    migrateLocalDatabase(database, path.join(process.cwd(), "drizzle"));
    database.insert(settings).values({ key: "update-regression", value: "original" }).run();
  } finally { seed.close(); }
  await writeFile(path.join(paths.productionData, "encryption.secret"), "preserved-secret");
  await mkdir(path.join(paths.productionData, "uploads"));
  await writeFile(path.join(paths.productionData, "uploads/resume.pdf"), "preserved-upload");
  const { runDatabaseMigration } = await import("../../../packages/cli/src/runtime");
  vi.mocked(runDatabaseMigration).mockImplementationOnce(async () => {
    const candidate = new Database(databasePath);
    try { drizzle(candidate).update(settings).set({ value: "candidate-write" }).run(); } finally { candidate.close(); }
    await writeFile(path.join(paths.productionData, "encryption.secret"), "candidate-secret");
    throw new Error("migration interrupted");
  });
  await writeJsonFileAtomic(paths.processRecord, {
    schemaVersion: 1,
    pid: process.pid,
    instanceId: "stale-candidate",
    version,
    hostname: "127.0.0.1",
    port: 6767,
    startedAt: new Date().toISOString(),
  });
  await expect(installUpdate(paths, version, true)).rejects.toThrow("migration interrupted");
  await expect(readFile(paths.processRecord, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  const restored = new Database(databasePath);
  try {
    expect(drizzle(restored).select().from(settings).all()).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "update-regression", value: "original" }),
    ]));
  } finally { restored.close(); }
  expect(await readFile(path.join(paths.productionData, "encryption.secret"), "utf8")).toBe("preserved-secret");
  expect(await readFile(path.join(paths.productionData, "uploads/resume.pdf"), "utf8")).toBe("preserved-upload");
});
