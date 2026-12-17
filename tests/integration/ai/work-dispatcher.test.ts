import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import {
  companies,
  jobs,
  matchLogs,
  matchSessionJobs,
  matchSessions,
  aiWorkItems,
  scrapeSessions,
  scrapingLogs,
} from "@/lib/db/schema";
import { DrizzleScraperRepository } from "@/lib/scraper/infrastructure/repository";
import { stopMatchSession } from "@/lib/scraper/matching/lifecycle";
import { AIWorkDispatcher } from "@/lib/ai/work-items/dispatcher";
import { enqueueMatchWork } from "@/lib/ai/work-items/repository";
import { InProcessLocalDataOperationGate } from "@/lib/runtime/data-operation-gate";
import { createSqliteTestHarness } from "@test/helpers/sqlite-test-database";

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/ai/runtime-context", () => ({
  resolveAIContextForCapability: vi.fn(),
}));
vi.mock("@/lib/ai/matcher", () => ({ matchWithTracking: vi.fn() }));
vi.mock("@/lib/ai/matcher/execution/work-executor", () => ({ executeMatchWork: vi.fn() }));

const sqlite = createSqliteTestHarness("switchy-work-dispatcher-");
const createTestDatabase = () => sqlite.createDatabase().database;

function seedCompanyAndSession(database: ReturnType<typeof createTestDatabase>) {
  const company = database
    .insert(companies)
    .values({ name: "Acme", careersUrl: "https://example.com/jobs" })
    .returning({ id: companies.id })
    .get();
  database.insert(scrapeSessions).values({
    id: "session-1",
    triggerSource: "manual",
    companiesTotal: 1,
  }).run();
  return company;
}

async function persistMatchableJob(
  database: ReturnType<typeof createTestDatabase>,
  companyId: number,
  jobCount = 1
) {
  const repository = new DrizzleScraperRepository(database);
  const externalIds = Array.from(
    { length: jobCount },
    (_, index) => `role-${index + 1}`
  );
  return repository.persistScrapeResult({
    companyId,
    openExternalIds: externalIds,
    archiveMissing: true,
    statusesToArchive: ["new"],
    jobsToInsert: externalIds.map((externalId, index) => ({
      externalId,
      title: `Role ${index + 1}`,
      url: `https://example.com/jobs/${index + 1}`,
      description: "Detailed role description",
      status: "new",
    })),
    existingJobUpdates: [],
    startedAtMs: Date.now(),
    enableMatching: true,
    log: {
      sessionId: "session-1",
      triggerSource: "manual",
      platform: "greenhouse",
      status: "success",
      jobsFound: 1,
      jobsFiltered: 0,
    },
  });
}

