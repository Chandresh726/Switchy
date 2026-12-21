import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { afterEach, vi } from "vitest";

import { migrateLocalDatabase } from "@/lib/db/migrations";
import * as schema from "@/lib/db/schema";

interface SqliteConnectionOptions {
  busyTimeoutMs?: number;
}

interface SqliteDatabaseOptions extends SqliteConnectionOptions {
  fileName?: string;
  migrate?: boolean;
}

const createDrizzleDatabase = (connection: Database.Database) =>
  drizzle(connection, { schema });

// Lazily migrated per-module in-memory template buffers keyed by migrations folder.
// Each test writes the serialized standalone SQLite image to its own temp file without
// creating shared template directories that can leak when Vitest terminates workers.
const templateBuffersByFolder = new Map<string, Buffer>();

function getMigratedTemplateBuffer(migrationsFolder: string): Buffer {
  const cached = templateBuffersByFolder.get(migrationsFolder);
  if (cached) return cached;

  const connection = new Database(":memory:");
  try {
    connection.pragma("foreign_keys = ON");
    migrateLocalDatabase(createDrizzleDatabase(connection), migrationsFolder);
    const buffer = connection.serialize();
    templateBuffersByFolder.set(migrationsFolder, buffer);
    return buffer;
  } finally {
    connection.close();
  }
}

export function createSqliteTestHarness(prefix: string) {
  const connections: Database.Database[] = [];
  const directories: string[] = [];
  let mockedDb = false;

  const openConnection = (
    databasePath: string,
    options: SqliteConnectionOptions = {}
  ) => {
    const connection = new Database(databasePath);
    connections.push(connection);
    connection.pragma("journal_mode = WAL");
    connection.pragma("foreign_keys = ON");
    connection.pragma(`busy_timeout = ${options.busyTimeoutMs ?? 1_000}`);
    return connection;
  };

  const connect = (
    databasePath: string,
    options: SqliteConnectionOptions = {}
  ) => {
    const connection = openConnection(databasePath, options);
    return { connection, database: createDrizzleDatabase(connection) };
  };

  const createDatabase = (options: SqliteDatabaseOptions = {}) => {
    const directory = mkdtempSync(join(tmpdir(), prefix));
    directories.push(directory);
    const path = join(directory, options.fileName ?? "switchy.db");
    if (options.migrate !== false) {
      writeFileSync(
        path,
        getMigratedTemplateBuffer(join(process.cwd(), "drizzle"))
      );
    }
    const opened = connect(path, options);
    return { ...opened, path };
  };

  const createMockedDatabase = (options: SqliteDatabaseOptions = {}) => {
    const created = createDatabase(options);
    vi.doMock("@/lib/db", () => ({ db: created.database }));
    mockedDb = true;
    return created;
  };

  afterEach(() => {
    if (mockedDb) {
      mockedDb = false;
      vi.doUnmock("@/lib/db");
      vi.resetModules();
    }
    for (const connection of connections.splice(0)) connection.close();
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  return { connect, createDatabase, createMockedDatabase };
}
