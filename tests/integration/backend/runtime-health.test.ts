import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { eq } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { APP_VERSION } from "@/lib/constants";
import { migrateLocalDatabase } from "@/lib/db/migrations";
import {
  aiWorkItems,
  companies,
  scrapeQueueItems,
  scrapeSessions,
} from "@/lib/db/schema";
import {
  readinessResponseSchema,
  runtimeHealthResponseSchema,
} from "@/lib/api/contracts/health";
import { createSqliteTestHarness } from "@test/helpers/sqlite-test-database";
import { createTempDirectoryTracker } from "@test/helpers/temp-directory";

const tempDirs = createTempDirectoryTracker("switchy-candidate-health-");
const harness = createSqliteTestHarness("switchy-runtime-health-");

type HealthModule = typeof import("@/lib/runtime/health");

function markSubsystemsReady(health: HealthModule): void {
  health.setSchedulerInitialization("ready");
  health.setScrapeQueueRecovery("ready");
  health.setMatcherDispatchRecovery("ready");
  health.setLegacyMatchImportRecovery("ready");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock("@/lib/db");
  vi.doUnmock("@/lib/jobs/scheduler");
  vi.doUnmock("@/lib/runtime/update-maintenance");
  vi.resetModules();
});

describe("local runtime health", () => {
  it("tracks initialization, queue metrics, and nonessential failures without leaking details", async () => {
    const { database } = harness.createDatabase();
    vi.doMock("@/lib/db", () => ({ db: database }));
    const health = await import("@/lib/runtime/health");
    const { GET: getReady } = await import("@/app/api/health/ready/route");
    const { GET: getRuntime } = await import("@/app/api/health/runtime/route");
    health.resetRuntimeHealthForTests();

    const pending = await getReady(new Request("http://localhost/api/health/ready"));
    expect(pending.status).toBe(503);
    const pendingBody = readinessResponseSchema.parse(await pending.json());
    expect(pendingBody).toMatchObject({
      ready: false,
      databaseAvailable: true,
      schedulerInitialization: "pending",
      queueRecovery: "pending",
    });

    markSubsystemsReady(health);
    health.recordRuntimeError("matcher", "local_provider_unavailable");
    const ready = await getReady(new Request("http://localhost/api/health/ready"));
    expect(ready.status).toBe(200);

    const company = database.insert(companies).values({
      name: "Health Co",
      careersUrl: "https://example.com/health",
    }).returning().get();
    database.insert(scrapeSessions).values({
      id: "health-session",
      triggerSource: "manual",
      status: "in_progress",
      companiesTotal: 1,
    }).run();
    database.insert(scrapeQueueItems).values({
      id: "expired-health-work",
      sessionId: "health-session",
      companyId: company.id,
      status: "running",
      workerId: "local-worker",
      leaseExpiresAt: new Date(0),
      createdAt: new Date(Date.now() - 60_000),
    }).run();
    database.insert(aiWorkItems).values({
      id: "queued-health-work",
      workType: "match_jobs",
      payloadJson: "{}",
      status: "queued",
      createdAt: new Date(Date.now() - 60_000),
    }).run();

    const runtime = await getRuntime(new Request("http://localhost/api/health/runtime"));
    const body = runtimeHealthResponseSchema.parse(await runtime.json());
    expect(body).toMatchObject({
      databaseAvailable: true,
      schedulerInitialization: "ready",
      queueRecovery: "ready",
      expiredLeaseCount: 1,
      oldestQueuedWorkAgeMs: expect.any(Number),
      lastError: {
        subsystem: "matcher",
        code: "local_provider_unavailable",
      },
    });
    expect(JSON.stringify(body)).not.toContain("local-worker");
  });

  it("fails readiness when the database cannot be queried", async () => {
    vi.doMock("@/lib/db", () => ({
      db: { select: () => { throw new Error("private database failure"); } },
    }));
    const health = await import("@/lib/runtime/health");
    health.resetRuntimeHealthForTests();
    markSubsystemsReady(health);

    expect(await health.getReadinessHealth()).toEqual({
      ready: false,
      databaseAvailable: false,
      schedulerInitialization: "ready",
      queueRecovery: "ready",
    });
  });

  it.each([
    {
      name: "recovers readiness after a transient subsystem recovery failure",
      fail: (h: HealthModule) => h.setScrapeQueueRecovery("failed"),
      recover: (h: HealthModule) => h.setScrapeQueueRecovery("ready"),
    },
    {
      name: "does not hide a failed legacy import behind a successful matcher dispatch",
      fail: (h: HealthModule) => {
        h.setLegacyMatchImportRecovery("failed");
        h.setMatcherDispatchRecovery("ready");
      },
      recover: (h: HealthModule) => h.setLegacyMatchImportRecovery("ready"),
    },
  ])("$name", async ({ fail, recover }) => {
    const { database } = harness.createDatabase();
    vi.doMock("@/lib/db", () => ({ db: database }));
    const health = await import("@/lib/runtime/health");
    health.resetRuntimeHealthForTests();
    markSubsystemsReady(health);
    fail(health);

    expect(await health.getReadinessHealth()).toMatchObject({
      ready: false,
      queueRecovery: "failed",
    });

    recover(health);
    expect(await health.getReadinessHealth()).toMatchObject({
      ready: true,
      queueRecovery: "ready",
    });
  });
});

