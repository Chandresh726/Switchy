import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import {
  aiWorkItems,
  companies,
  matchSessions,
  scrapeMatchOutbox,
  scrapeQueueItems,
  scrapeSessions,
  scrapingLogs,
} from "@/lib/db/schema";

import {
  deleteScrapeHistory,
  DrizzleScrapeHistoryStore,
  pruneScrapeHistory,
} from "@/lib/scraper/history";
import { serializeFetchResult } from "@/lib/scraper/queue/fetch-result-persistence";
import { createSqliteTestHarness } from "@test/helpers/sqlite-test-database";

vi.mock("@/lib/db", () => ({ db: {} }));

const sqlite = createSqliteTestHarness("switchy-scrape-history-");
const createTestDatabase = () => sqlite.createDatabase().database;

describe("deleteScrapeHistory", () => {
  it("returns matching list/detail outcome counts across sessions, retries, and intentional skips", () => {
    const database = createTestDatabase();
    const company = database.insert(companies).values({ name: "Outcomes", careersUrl: "https://example.com/outcomes" }).returning().get();
    database.insert(scrapeSessions).values([
      { id: "warning-run", triggerSource: "manual", status: "completed" },
      { id: "skip-run", triggerSource: "manual", status: "completed" },
    ]).run();
    database.insert(scrapingLogs).values([
      { sessionId: "warning-run", companyId: company.id, status: "error", startedAt: new Date(1000) },
      { sessionId: "warning-run", companyId: company.id, status: "success", startedAt: new Date(2000) },
      { sessionId: "warning-run", companyId: null, status: "partial", startedAt: new Date(3000) },
    ]).run();
    database.insert(scrapeQueueItems).values({
      id: "skip", sessionId: "skip-run", companyId: company.id, status: "completed",
      resultJson: serializeFetchResult({
        companyId: company.id, companyName: company.name, success: true, outcome: "success", skipped: true,
        jobsFound: 0, jobsAdded: 0, jobsUpdated: 0, jobsFiltered: 0, jobsArchived: 0,
        platform: "greenhouse", duration: 0,
      }),
    }).run();
    const store = new DrizzleScrapeHistoryStore(database);
    const rows = store.list({ limit: 20, offset: 0 }).sessions;
    expect(rows.find((row) => row.id === "warning-run")?.outcomeCounts)
      .toEqual({ success: 1, partial: 1, failed: 0, cancelled: 0, skipped: 0 });
    expect(rows.find((row) => row.id === "skip-run")?.outcomeCounts)
      .toEqual({ success: 0, partial: 0, failed: 0, cancelled: 0, skipped: 1 });
    for (const row of rows) expect(store.getDetail(row.id)?.session.outcomeCounts).toEqual(row.outcomeCounts);
  });

  it("rejects deletion of a specific active scrape session", () => {
    const database = createTestDatabase();
    database.insert(scrapeSessions).values({
      id: "active-session",
      triggerSource: "manual",
      status: "in_progress",
      companiesTotal: 1,
    }).run();

    const result = deleteScrapeHistory("active-session", database);

    expect(result).toEqual({ active: true, deleted: 0 });
    expect(database.select().from(scrapeSessions).all()).toHaveLength(1);
  });

  it("clears terminal history without deleting active leased work", () => {
    const database = createTestDatabase();
    const company = database
      .insert(companies)
      .values({ name: "One", careersUrl: "https://example.com/one" })
      .returning({ id: companies.id })
      .get();
    database.insert(scrapeSessions).values([
      {
        id: "active-session",
        triggerSource: "manual",
        status: "in_progress",
        companiesTotal: 1,
      },
      {
        id: "completed-session",
        triggerSource: "manual",
        status: "completed",
        companiesTotal: 0,
        completedAt: new Date(),
      },
    ]).run();
    database.insert(scrapeQueueItems).values({
      id: "running-item",
      sessionId: "active-session",
      companyId: company.id,
      status: "running",
      workerId: "worker-1",
      leaseExpiresAt: new Date(Date.now() + 60_000),
    }).run();

    const result = deleteScrapeHistory(undefined, database);

    expect(result).toEqual({ active: false, deleted: 1 });
    expect(
      database
        .select()
        .from(scrapeSessions)
        .where(eq(scrapeSessions.id, "active-session"))
        .get()
    ).toBeDefined();
    expect(database.select().from(scrapeQueueItems).get()).toMatchObject({
      id: "running-item",
      status: "running",
    });
  });

  it("preserves a stopped session until its running item acknowledges cancellation", () => {
    const database = createTestDatabase();
    const company = database
      .insert(companies)
      .values({ name: "One", careersUrl: "https://example.com/one" })
      .returning({ id: companies.id })
      .get();
    database.insert(scrapeSessions).values({
      id: "stopping-session",
      triggerSource: "manual",
      status: "failed",
      companiesTotal: 1,
      completedAt: new Date(),
    }).run();
    database.insert(scrapeQueueItems).values({
      id: "cancelling-item",
      sessionId: "stopping-session",
      companyId: company.id,
      status: "running",
      workerId: "worker-1",
      cancelRequested: true,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    }).run();

    expect(deleteScrapeHistory("stopping-session", database)).toEqual({
      active: true,
      deleted: 0,
    });
    expect(deleteScrapeHistory(undefined, database)).toEqual({
      active: false,
      deleted: 0,
    });
    expect(database.select().from(scrapeSessions).get()).toBeDefined();
    expect(database.select().from(scrapeQueueItems).get()).toMatchObject({
      status: "running",
      cancelRequested: true,
    });
  });

  it("clears terminal sessions referenced by legacy scrape match outbox rows", () => {
    const database = createTestDatabase();
    const company = database
      .insert(companies)
      .values({ name: "Legacy Outbox Co", careersUrl: "https://example.com/legacy-outbox" })
      .returning()
      .get();
    database.insert(scrapeSessions).values({
      id: "legacy-outbox-session",
      triggerSource: "manual",
      status: "completed",
      companiesTotal: 1,
      completedAt: new Date(),
    }).run();
    const log = database.insert(scrapingLogs).values({
      companyId: company.id,
      sessionId: "legacy-outbox-session",
      status: "success",
    }).returning({ id: scrapingLogs.id }).get();
    database.insert(matchSessions).values({
      id: "legacy-outbox-match",
      triggerSource: "auto_match",
      companyId: company.id,
      status: "completed",
      jobsTotal: 1,
    }).run();
    database.insert(scrapeMatchOutbox).values({
      id: "legacy-outbox-match",
      scrapingLogId: log.id,
      companyId: company.id,
      jobIdsJson: "[]",
      status: "failed",
    }).run();

    expect(deleteScrapeHistory("legacy-outbox-session", database)).toEqual({
      active: false,
      deleted: 1,
    });
    expect(database.select().from(scrapeSessions).all()).toHaveLength(0);
    expect(database.select().from(matchSessions).all()).toHaveLength(0);
    expect(database.select().from(scrapeMatchOutbox).all()).toHaveLength(0);
  });
});

