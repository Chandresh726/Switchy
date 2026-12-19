import Database from "better-sqlite3";
import { and, count, desc, eq, lte, min } from "drizzle-orm";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

import drizzleJournal from "@/drizzle/meta/_journal.json";
import * as schema from "@/lib/db/schema";
import {
  aiProviders,
  aiWorkItems,
  companies,
  jobs,
  profile,
  scrapeMatchOutbox,
  scrapeQueueItems,
  scrapeSessions,
} from "@/lib/db/schema";
import { hasValidLaunchRecord } from "@/lib/runtime/launch-record";
import { isUpdateInstalling } from "@/lib/runtime/update-maintenance";
import { getStatePaths } from "@/lib/state/environment-paths";

export type RuntimeInitializationState = "pending" | "ready" | "failed";
export type RuntimeSubsystem = "database" | "scheduler" | "queue" | "matcher";
type CandidateActivationState = "active" | "deferred" | "aborted";

type HealthDatabase = BetterSQLite3Database<typeof schema>;

// Read-only Drizzle table mapping for Drizzle's migration journal table.
// Defined locally so drizzle-kit schema generation never tracks it.
const drizzleMigrations = sqliteTable("__drizzle_migrations", {
  id: integer("id").primaryKey(),
  hash: text("hash").notNull(),
  createdAt: integer("created_at"),
});

const LATEST_EXPECTED_MIGRATION_AT = drizzleJournal.entries.reduce(
  (latest, entry) => Math.max(latest, entry.when),
  0
);

interface RuntimeErrorState {
  subsystem: RuntimeSubsystem;
  code: string;
  at: string;
}

interface RuntimeHealthState {
  candidateActivationState: CandidateActivationState;
  schedulerInitialization: RuntimeInitializationState;
  scrapeQueueRecovery: RuntimeInitializationState;
  matcherDispatchRecovery: RuntimeInitializationState;
  legacyMatchImportRecovery: RuntimeInitializationState;
  queueRecovery: RuntimeInitializationState;
  lastSuccessfulRecoveryAt: string | null;
  lastSuccessfulDispatchAt: string | null;
  lastError: RuntimeErrorState | null;
}

const initialState = (): RuntimeHealthState => ({
  candidateActivationState: "active",
  schedulerInitialization: "pending",
  scrapeQueueRecovery: "pending",
  matcherDispatchRecovery: "pending",
  legacyMatchImportRecovery: "pending",
  queueRecovery: "pending",
  lastSuccessfulRecoveryAt: null,
  lastSuccessfulDispatchAt: null,
  lastError: null,
});

const globalState = globalThis as typeof globalThis & {
  __switchyRuntimeHealth?: RuntimeHealthState;
};

const state = globalState.__switchyRuntimeHealth ??= initialState();

export function setCandidateActivationState(next: CandidateActivationState): void {
  state.candidateActivationState = next;
}

export function setSchedulerInitialization(next: RuntimeInitializationState): void {
  state.schedulerInitialization = next;
}

function refreshQueueRecovery(): void {
  const previous = state.queueRecovery;
  if (
    state.scrapeQueueRecovery === "ready"
    && state.matcherDispatchRecovery === "ready"
    && state.legacyMatchImportRecovery === "ready"
  ) {
    state.queueRecovery = "ready";
  } else if (
    state.scrapeQueueRecovery === "failed"
    || state.matcherDispatchRecovery === "failed"
    || state.legacyMatchImportRecovery === "failed"
  ) {
    state.queueRecovery = "failed";
  } else {
    state.queueRecovery = "pending";
  }
  if (previous !== "ready" && state.queueRecovery === "ready") {
    state.lastSuccessfulRecoveryAt = new Date().toISOString();
  }
}

export function setScrapeQueueRecovery(next: RuntimeInitializationState): void {
  state.scrapeQueueRecovery = next;
  refreshQueueRecovery();
}

export function setMatcherDispatchRecovery(next: RuntimeInitializationState): void {
  state.matcherDispatchRecovery = next;
  refreshQueueRecovery();
}

export function setLegacyMatchImportRecovery(next: RuntimeInitializationState): void {
  state.legacyMatchImportRecovery = next;
  refreshQueueRecovery();
}

export function recordDispatchSuccess(): void {
  state.lastSuccessfulDispatchAt = new Date().toISOString();
}