it("validates launch identity and migrated schema for a deferred candidate behind installing maintenance without importing @/lib/db", async () => {
  const root = await tempDirs.create("switchy-candidate-ready-");
  const runtimeDir = path.join(root, "runtime");
  const productionDir = path.join(root, "data", "production");
  await mkdir(runtimeDir, { recursive: true });
  await mkdir(productionDir, { recursive: true });
  const { connection, database } = harness.connect(path.join(productionDir, "switchy.db"));
  try {
    migrateLocalDatabase(database, path.join(process.cwd(), "drizzle"));

    let regularDbImported = false;
    vi.doMock("@/lib/db", () => {
      regularDbImported = true;
      throw new Error("candidate readiness must not import @/lib/db");
    });

    const health = await import("@/lib/runtime/health");
    health.resetRuntimeHealthForTests();
    health.setCandidateActivationState("deferred");

    const maintenanceFile = path.join(runtimeDir, "update-maintenance.json");
    await writeFile(maintenanceFile, "{}");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SWITCHY_HOME", root);
    vi.stubEnv("SWITCHY_UPDATE_CANDIDATE", "1");

    // Missing instance identity / launch record must fail pre-commit probe.
    expect((await health.getReadinessHealth()).ready).toBe(false);
    expect(regularDbImported).toBe(false);

    vi.stubEnv("SWITCHY_INSTANCE_ID", "candidate-1");
    await writeFile(
      path.join(runtimeDir, "process.json"),
      JSON.stringify({ pid: process.pid, instanceId: "candidate-1", version: "0.0.0-wrong" })
    );
    expect((await health.getReadinessHealth()).ready).toBe(false);

    // Matching launch record + migrated schema passes pre-commit probe while subsystems stay pending.
    await writeFile(
      path.join(runtimeDir, "process.json"),
      JSON.stringify({ pid: process.pid, instanceId: "candidate-1", version: APP_VERSION })
    );
    expect(await health.getReadinessHealth()).toEqual({
      ready: true,
      databaseAvailable: true,
      schedulerInitialization: "pending",
      queueRecovery: "pending",
    });
    expect(regularDbImported).toBe(false);

    // Any subsystem failure still fails readiness during installing maintenance.
    health.setScrapeQueueRecovery("failed");
    expect((await health.getReadinessHealth()).ready).toBe(false);
    health.setScrapeQueueRecovery("pending");
    expect((await health.getReadinessHealth()).ready).toBe(true);

    // A draining marker must never satisfy candidate pre-commit readiness.
    await writeFile(
      maintenanceFile,
      JSON.stringify({ phase: "draining", pid: process.pid, expiresAt: Date.now() + 60_000 })
    );
    expect((await health.getReadinessHealth()).ready).toBe(false);
    expect(regularDbImported).toBe(false);

    // Once maintenance clears (commit barrier removed), candidate readiness is no longer granted.
    await rm(maintenanceFile);
    expect((await health.getReadinessHealth()).ready).toBe(false);
    expect(regularDbImported).toBe(false);

    // After activation (committed server), ordinary readiness requires full healthy activation
    // even if SWITCHY_UPDATE_CANDIDATE=1 remains in env during a later draining/installing upgrade.
    vi.doMock("@/lib/db", () => ({ db: database }));
    health.setCandidateActivationState("active");
    await writeFile(maintenanceFile, "{}");
    expect((await health.getReadinessHealth()).ready).toBe(false);

    markSubsystemsReady(health);
    expect((await health.getReadinessHealth()).ready).toBe(true);
  } finally {
    connection.close();
  }
});