describe("DrizzleScrapeHistoryStore", () => {
  it("prioritizes active companies before pagination and counts actual outcomes across all 151 companies", () => {
    const database = createTestDatabase();
    const rows = database.insert(companies).values(Array.from({ length: 151 }, (_, index) => ({
      name: `Company ${String(index).padStart(3, "0")}`, careersUrl: `https://example.com/${index}`,
    }))).returning().all();
    database.insert(scrapeSessions).values({
      id: "live", triggerSource: "manual", status: "in_progress", companiesTotal: 151,
    }).run();
    const resultJson = (companyId: number, outcome: "success" | "partial" | "error") => JSON.stringify({
      companyId, companyName: "Company", success: outcome === "success", outcome, platform: null,
      jobsFound: 0, jobsAdded: 0, jobsUpdated: 0, jobsFiltered: 0, jobsArchived: 0, duration: 1,
    });
    database.insert(scrapeQueueItems).values(rows.map((company, index) => ({
      id: `item-${index}`, sessionId: "live", companyId: company.id,
      status: index === 150 ? "running" : index === 149 ? "queued" : index === 148 ? "cancelled" : "completed",
      resultJson: index === 147 ? resultJson(company.id, "error")
        : index === 146 ? resultJson(company.id, "partial")
        : index === 145 ? resultJson(company.id, "success") : null,
    }))).run();
    // A successful recovered result supersedes an older error log.
    database.insert(scrapingLogs).values({
      companyId: rows[145].id, sessionId: "live", status: "error",
    }).run();
    const store = new DrizzleScrapeHistoryStore(database);
    const expected = { success: 146, partial: 1, failed: 1, cancelled: 1, running: 1, queued: 1 };
    expect(store.getDetail("live", { limit: 1, offset: 0 })).toMatchObject({
      queueItems: [{ companyName: "Company 150", progressStatus: "running" }], progressCounts: expected,
    });
    expect(store.getDetail("live", { limit: 1, offset: 1 })).toMatchObject({
      queueItems: [{ companyName: "Company 149", progressStatus: "queued" }], progressCounts: expected,
    });
    expect(store.getDetail("live", { limit: 50, offset: 50 })?.progressCounts).toEqual(expected);
    database.update(scrapeQueueItems).set({ status: "completed" }).where(eq(scrapeQueueItems.status, "running")).run();
    database.update(scrapeQueueItems).set({ status: "completed" }).where(eq(scrapeQueueItems.status, "queued")).run();
    database.update(scrapeSessions).set({ status: "partial" }).where(eq(scrapeSessions.id, "live")).run();
    expect(store.getDetail("live", { limit: 1, offset: 0 })).toMatchObject({
      hasActiveWork: false, queueItems: [{ companyName: "Company 000" }],
      progressCounts: { ...expected, success: 148, queued: 0, running: 0 },
    });
  });

  it("counts the latest legacy company outcome once and retains standalone logs", () => {
    const database = createTestDatabase();
    const company = database.insert(companies).values({ name: "Legacy", careersUrl: "https://example.com/legacy" }).returning().get();
    database.insert(scrapeSessions).values({ id: "legacy", triggerSource: "manual", status: "partial" }).run();
    database.insert(scrapingLogs).values([
      { sessionId: "legacy", companyId: company.id, status: "error", startedAt: new Date(1000) },
      { sessionId: "legacy", companyId: company.id, status: "success", startedAt: new Date(2000) },
      { sessionId: "legacy", companyId: null, status: "partial", startedAt: new Date(3000) },
    ]).run();
    expect(new DrizzleScrapeHistoryStore(database).getDetail("legacy", { limit: 1, offset: 0 })).toMatchObject({
      pagination: { total: 2 },
      progressCounts: { success: 1, partial: 1, failed: 0, cancelled: 0, running: 0, queued: 0 },
    });
  });

  it("owns detail, list, and status projections for the history API", () => {
    const database = createTestDatabase();
    const company = database
      .insert(companies)
      .values({
        name: "History Co",
        careersUrl: "https://example.com/history",
        logoUrl: "https://example.com/logo.png",
        platform: "greenhouse",
      })
      .returning({ id: companies.id })
      .get();
    database.insert(scrapeSessions).values({
      id: "history-session",
      triggerSource: "company_refresh",
      status: "completed",
      companiesTotal: 1,
      companiesCompleted: 1,
      completedAt: new Date("2026-07-13T12:00:00.000Z"),
    }).run();
    database.insert(scrapeQueueItems).values({
      id: "history-item",
      sessionId: "history-session",
      companyId: company.id,
      status: "completed",
      attemptCount: 1,
      completedAt: new Date("2026-07-13T12:00:00.000Z"),
    }).run();
    database.insert(scrapingLogs).values({
      companyId: company.id,
      sessionId: "history-session",
      triggerSource: "company_refresh",
      status: "success",
      jobsFound: 3,
      jobsAdded: 2,
    }).run();
    const store = new DrizzleScrapeHistoryStore(database);

    expect(store.getDetail("history-session")).toMatchObject({
      session: { id: "history-session", triggerSource: "company_refresh" },
      logs: [{ companyName: "History Co", status: "success", jobsFound: 3 }],
      queueItems: [
        {
          id: "history-item",
          companyName: "History Co",
          companyLogoUrl: "https://example.com/logo.png",
          platform: "greenhouse",
        },
      ],
    });
    expect(store.getSessionStatus("history-session")).toEqual({
      id: "history-session",
      status: "completed",
    });
    expect(store.getSessionStatus("missing")).toBeNull();
    expect(store.list({ limit: 20, offset: 0 })).toMatchObject({
      sessions: [{ id: "history-session" }],
      pagination: { total: 1, limit: 20, offset: 0, hasMore: false },
      stats: { totalSessions: 1, successRate: 100 },
    });
  });

  it("paginates queue state and scrape logs as one company progress record", () => {
    const database = createTestDatabase();
    const companyRows = database
      .insert(companies)
      .values([
        { name: "Airbnb", careersUrl: "https://example.com/airbnb" },
        { name: "Bloomreach", careersUrl: "https://example.com/bloomreach" },
        { name: "Adyen", careersUrl: "https://example.com/adyen" },
      ])
      .returning({ id: companies.id, name: companies.name })
      .all();
    const companyIdByName = new Map(companyRows.map((company) => [company.name, company.id]));
    database.insert(scrapeSessions).values({
      id: "company-progress-session",
      triggerSource: "manual",
      status: "completed",
      companiesTotal: 3,
      companiesCompleted: 3,
      completedAt: new Date("2026-08-30T09:00:00.000Z"),
    }).run();
    database.insert(scrapeQueueItems).values([
      {
        id: "queue-airbnb",
        sessionId: "company-progress-session",
        companyId: companyIdByName.get("Airbnb")!,
        status: "completed",
      },
      {
        id: "queue-bloomreach",
        sessionId: "company-progress-session",
        companyId: companyIdByName.get("Bloomreach")!,
        status: "completed",
      },
      {
        id: "queue-adyen",
        sessionId: "company-progress-session",
        companyId: companyIdByName.get("Adyen")!,
        status: "completed",
      },
    ]).run();
    database.insert(scrapingLogs).values([
      {
        companyId: companyIdByName.get("Airbnb")!,
        sessionId: "company-progress-session",
        status: "success",
        jobsFound: 171,
        startedAt: new Date("2026-08-30T08:00:00.000Z"),
      },
      {
        companyId: companyIdByName.get("Bloomreach")!,
        sessionId: "company-progress-session",
        status: "success",
        jobsFound: 65,
        startedAt: new Date("2026-08-30T08:01:00.000Z"),
      },
      {
        companyId: companyIdByName.get("Adyen")!,
        sessionId: "company-progress-session",
        status: "success",
        jobsFound: 224,
        startedAt: new Date("2026-08-30T08:02:00.000Z"),
      },
    ]).run();
    const store = new DrizzleScrapeHistoryStore(database);

    expect(store.getDetail("company-progress-session", { limit: 1, offset: 0 }))
      .toMatchObject({
        queueItems: [{ companyName: "Adyen" }],
        logs: [{ companyName: "Adyen", jobsFound: 224 }],
        pagination: { total: 3, limit: 1, offset: 0, hasMore: true },
      });
    expect(store.getDetail("company-progress-session", { limit: 1, offset: 1 }))
      .toMatchObject({
        queueItems: [{ companyName: "Airbnb" }],
        logs: [{ companyName: "Airbnb", jobsFound: 171 }],
        pagination: { total: 3, limit: 1, offset: 1, hasMore: true },
      });
    expect(store.getDetail("company-progress-session", { limit: 1, offset: 2 }))
      .toMatchObject({
        queueItems: [{ companyName: "Bloomreach" }],
        logs: [{ companyName: "Bloomreach", jobsFound: 65 }],
        pagination: { total: 3, limit: 1, offset: 2, hasMore: false },
      });
  });

  it("aggregates portfolio-wide stats for the history list", () => {
    const database = createTestDatabase();
    const firstStart = new Date("2026-07-13T10:00:00.000Z");
    const lastStart = new Date("2026-07-13T11:00:00.000Z");
    database.insert(scrapeSessions).values([
      {
        id: "stats-completed",
        triggerSource: "manual",
        status: "completed",
        companiesTotal: 2,
        companiesCompleted: 2,
        totalJobsFound: 10,
        totalJobsAdded: 4,
        startedAt: firstStart,
        completedAt: new Date(firstStart.getTime() + 2_000),
      },
      {
        id: "stats-failed",
        triggerSource: "scheduler",
        status: "failed",
        companiesTotal: 1,
        companiesCompleted: 0,
        totalJobsFound: 0,
        totalJobsAdded: 0,
        startedAt: lastStart,
        completedAt: new Date(lastStart.getTime() + 4_000),
      },
    ]).run();

    expect(new DrizzleScrapeHistoryStore(database).list({ limit: 20, offset: 0 }).stats)
      .toEqual({
        totalSessions: 2,
        completedSessions: 1,
        failedSessions: 1,
        successRate: 50,
        avgDuration: 3_000,
        companiesScraped: 2,
        totalJobsFound: 10,
        totalJobsAdded: 4,
        lastRunAt: lastStart,
      });
  });

  it("resolves the match session each company log handed its jobs to", () => {
    const database = createTestDatabase();
    const company = database
      .insert(companies)
      .values({ name: "Matched Co", careersUrl: "https://example.com/matched" })
      .returning({ id: companies.id })
      .get();
    database.insert(scrapeSessions).values({
      id: "match-link-session",
      triggerSource: "manual",
      status: "completed",
      companiesTotal: 2,
      companiesCompleted: 2,
      completedAt: new Date(),
    }).run();
    const durableLog = database.insert(scrapingLogs).values({
      companyId: company.id,
      sessionId: "match-link-session",
      triggerSource: "manual",
      status: "success",
      jobsAdded: 2,
    }).returning({ id: scrapingLogs.id }).get();
    database.insert(matchSessions).values({
      id: "durable-match-session",
      triggerSource: "company_refresh",
      status: "completed",
    }).run();
    database.insert(aiWorkItems).values({
      id: "durable-match-session",
      workType: "match_jobs",
      matchSessionId: "durable-match-session",
      scrapingLogId: durableLog.id,
      companyId: company.id,
      payloadJson: "{}",
      status: "completed",
    }).run();

    expect(new DrizzleScrapeHistoryStore(database).getDetail("match-link-session")?.logs)
      .toMatchObject([
        { id: durableLog.id, matchSessionId: "durable-match-session" },
      ]);
  });

  it("labels superseded retry logs and the final company attempt", () => {
    const database = createTestDatabase();
    const company = database
      .insert(companies)
      .values({ name: "Retry Co", careersUrl: "https://example.com/retry" })
      .returning({ id: companies.id })
      .get();
    database.insert(scrapeSessions).values({
      id: "retry-session",
      triggerSource: "manual",
      status: "partial",
      companiesTotal: 1,
      companiesCompleted: 1,
      completedAt: new Date(),
    }).run();
    database.insert(scrapeQueueItems).values({
      id: "retry-item",
      sessionId: "retry-session",
      companyId: company.id,
      status: "completed",
      attemptCount: 2,
      completedAt: new Date(),
    }).run();
    database.insert(scrapingLogs).values([
      {
        companyId: company.id,
        sessionId: "retry-session",
        status: "error",
        errorMessage: "browser session failed",
      },
      {
        companyId: company.id,
        sessionId: "retry-session",
        status: "partial",
        errorMessage: "one detail request failed",
      },
    ]).run();

    expect(new DrizzleScrapeHistoryStore(database).getDetail("retry-session")?.logs)
      .toMatchObject([
        {
          attemptNumber: 1,
          attemptsTotal: 2,
          isFinalAttempt: false,
        },
        {
          attemptNumber: 2,
          attemptsTotal: 2,
          isFinalAttempt: true,
        },
      ]);

    expect(new DrizzleScrapeHistoryStore(database).getDetail(
      "retry-session",
      { limit: 1, offset: 1 }
    )).toMatchObject({
      logs: [],
      pagination: { total: 1, limit: 1, offset: 1, hasMore: false },
    });
  });

  it("does not invent a second log attempt after committed-result recovery", () => {
    const database = createTestDatabase();
    const company = database
      .insert(companies)
      .values({ name: "Recovered Co", careersUrl: "https://example.com/recovered" })
      .returning({ id: companies.id })
      .get();
    database.insert(scrapeSessions).values({
      id: "recovered-result-session",
      triggerSource: "scheduler_recovery",
      status: "completed",
      companiesTotal: 1,
      companiesCompleted: 1,
      completedAt: new Date(),
    }).run();
    database.insert(scrapeQueueItems).values({
      id: "recovered-result-item",
      sessionId: "recovered-result-session",
      companyId: company.id,
      status: "completed",
      attemptCount: 2,
      completedAt: new Date(),
    }).run();
    database.insert(scrapingLogs).values({
      companyId: company.id,
      sessionId: "recovered-result-session",
      status: "success",
      jobsFound: 1,
    }).run();

    expect(
      new DrizzleScrapeHistoryStore(database).getDetail(
        "recovered-result-session"
      )?.logs
    ).toMatchObject([
      {
        attemptNumber: 1,
        attemptsTotal: 1,
        isFinalAttempt: true,
      },
    ]);
  });
});