export function recordRuntimeError(subsystem: RuntimeSubsystem, code: string): void {
  state.lastError = { subsystem, code, at: new Date().toISOString() };
}

export function resetRuntimeHealthForTests(): void {
  Object.assign(state, initialState());
}

export function logRuntimeEvent(
  subsystem: RuntimeSubsystem,
  event: string,
  identifiers: { requestId?: string; sessionId?: string; code?: string } = {}
): void {
  console.log(JSON.stringify({ event, subsystem, ...identifiers }));
}

function resolveDatabasePath(): string {
  const environment = process.env.NODE_ENV === "development" ? "development" : "production";
  return getStatePaths(environment).databasePath;
}

function isCandidatePreCommitActive(): boolean {
  return state.candidateActivationState === "deferred"
    && process.env.SWITCHY_UPDATE_CANDIDATE === "1"
    && isUpdateInstalling();
}

async function withReadOnlyDatabase<T>(
  callback: (database: HealthDatabase) => Promise<T> | T
): Promise<T> {
  const sqlite = new Database(resolveDatabasePath(), {
    readonly: true,
    fileMustExist: true,
    timeout: 1_000,
  });
  try {
    const database = drizzle(sqlite, { schema });
    return await callback(database);
  } finally {
    sqlite.close();
  }
}

async function loadRegularDatabase(): Promise<HealthDatabase> {
  const { db } = await import("@/lib/db");
  return db;
}

async function databaseAvailable(database: HealthDatabase): Promise<boolean> {
  try {
    await Promise.all([
      database.select({ id: profile.id }).from(profile).limit(1),
      database.select({ id: scrapeQueueItems.id }).from(scrapeQueueItems).limit(1),
      database.select({ id: scrapeMatchOutbox.id }).from(scrapeMatchOutbox).limit(1),
      database.select({ id: aiWorkItems.id }).from(aiWorkItems).limit(1),
    ]);
    return true;
  } catch {
    recordRuntimeError("database", "database_unavailable");
    return false;
  }
}

async function readQueueMetrics(database: HealthDatabase, now: Date) {
  const [scrapeOldest, outboxOldest, matcherOldest, scrapeExpired, outboxExpired, matcherExpired] = await Promise.all([
    database.select({ value: min(scrapeQueueItems.createdAt) }).from(scrapeQueueItems)
      .where(eq(scrapeQueueItems.status, "queued")),
    database.select({ value: min(scrapeMatchOutbox.createdAt) }).from(scrapeMatchOutbox)
      .where(eq(scrapeMatchOutbox.status, "pending")),
    database.select({ value: min(aiWorkItems.createdAt) }).from(aiWorkItems)
      .where(eq(aiWorkItems.status, "queued")),
    database.select({ value: count() }).from(scrapeQueueItems).where(and(
      eq(scrapeQueueItems.status, "running"),
      lte(scrapeQueueItems.leaseExpiresAt, now)
    )),
    database.select({ value: count() }).from(scrapeMatchOutbox).where(and(
      eq(scrapeMatchOutbox.status, "running"),
      lte(scrapeMatchOutbox.leaseExpiresAt, now)
    )),
    database.select({ value: count() }).from(aiWorkItems).where(and(
      eq(aiWorkItems.status, "running"),
      lte(aiWorkItems.leaseExpiresAt, now)
    )),
  ]);
  const oldestCandidates = [scrapeOldest[0]?.value, outboxOldest[0]?.value, matcherOldest[0]?.value]
    .filter((value): value is Date => value instanceof Date);
  const oldest = oldestCandidates.length > 0
    ? new Date(Math.min(...oldestCandidates.map((value) => value.getTime())))
    : null;
  return {
    oldestQueuedWorkAgeMs: oldest ? Math.max(0, now.getTime() - oldest.getTime()) : null,
    expiredLeaseCount: Number(scrapeExpired[0]?.value ?? 0)
      + Number(outboxExpired[0]?.value ?? 0)
      + Number(matcherExpired[0]?.value ?? 0),
  };
}