it("fails candidate pre-commit readiness without creating files when the database is missing or unmigrated", async () => {
  const root = await tempDirs.create("switchy-candidate-unmigrated-");
  const runtimeDir = path.join(root, "runtime");
  await mkdir(runtimeDir, { recursive: true });
  await writeFile(path.join(runtimeDir, "update-maintenance.json"), "{}");
  await writeFile(
    path.join(runtimeDir, "process.json"),
    JSON.stringify({ pid: process.pid, instanceId: "candidate-unmigrated", version: APP_VERSION })
  );

  vi.doMock("@/lib/db", () => {
    throw new Error("candidate readiness must not import @/lib/db");
  });
  const health = await import("@/lib/runtime/health");
  health.resetRuntimeHealthForTests();
  health.setCandidateActivationState("deferred");
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("SWITCHY_HOME", root);
  vi.stubEnv("SWITCHY_UPDATE_CANDIDATE", "1");
  vi.stubEnv("SWITCHY_INSTANCE_ID", "candidate-unmigrated");

  // Missing DB must fail without creating data directories or switchy.db.
  expect(await health.getReadinessHealth()).toEqual({
    ready: false,
    databaseAvailable: false,
    schedulerInitialization: "pending",
    queueRecovery: "pending",
  });
  expect(existsSync(path.join(root, "data"))).toBe(false);

  // Empty unmigrated DB must fail clearly.
  const productionDir = path.join(root, "data", "production");
  await mkdir(productionDir, { recursive: true });
  const { connection, database } = harness.connect(path.join(productionDir, "switchy.db"));
  try {
    expect(await health.getReadinessHealth()).toEqual({
      ready: false,
      databaseAvailable: false,
      schedulerInitialization: "pending",
      queueRecovery: "pending",
    });

    // Migrated schema whose Drizzle migration journal is behind must also fail.
    migrateLocalDatabase(database, path.join(process.cwd(), "drizzle"));
    const drizzleMigrations = sqliteTable("__drizzle_migrations", {
      id: integer("id").primaryKey(),
      hash: text("hash").notNull(),
      createdAt: integer("created_at"),
    });
    database.delete(drizzleMigrations).run();
    expect(await health.getReadinessHealth()).toEqual({
      ready: false,
      databaseAvailable: true,
      schedulerInitialization: "pending",
      queueRecovery: "pending",
    });
  } finally {
    connection.close();
  }
});

it("waits for durable work to finish before permitting lifecycle updates", async () => {
  const { database } = harness.createDatabase();
  vi.doMock("@/lib/db", () => ({ db: database }));
  vi.doMock("@/lib/jobs/scheduler", () => ({ getSchedulerStatus: async () => ({ isRunning: false }) }));
  let draining = false;
  vi.doMock("@/lib/runtime/update-maintenance", () => ({
    hasActiveAIExecution: () => false,
    hasRecentMutation: () => false,
    isUpdateMaintenance: () => draining,
  }));
  const { GET } = await import("@/app/api/lifecycle/activity/route");
  const request = new Request("http://localhost/api/lifecycle/activity");
  expect(await (await GET(request)).json()).toMatchObject({ idle: true, canDrain: true });
  database.insert(aiWorkItems).values({ id: "queued", workType: "match_jobs", payloadJson: "{}", status: "queued" }).run();
  expect(await (await GET(request)).json()).toMatchObject({ idle: false, blocker: "Waiting for match work." });
  draining = true;
  expect(await (await GET(request)).json()).toMatchObject({ idle: true, draining: true });
  draining = false;
  database.update(aiWorkItems).set({ availableAt: new Date(Date.now() + 60_000) }).where(eq(aiWorkItems.id, "queued")).run();
  expect(await (await GET(request)).json()).toMatchObject({ idle: true });
  database.update(aiWorkItems).set({ availableAt: new Date(), cancelRequested: true }).where(eq(aiWorkItems.id, "queued")).run();
  expect(await (await GET(request)).json()).toMatchObject({ idle: true });
  database.update(aiWorkItems).set({ status: "running", cancelRequested: false }).where(eq(aiWorkItems.id, "queued")).run();
  draining = true;
  expect(await (await GET(request)).json()).toMatchObject({ idle: false, draining: true });
  database.update(aiWorkItems).set({ status: "completed" }).where(eq(aiWorkItems.id, "queued")).run();
  expect(await (await GET(request)).json()).toMatchObject({ idle: true });
});