describe("pruneScrapeHistory", () => {
  it("deletes only history older than the bounded local retention window", () => {
    const database = createTestDatabase();
    const now = new Date("2026-07-13T00:00:00.000Z");
    const company = database
      .insert(companies)
      .values({ name: "One", careersUrl: "https://example.com/one" })
      .returning({ id: companies.id })
      .get();
    database.insert(scrapeSessions).values([
      {
        id: "old-session",
        triggerSource: "manual",
        status: "completed",
        companiesTotal: 0,
        completedAt: new Date("2026-04-01T00:00:00.000Z"),
      },
      {
        id: "legacy-terminal-session",
        triggerSource: "manual",
        status: "failed",
        companiesTotal: 0,
        startedAt: new Date("2020-01-01T00:00:00.000Z"),
        completedAt: null,
      },
      {
        id: "recent-session",
        triggerSource: "manual",
        status: "completed",
        companiesTotal: 0,
        completedAt: new Date("2026-07-01T00:00:00.000Z"),
      },
      {
        id: "active-session",
        triggerSource: "manual",
        status: "in_progress",
        companiesTotal: 0,
        completedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
      {
        id: "stopping-session",
        triggerSource: "manual",
        status: "failed",
        companiesTotal: 1,
        completedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
      {
        id: "matching-session",
        triggerSource: "manual",
        status: "completed",
        companiesTotal: 1,
        completedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ]).run();
    database.insert(scrapeQueueItems).values({
      id: "stopping-item",
      sessionId: "stopping-session",
      companyId: company.id,
      status: "running",
      cancelRequested: true,
      workerId: "worker-1",
      leaseExpiresAt: new Date("2026-07-14T00:00:00.000Z"),
    }).run();
    const log = database
      .insert(scrapingLogs)
      .values({
        companyId: company.id,
        sessionId: "matching-session",
        status: "success",
      })
      .returning({ id: scrapingLogs.id })
      .get();
    database.insert(matchSessions).values({
      id: "pending-match",
      triggerSource: "auto_match",
      companyId: company.id,
      status: "queued",
      jobsTotal: 0,
    }).run();
    database.insert(aiWorkItems).values({
      id: "pending-match",
      workType: "match_jobs",
      matchSessionId: "pending-match",
      scrapingLogId: log.id,
      companyId: company.id,
      payloadJson: "{}",
      status: "queued",
    }).run();

    const result = pruneScrapeHistory(90, database, now);

    expect(result).toEqual({
      deleted: 2,
      cutoff: new Date("2026-04-14T00:00:00.000Z"),
    });
    expect(database.select().from(scrapeSessions).all()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "recent-session" }),
        expect.objectContaining({ id: "active-session" }),
        expect.objectContaining({ id: "stopping-session" }),
        expect.objectContaining({ id: "matching-session" }),
      ])
    );
  });

  it("prunes large local histories in bounded SQLite parameter batches", () => {
    const database = createTestDatabase();
    database.insert(scrapeSessions).values(
      Array.from({ length: 250 }, (_, index) => ({
        id: `old-session-${index}`,
        triggerSource: "scheduler",
        status: "completed",
        companiesTotal: 0,
        completedAt: new Date("2020-01-01T00:00:00.000Z"),
      }))
    ).run();

    const result = pruneScrapeHistory(
      90,
      database,
      new Date("2026-07-13T00:00:00.000Z")
    );

    expect(result.deleted).toBe(250);
    expect(database.select().from(scrapeSessions).all()).toHaveLength(0);
  });

  it("refuses explicit deleteScrapeHistory when linked AI work is active, and deletes once terminal", () => {
    const database = createTestDatabase();
    const company = database
      .insert(companies)
      .values({ name: "Guarded Co", careersUrl: "https://example.com/guarded" })
      .returning()
      .get();
    database.insert(scrapeSessions).values([
      { id: "active-ai-session", triggerSource: "manual", status: "completed", companiesTotal: 1, completedAt: new Date() },
      { id: "stale-terminal-session", triggerSource: "manual", status: "completed", companiesTotal: 1, completedAt: new Date() },
    ]).run();
    const aiLog = database.insert(scrapingLogs).values({ companyId: company.id, sessionId: "active-ai-session", status: "success" }).returning({ id: scrapingLogs.id }).get();
    const staleLog = database.insert(scrapingLogs).values({ companyId: company.id, sessionId: "stale-terminal-session", status: "success" }).returning({ id: scrapingLogs.id }).get();

    database.insert(matchSessions).values([
      { id: "active-ai-match", triggerSource: "auto_match", companyId: company.id, status: "in_progress", jobsTotal: 1 },
      { id: "stale-ai-match", triggerSource: "auto_match", companyId: company.id, status: "completed", jobsTotal: 1 },
    ]).run();
    database.insert(aiWorkItems).values([
      { id: "active-ai-work", workType: "match_jobs", matchSessionId: "active-ai-match", scrapingLogId: aiLog.id, companyId: company.id, payloadJson: "{}", status: "running" },
      { id: "stale-ai-work", workType: "match_jobs", matchSessionId: "stale-ai-match", scrapingLogId: staleLog.id, companyId: company.id, payloadJson: "{}", status: "completed" },
    ]).run();

    // Explicit delete must refuse active AI work.
    expect(deleteScrapeHistory("active-ai-session", database)).toEqual({ active: true, deleted: 0 });

    // Bulk clear skips active AI sessions while deleting terminal/stale sessions and cascading their matchSessions.
    expect(deleteScrapeHistory(undefined, database)).toEqual({ active: false, deleted: 1 });
    expect(database.select({ id: scrapeSessions.id }).from(scrapeSessions).all().map((r) => r.id)).toEqual([
      "active-ai-session",
    ]);
    expect(database.select({ id: matchSessions.id }).from(matchSessions).all().map((r) => r.id)).toEqual([
      "active-ai-match",
    ]);

    // Once AI work becomes terminal, explicit delete succeeds and cascades its matchSession.
    database.update(aiWorkItems).set({ status: "completed" }).where(eq(aiWorkItems.id, "active-ai-work")).run();
    expect(deleteScrapeHistory("active-ai-session", database)).toEqual({ active: false, deleted: 1 });
    expect(database.select({ id: matchSessions.id }).from(matchSessions).all()).toEqual([]);
  });

  it("prunes old sessions referenced by legacy terminal scrape match outbox rows", () => {
    const database = createTestDatabase();
    const company = database
      .insert(companies)
      .values({ name: "Legacy Prune Co", careersUrl: "https://example.com/legacy-prune" })
      .returning()
      .get();
    database.insert(scrapeSessions).values({
      id: "legacy-prune-session",
      triggerSource: "manual",
      status: "completed",
      companiesTotal: 1,
      completedAt: new Date("2026-01-01T00:00:00.000Z"),
    }).run();
    const log = database.insert(scrapingLogs).values({
      companyId: company.id,
      sessionId: "legacy-prune-session",
      status: "success",
    }).returning({ id: scrapingLogs.id }).get();
    database.insert(matchSessions).values({
      id: "legacy-prune-match",
      triggerSource: "auto_match",
      companyId: company.id,
      status: "completed",
      jobsTotal: 1,
    }).run();
    database.insert(scrapeMatchOutbox).values({
      id: "legacy-prune-match",
      scrapingLogId: log.id,
      companyId: company.id,
      jobIdsJson: "[]",
      status: "completed",
    }).run();

    expect(pruneScrapeHistory(90, database, new Date("2026-07-13T00:00:00.000Z")).deleted).toBe(1);
    expect(database.select().from(scrapeSessions).all()).toHaveLength(0);
    expect(database.select().from(matchSessions).all()).toHaveLength(0);
    expect(database.select().from(scrapeMatchOutbox).all()).toHaveLength(0);
  });
});