async function probeCandidateDatabase(): Promise<{
  available: boolean;
  migrated: boolean;
}> {
  try {
    return await withReadOnlyDatabase((database) => {
      try {
        database.select({ id: profile.id }).from(profile).limit(1).get();
        database.select({ id: scrapeQueueItems.id }).from(scrapeQueueItems).limit(1).get();
        database.select({ id: scrapeMatchOutbox.id }).from(scrapeMatchOutbox).limit(1).get();
        database.select({ id: aiWorkItems.id }).from(aiWorkItems).limit(1).get();
      } catch {
        recordRuntimeError("database", "database_unavailable");
        return { available: false, migrated: false };
      }

      try {
        const latestMigration = database
          .select({ createdAt: drizzleMigrations.createdAt })
          .from(drizzleMigrations)
          .orderBy(desc(drizzleMigrations.createdAt))
          .limit(1)
          .get();
        if (
          typeof latestMigration?.createdAt !== "number"
          || latestMigration.createdAt < LATEST_EXPECTED_MIGRATION_AT
        ) {
          recordRuntimeError("database", "database_schema_not_migrated");
          return { available: true, migrated: false };
        }

        database.select({
          id: jobs.id,
          listingUpdatedAt: jobs.listingUpdatedAt,
          activityAt: jobs.activityAt,
        }).from(jobs).limit(1).get();
        database.select({
          id: companies.id,
          normalizedCareersUrl: companies.normalizedCareersUrl,
        }).from(companies).limit(1).get();
        database.select({
          id: scrapeSessions.id,
          scheduledForAt: scrapeSessions.scheduledForAt,
        }).from(scrapeSessions).limit(1).get();
        database.select({
          id: aiProviders.id,
          modelDiscovery: aiProviders.modelDiscovery,
        }).from(aiProviders).limit(1).get();

        return { available: true, migrated: true };
      } catch {
        recordRuntimeError("database", "database_schema_not_migrated");
        return { available: true, migrated: false };
      }
    });
  } catch {
    recordRuntimeError("database", "database_unavailable");
    return { available: false, migrated: false };
  }
}

export async function getReadinessHealth() {
  if (state.candidateActivationState !== "active") {
    const candidateActive = isCandidatePreCommitActive();
    const subsystemsHealthy = state.schedulerInitialization !== "failed"
      && state.queueRecovery !== "failed";
    const { available, migrated } = await probeCandidateDatabase();
    const launchValid = candidateActive && available && migrated && subsystemsHealthy
      ? await hasValidLaunchRecord({ requireInstanceId: true })
      : false;
    const ready = candidateActive && available && migrated && subsystemsHealthy && launchValid;

    return {
      ready,
      databaseAvailable: available,
      schedulerInitialization: state.schedulerInitialization,
      queueRecovery: state.queueRecovery,
    };
  }

  let available = false;
  try {
    const database = await loadRegularDatabase();
    available = await databaseAvailable(database);
  } catch {
    recordRuntimeError("database", "database_unavailable");
  }

  const ready = available
    && state.schedulerInitialization === "ready"
    && state.queueRecovery === "ready";

  return {
    ready,
    databaseAvailable: available,
    schedulerInitialization: state.schedulerInitialization,
    queueRecovery: state.queueRecovery,
  };
}

export async function getRuntimeHealth() {
  let available = false;
  let metrics = { oldestQueuedWorkAgeMs: null as number | null, expiredLeaseCount: 0 };

  if (state.candidateActivationState !== "active") {
    try {
      await withReadOnlyDatabase(async (database) => {
        available = await databaseAvailable(database);
        if (available) {
          try {
            metrics = await readQueueMetrics(database, new Date());
          } catch {
            recordRuntimeError("database", "runtime_metrics_unavailable");
          }
        }
      });
    } catch {
      recordRuntimeError("database", "database_unavailable");
    }
  } else {
    try {
      const database = await loadRegularDatabase();
      available = await databaseAvailable(database);
      if (available) {
        try {
          metrics = await readQueueMetrics(database, new Date());
        } catch {
          recordRuntimeError("database", "runtime_metrics_unavailable");
        }
      }
    } catch {
      recordRuntimeError("database", "database_unavailable");
    }
  }

  return {
    databaseAvailable: available,
    schedulerInitialization: state.schedulerInitialization,
    queueRecovery: state.queueRecovery,
    lastSuccessfulRecoveryAt: state.lastSuccessfulRecoveryAt,
    lastSuccessfulDispatchAt: state.lastSuccessfulDispatchAt,
    ...metrics,
    lastError: state.lastError,
  };
}