describe("AIWorkDispatcher", () => {
  it("claims independent durable sessions concurrently while provider work is pending", async () => {
    const database = createTestDatabase();
    enqueueMatchWork(database, {
      id: "concurrent-session-1",
      jobIds: [1],
      triggerSource: "manual",
      now: new Date(0),
    });
    enqueueMatchWork(database, {
      id: "concurrent-session-2",
      jobIds: [2],
      triggerSource: "manual",
      now: new Date(1),
    });
    const bothStarted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let active = 0;
    let maxActive = 0;
    const executeMatch = vi.fn(async (jobIds: number[]) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      if (active === 2) bothStarted.resolve();
      await release.promise;
      active -= 1;
      return new Map(jobIds.map((jobId) => [jobId, {
        score: 90,
        reasons: [],
        matchedSkills: [],
      }]));
    });
    const dispatcher = new AIWorkDispatcher(database, executeMatch);

    const pending = dispatcher.runAvailable();
    await bothStarted.promise;
    expect(maxActive).toBe(2);
    release.resolve();
    const summary = await pending;

    expect(summary).toMatchObject({ claimed: 2, completed: 2, failed: 0 });
    expect(database.select().from(aiWorkItems).all()).toEqual([
      expect.objectContaining({ id: "concurrent-session-1", status: "completed" }),
      expect.objectContaining({ id: "concurrent-session-2", status: "completed" }),
    ]);
  });

  it("resumes a durable matching handoff after a crash following scrape commit", async () => {
    const database = createTestDatabase();
    const company = seedCompanyAndSession(database);
    const repository = new DrizzleScraperRepository(database);
    const persisted = await repository.persistScrapeResult({
      companyId: company.id,
      openExternalIds: ["role-1"],
      archiveMissing: true,
      statusesToArchive: ["new"],
      jobsToInsert: [
        {
          externalId: "role-1",
          title: "Role 1",
          url: "https://example.com/jobs/1",
          description: "Detailed role description",
          status: "new",
        },
      ],
      existingJobUpdates: [],
      startedAtMs: Date.now(),
      enableMatching: true,
      log: {
        sessionId: "session-1",
        triggerSource: "manual",
        platform: "greenhouse",
        status: "success",
        jobsFound: 1,
        jobsFiltered: 0,
      },
    });
    const executeMatch = vi.fn(async (jobIds: number[]) =>
      new Map(
        jobIds.map((jobId) => [
          jobId,
          {
            score: 90,
            reasons: [],
            matchedSkills: [],
          },
        ])
      )
    );
    expect(database.select().from(matchSessions).get()).toMatchObject({
      id: persisted.matchOutboxId,
      status: "queued",
      jobsTotal: 1,
    });

    // A newly constructed dispatcher represents the process restarting after commit.
    const dispatcher = new AIWorkDispatcher(database, executeMatch);
    const summary = await dispatcher.runAvailable();

    expect(executeMatch).toHaveBeenCalledWith(
      persisted.matchableJobIds,
      expect.objectContaining({
        sessionId: persisted.matchOutboxId,
        signal: expect.any(AbortSignal),
      })
    );
    expect(summary).toMatchObject({ claimed: 1, completed: 1, failed: 0 });
    expect(database.select().from(aiWorkItems).get()).toMatchObject({
      id: persisted.matchOutboxId,
      status: "completed",
      workerId: null,
      leaseExpiresAt: null,
    });
    expect(database.select().from(scrapingLogs).get()).toMatchObject({
      matcherStatus: "completed",
      matcherJobsCompleted: 1,
      matcherErrorCount: 0,
    });
  });

  it("does not repeat paid matching after a crash between match completion and outbox completion", async () => {
    const database = createTestDatabase();
    const company = seedCompanyAndSession(database);
    const repository = new DrizzleScraperRepository(database);
    const persisted = await repository.persistScrapeResult({
      companyId: company.id,
      openExternalIds: ["role-1"],
      archiveMissing: true,
      statusesToArchive: ["new"],
      jobsToInsert: [
        {
          externalId: "role-1",
          title: "Role 1",
          url: "https://example.com/jobs/1",
          description: "Detailed role description",
          status: "new",
        },
      ],
      existingJobUpdates: [],
      startedAtMs: Date.now(),
      enableMatching: true,
      log: {
        sessionId: "session-1",
        triggerSource: "manual",
        platform: "greenhouse",
        status: "success",
        jobsFound: 1,
        jobsFiltered: 0,
      },
    });
    if (!persisted.matchOutboxId) throw new Error("Expected a durable match handoff.");
    database
      .update(matchSessions)
      .set({
        status: "completed",
        jobsCompleted: 1,
        jobsSucceeded: 1,
        jobsFailed: 0,
        completedAt: new Date(),
      })
      .where(eq(matchSessions.id, persisted.matchOutboxId))
      .run();
    const executeMatch = vi.fn();
    const dispatcher = new AIWorkDispatcher(database, executeMatch);

    const summary = await dispatcher.runAvailable();

    expect(executeMatch).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ claimed: 1, completed: 1, failed: 0 });
    expect(
      database
        .select()
        .from(aiWorkItems)
        .where(eq(aiWorkItems.id, persisted.matchOutboxId))
        .get()
    ).toMatchObject({ status: "completed" });
  });

  it("enforces the match-session lifecycle before parent scrape data can be deleted", async () => {
    const database = createTestDatabase();
    const company = seedCompanyAndSession(database);
    const repository = new DrizzleScraperRepository(database);
    const persisted = await repository.persistScrapeResult({
      companyId: company.id,
      openExternalIds: ["role-1"],
      archiveMissing: true,
      statusesToArchive: ["new"],
      jobsToInsert: [
        {
          externalId: "role-1",
          title: "Role 1",
          url: "https://example.com/jobs/1",
          description: "Detailed role description",
          status: "new",
        },
      ],
      existingJobUpdates: [],
      startedAtMs: Date.now(),
      enableMatching: true,
      log: {
        sessionId: "session-1",
        triggerSource: "manual",
        platform: "greenhouse",
        status: "success",
        jobsFound: 1,
        jobsFiltered: 0,
      },
    });
    if (!persisted.matchOutboxId) throw new Error("Expected a durable match handoff.");

    expect(() =>
      database.delete(scrapeSessions).where(eq(scrapeSessions.id, "session-1")).run()
    ).toThrow();

    database
      .delete(matchSessions)
      .where(eq(matchSessions.id, persisted.matchOutboxId))
      .run();

    expect(
      database
        .select()
        .from(aiWorkItems)
        .where(eq(aiWorkItems.id, persisted.matchOutboxId))
        .get()
    ).toBeUndefined();
    expect(() =>
      database.delete(scrapeSessions).where(eq(scrapeSessions.id, "session-1")).run()
    ).not.toThrow();
  });

  it.each(["queued", "running"] as const)(
    "atomically stops a %s durable auto-match without dispatching it again",
    async (outboxStatus) => {
      const database = createTestDatabase();
      const company = seedCompanyAndSession(database);
      const persisted = await persistMatchableJob(database, company.id);
      if (!persisted.matchOutboxId) throw new Error("Expected a durable match handoff.");
      if (outboxStatus === "running") {
        database
          .update(matchSessions)
          .set({ status: "in_progress" })
          .where(eq(matchSessions.id, persisted.matchOutboxId))
          .run();
        database
          .update(aiWorkItems)
          .set({
            status: "running",
            workerId: "worker-1",
            leaseExpiresAt: new Date(Date.now() + 60_000),
          })
          .where(eq(aiWorkItems.id, persisted.matchOutboxId))
          .run();
      }

      const result = await stopMatchSession(persisted.matchOutboxId, database);
      const executeMatch = vi.fn();
      const dispatcher = new AIWorkDispatcher(database, executeMatch);
      await dispatcher.runAvailable();

      expect(result).toEqual({ exists: true, stopped: true, status: "cancelled" });
      expect(executeMatch).not.toHaveBeenCalled();
      expect(
        database
          .select()
          .from(matchSessions)
          .where(eq(matchSessions.id, persisted.matchOutboxId))
          .get()
      ).toMatchObject({ status: "cancelled" });
      expect(
        database
          .select()
          .from(aiWorkItems)
          .where(eq(aiWorkItems.id, persisted.matchOutboxId))
          .get()
      ).toMatchObject({
        status: "cancelled",
        workerId: null,
        leaseExpiresAt: null,
      });
      expect(database.select().from(scrapingLogs).get()).toMatchObject({
        matcherStatus: "failed",
        matcherJobsCompleted: 0,
      });
    }
  );

  it("uses committed job checkpoints when stopping a running auto-match", async () => {
    const database = createTestDatabase();
    const company = seedCompanyAndSession(database);
    const persisted = await persistMatchableJob(database, company.id);
    if (!persisted.matchOutboxId) throw new Error("Expected a durable match handoff.");
    database.insert(matchLogs).values({
      sessionId: persisted.matchOutboxId,
      jobId: persisted.matchableJobIds[0],
      status: "success",
      score: 91,
    }).run();
    database
      .update(matchSessions)
      .set({ status: "in_progress", jobsCompleted: 0, jobsSucceeded: 0 })
      .where(eq(matchSessions.id, persisted.matchOutboxId))
      .run();
    database
      .update(aiWorkItems)
      .set({
        status: "running",
        workerId: "worker-1",
        leaseExpiresAt: new Date(Date.now() + 60_000),
      })
      .where(eq(aiWorkItems.id, persisted.matchOutboxId))
      .run();

    await stopMatchSession(persisted.matchOutboxId, database);

    expect(
      database
        .select()
        .from(matchSessions)
        .where(eq(matchSessions.id, persisted.matchOutboxId))
        .get()
    ).toMatchObject({
      status: "cancelled",
      jobsCompleted: 1,
      jobsSucceeded: 1,
      jobsFailed: 0,
    });
    expect(database.select().from(scrapingLogs).get()).toMatchObject({
      matcherStatus: "failed",
      matcherJobsCompleted: 1,
      matcherErrorCount: 0,
    });
  });

  it("recovers an expired matcher lease and finishes the original outbox item", async () => {
    const database = createTestDatabase();
    const company = seedCompanyAndSession(database);
    const log = database
      .insert(scrapingLogs)
      .values({
        companyId: company.id,
        sessionId: "session-1",
        status: "success",
        jobsFound: 1,
        jobsAdded: 1,
        jobsUpdated: 0,
        jobsFiltered: 0,
        jobsArchived: 0,
        duration: 10,
        matcherStatus: "in_progress",
        matcherJobsTotal: 1,
        matcherJobsCompleted: 0,
      })
      .returning({ id: scrapingLogs.id })
      .get();
    database.insert(matchSessions).values({
      id: "outbox-expired",
      triggerSource: "auto_match",
      companyId: company.id,
      status: "in_progress",
      jobsTotal: 1,
      jobsCompleted: 0,
      jobsSucceeded: 0,
      jobsFailed: 0,
      errorCount: 0,
    }).run();
    database.insert(aiWorkItems).values({
      id: "outbox-expired",
      workType: "match_jobs",
      matchSessionId: "outbox-expired",
      scrapingLogId: log.id,
      companyId: company.id,
      payloadJson: JSON.stringify({
        jobIds: [42],
        triggerSource: "auto_match",
        companyId: company.id,
        scrapingLogId: log.id,
      }),
      status: "running",
      attemptCount: 1,
      maxAttempts: 3,
      availableAt: new Date(0),
      workerId: "dead-worker",
      leaseExpiresAt: new Date(0),
    }).run();
    const executeMatch = vi.fn(async () =>
      new Map([
        [
          42,
          {
            score: 90,
            reasons: [],
            matchedSkills: [],
          },
        ],
      ])
    );
    const dispatcher = new AIWorkDispatcher(database, executeMatch);

    const summary = await dispatcher.runAvailable();

    expect(summary).toMatchObject({ recovered: 1, claimed: 1, completed: 1 });
    expect(database.select().from(aiWorkItems).where(
      eq(aiWorkItems.id, "outbox-expired")
    ).get()).toMatchObject({
      status: "completed",
      attemptCount: 2,
    });
  });

  it("completes from paid checkpoints without repeating provider work", async () => {
    const database = createTestDatabase();
    const company = seedCompanyAndSession(database);
    const repository = new DrizzleScraperRepository(database);
    const persisted = await repository.persistScrapeResult({
      companyId: company.id,
      openExternalIds: ["role-1"],
      archiveMissing: true,
      statusesToArchive: ["new"],
      jobsToInsert: [
        {
          externalId: "role-1",
          title: "Role 1",
          url: "https://example.com/jobs/1",
          description: "Detailed role description",
          status: "new",
        },
      ],
      existingJobUpdates: [],
      startedAtMs: Date.now(),
      enableMatching: true,
      log: {
        sessionId: "session-1",
        triggerSource: "manual",
        platform: "greenhouse",
        status: "success",
        jobsFound: 1,
        jobsFiltered: 0,
      },
    });
    if (!persisted.matchOutboxId) throw new Error("Expected a durable match handoff.");
    database.insert(matchLogs).values([
      {
        sessionId: persisted.matchOutboxId,
        jobId: persisted.matchableJobIds[0],
        status: "failed",
        errorMessage: "earlier failure",
      },
      {
        sessionId: persisted.matchOutboxId,
        jobId: persisted.matchableJobIds[0],
        status: "success",
        score: 92,
      },
    ]).run();
    database
      .update(aiWorkItems)
      .set({ maxAttempts: 1 })
      .where(eq(aiWorkItems.id, persisted.matchOutboxId))
      .run();
    const executeMatch = vi.fn(async () => {
      throw new Error("provider unavailable");
    });
    const dispatcher = new AIWorkDispatcher(database, executeMatch);

    const summary = await dispatcher.runAvailable();

    expect(summary).toMatchObject({ claimed: 1, completed: 1, failed: 0 });
    expect(executeMatch).not.toHaveBeenCalled();
    expect(
      database
        .select()
        .from(matchSessions)
        .where(eq(matchSessions.id, persisted.matchOutboxId))
        .get()
    ).toMatchObject({
      status: "completed",
      jobsCompleted: 1,
      jobsSucceeded: 1,
      jobsFailed: 0,
    });
    expect(database.select().from(scrapingLogs).get()).toMatchObject({
      matcherStatus: "completed",
      matcherJobsCompleted: 1,
      matcherErrorCount: 0,
    });
  });

  it("closes exhausted work with the latest paid checkpoint", async () => {
    const database = createTestDatabase();
    const company = seedCompanyAndSession(database);
    const persisted = await persistMatchableJob(database, company.id, 2);
    if (!persisted.matchOutboxId) throw new Error("Expected a durable match handoff.");
    database.insert(matchLogs).values({
      sessionId: persisted.matchOutboxId,
      jobId: persisted.matchableJobIds[0],
      status: "success",
      score: 92,
    }).run();
    database
      .update(aiWorkItems)
      .set({ maxAttempts: 1 })
      .where(eq(aiWorkItems.id, persisted.matchOutboxId))
      .run();
    const executeMatch = vi.fn(async () => {
      throw new Error("provider unavailable");
    });
    const dispatcher = new AIWorkDispatcher(database, executeMatch);

    const summary = await dispatcher.runAvailable();

    expect(executeMatch).toHaveBeenCalledWith(
      [persisted.matchableJobIds[1]],
      expect.any(Object)
    );
    expect(summary).toMatchObject({ claimed: 1, failed: 1, retried: 0 });
    expect(
      database
        .select()
        .from(matchSessions)
        .where(eq(matchSessions.id, persisted.matchOutboxId))
        .get()
    ).toMatchObject({
      status: "failed",
      jobsCompleted: 2,
      jobsSucceeded: 1,
      jobsFailed: 1,
    });
    expect(database.select().from(scrapingLogs).get()).toMatchObject({
      matcherStatus: "failed",
      matcherJobsCompleted: 2,
      matcherErrorCount: 1,
    });
  });

  it("aborts in-flight matching when the durable session is stopped", async () => {
    const database = createTestDatabase();
    const company = seedCompanyAndSession(database);
    const persisted = await persistMatchableJob(database, company.id);
    if (!persisted.matchOutboxId) throw new Error("Expected a durable match handoff.");
    const dataOperationGate = new InProcessLocalDataOperationGate();
    const started = Promise.withResolvers<AbortSignal>();
    const executeMatch = vi.fn(
      async (jobIds, options): Promise<never> =>
        dataOperationGate.runMatch(
          { jobIds, sessionId: options.sessionId },
          options.signal,
          async (signal) =>
            new Promise((_resolve, reject) => {
              started.resolve(signal);
              signal.addEventListener(
                "abort",
                () => reject(signal.reason),
                { once: true }
              );
            })
        )
    );
    const dispatcher = new AIWorkDispatcher(database, executeMatch, {
      heartbeatIntervalMs: 60_000,
    });

    const running = dispatcher.runAvailable();
    const signal = await started.promise;
    await stopMatchSession(
      persisted.matchOutboxId,
      database,
      dataOperationGate
    );
    const summary = await running;

    expect(signal.aborted).toBe(true);
    expect(summary).toMatchObject({ completed: 0, retried: 0, failed: 0 });
    expect(
      database
        .select()
        .from(aiWorkItems)
        .where(eq(aiWorkItems.id, persisted.matchOutboxId))
        .get()
    ).toMatchObject({ status: "cancelled", workerId: null });
  });

  it("aborts in-flight manual matching when its session is stopped", async () => {
    const database = createTestDatabase();
    database.insert(matchSessions).values({
      id: "manual-session",
      status: "in_progress",
      triggerSource: "manual",
      jobsTotal: 1,
    }).run();
    const dataOperationGate = new InProcessLocalDataOperationGate();
    const started = Promise.withResolvers<void>();
    const matching = dataOperationGate.runMatch(
      { jobIds: [1], sessionId: "manual-session" },
      undefined,
      async (signal): Promise<never> =>
        new Promise((_resolve, reject) => {
          started.resolve();
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        })
    );
    await started.promise;

    await stopMatchSession("manual-session", database, dataOperationGate);

    await expect(matching).rejects.toMatchObject({ name: "AbortError" });
    expect(
      database
        .select()
        .from(matchSessions)
        .where(eq(matchSessions.id, "manual-session"))
        .get()
    ).toMatchObject({ status: "cancelled" });
  });

  it("closes an exhausted recovered lease with its durable checkpoint counters", async () => {
    const database = createTestDatabase();
    const company = seedCompanyAndSession(database);
    const repository = new DrizzleScraperRepository(database);
    const persisted = await repository.persistScrapeResult({
      companyId: company.id,
      openExternalIds: ["role-1"],
      archiveMissing: true,
      statusesToArchive: ["new"],
      jobsToInsert: [
        {
          externalId: "role-1",
          title: "Role 1",
          url: "https://example.com/jobs/1",
          description: "Detailed role description",
          status: "new",
        },
      ],
      existingJobUpdates: [],
      startedAtMs: Date.now(),
      enableMatching: true,
      log: {
        sessionId: "session-1",
        triggerSource: "manual",
        platform: "greenhouse",
        status: "success",
        jobsFound: 1,
        jobsFiltered: 0,
      },
    });
    if (!persisted.matchOutboxId) throw new Error("Expected a durable match handoff.");
    database.insert(matchLogs).values([
      {
        sessionId: persisted.matchOutboxId,
        jobId: persisted.matchableJobIds[0],
        status: "failed",
        errorMessage: "earlier failure",
      },
      {
        sessionId: persisted.matchOutboxId,
        jobId: persisted.matchableJobIds[0],
        status: "success",
        score: 90,
      },
    ]).run();
    database
      .update(matchSessions)
      .set({ status: "in_progress" })
      .where(eq(matchSessions.id, persisted.matchOutboxId))
      .run();
    database
      .update(aiWorkItems)
      .set({
        status: "running",
        attemptCount: 3,
        maxAttempts: 3,
        workerId: "dead-worker",
        leaseExpiresAt: new Date(0),
      })
      .where(eq(aiWorkItems.id, persisted.matchOutboxId))
      .run();
    const dispatcher = new AIWorkDispatcher(database, vi.fn());

    const summary = await dispatcher.runAvailable();

    expect(summary).toMatchObject({ recovered: 1, claimed: 0 });
    expect(
      database
        .select()
        .from(matchSessions)
        .where(eq(matchSessions.id, persisted.matchOutboxId))
        .get()
    ).toMatchObject({
      status: "failed",
      jobsCompleted: 1,
      jobsSucceeded: 1,
      jobsFailed: 0,
    });
    expect(database.select().from(scrapingLogs).get()).toMatchObject({
      matcherStatus: "failed",
      matcherJobsCompleted: 1,
      matcherErrorCount: 0,
    });
  });

  it("reports the next lease expiry so a restarted process schedules recovery", async () => {
    const database = createTestDatabase();
    const company = seedCompanyAndSession(database);
    const log = database
      .insert(scrapingLogs)
      .values({
        companyId: company.id,
        sessionId: "session-1",
        status: "success",
        matcherStatus: "in_progress",
        matcherJobsTotal: 1,
      })
      .returning({ id: scrapingLogs.id })
      .get();
    const leaseExpiresAt = new Date(Date.now() + 60_000);
    database.insert(matchSessions).values({
      id: "outbox-waiting-for-lease",
      triggerSource: "auto_match",
      companyId: company.id,
      status: "in_progress",
      jobsTotal: 1,
      jobsCompleted: 0,
      jobsSucceeded: 0,
      jobsFailed: 0,
      errorCount: 0,
    }).run();
    database.insert(aiWorkItems).values({
      id: "outbox-waiting-for-lease",
      workType: "match_jobs",
      matchSessionId: "outbox-waiting-for-lease",
      scrapingLogId: log.id,
      companyId: company.id,
      payloadJson: JSON.stringify({
        jobIds: [42],
        triggerSource: "auto_match",
        companyId: company.id,
        scrapingLogId: log.id,
      }),
      status: "running",
      attemptCount: 1,
      workerId: "crashed-worker",
      leaseExpiresAt,
    }).run();
    const executeMatch = vi.fn();
    const dispatcher = new AIWorkDispatcher(database, executeMatch);

    const summary = await dispatcher.runAvailable();

    expect(executeMatch).not.toHaveBeenCalled();
    if (!summary.nextAvailableAt) throw new Error("Expected a scheduled lease recovery.");
    expect(Math.floor(summary.nextAvailableAt.getTime() / 1_000)).toBe(
      Math.floor(leaseExpiresAt.getTime() / 1_000)
    );
  });

  it("fails rate-limited match work cleanly instead of looping once its retry window expires", async () => {
    const database = createTestDatabase();
    const company = seedCompanyAndSession(database);
    const job = database.insert(jobs).values({
      companyId: company.id,
      title: "Rate Limited Role",
      url: "https://example.test/rate-limited-role",
    }).returning({ id: jobs.id }).get();
    const queued = enqueueMatchWork(database, {
      id: "rate-limit-deadline-session",
      jobIds: [job.id],
      triggerSource: "manual",
      now: new Date(Date.now() - 60_000),
    });
    const { AIRateLimitError } = await import("@/lib/ai/shared/errors");
    const executeMatch = vi.fn(async () => {
      throw new AIRateLimitError("provider quota exhausted", undefined, 30 * 60_000);
    });
    const dispatcher = new AIWorkDispatcher(database, executeMatch);

    const summary = await dispatcher.runAvailable();

    expect(summary).toMatchObject({ claimed: 1, failed: 1, retried: 0, nextAvailableAt: null });
    expect(database.select().from(aiWorkItems).where(eq(aiWorkItems.id, queued.sessionId)).get()).toMatchObject({
      status: "failed",
      lastErrorCode: "rate_limit",
    });
    expect(database.select().from(matchSessions).where(eq(matchSessions.id, queued.sessionId)).get()).toMatchObject({
      status: "failed",
      jobsCompleted: 1,
      jobsFailed: 1,
    });
    expect(database.select().from(matchSessionJobs).where(eq(matchSessionJobs.sessionId, queued.sessionId)).get()).toMatchObject({
      analysisStatus: "failed",
      matchStatus: "failed",
      errorCode: "rate_limit",
    });
    expect(database.select().from(matchLogs).where(eq(matchLogs.sessionId, queued.sessionId)).get()).toMatchObject({
      status: "failed",
      errorType: "rate_limit",
    });
  });
});
