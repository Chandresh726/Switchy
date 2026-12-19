import { APICallError } from "ai";
import { AIRateLimitError } from "@/lib/ai/shared/errors";
import { count, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import {
  importLegacyMatchWork,
  parseMatchWorkPayload,
} from "@/lib/ai/work-items";
import {
  getMatchPipelineProgress,
  markJobAnalysisStarted,
} from "@/lib/ai/matcher/tracking";
import {
  fetchJobsData,
  logMatchFailure,
} from "@/lib/ai/matcher/tracking/session";
import { fetchCompanyJobIds } from "@/lib/ai/work-items/job-selection";
import {
  DrizzleAIWorkStore,
  enqueueCoalescedProfileMatchWork,
  enqueueMatchWork,
  insertCompletedEmptyMatchSession,
} from "@/lib/ai/work-items/repository";
import {
  aiRuns,
  aiWorkItems,
  companies,
  jobs,
  matchLogs,
  matchSessionJobs,
  matchSessions,
  scrapeMatchOutbox,
  scrapingLogs,
} from "@/lib/db/schema";
import { DEFAULT_SQLITE_PARAMETER_CHUNK_SIZE } from "@/lib/db/sqlite-utils";
import { createSqliteTestHarness } from "@test/helpers/sqlite-test-database";

const harness = createSqliteTestHarness("switchy-ai-work-items-");

function insertCompany(database: ReturnType<typeof harness.createDatabase>["database"]) {
  return database.insert(companies).values({
    name: "Synthetic Company",
    careersUrl: "https://example.test/careers",
  }).returning().get();
}

describe("generic local AI work repository", () => {
  it("defers throttled work without spending its retry budget or leaving active stages", async () => {
    const { database } = harness.createDatabase();
    const company = insertCompany(database);
    const job = database.insert(jobs).values({ companyId: company.id, title: "Role", url: "https://example.test/defer" }).returning().get();
    const queued = enqueueMatchWork(database, { jobIds: [job.id], triggerSource: "manual" });
    const store = new DrizzleAIWorkStore(database);
    const now = new Date(Math.floor(Date.now() / 1000) * 1000 + 1000);
    const item = await store.claimNext("worker", now, 120_000);
    await markJobAnalysisStarted(queued.sessionId, [job.id], database);
    const next = new Date(now.getTime() + 600_000);
    expect(await store.defer(item!.id, "worker", new AIRateLimitError("private provider text"), next, now, 0)).toBe(true);
    expect(database.select().from(aiWorkItems).get()).toMatchObject({ status: "queued", attemptCount: 0,
      availableAt: next, lastErrorCode: "rate_limit", lastError: "The AI provider rate limit was reached." });
    expect(database.select().from(matchSessionJobs).get()).toMatchObject({ analysisStatus: "queued", matchStatus: "blocked" });
    expect(await store.claimNext("new-worker", new Date(next.getTime() - 1000), 120_000)).toBeNull();
    expect(database.select().from(matchLogs).all()).toHaveLength(0);
  });

  it("settles stale pipeline rows inside historical failed sessions", async () => {
    const { database } = harness.createDatabase();
    const company = insertCompany(database);
    const job = database.insert(jobs).values({ companyId: company.id, title: "Role", url: "https://example.test/stale" }).returning().get();
    const queued = enqueueMatchWork(database, { jobIds: [job.id], triggerSource: "manual" });
    database.update(matchSessions).set({ status: "failed", completedAt: new Date() }).where(eq(matchSessions.id, queued.sessionId)).run();
    await new DrizzleAIWorkStore(database).recoverExpired(new Date());
    expect(database.select().from(matchSessionJobs).get()).toMatchObject({ analysisStatus: "failed", matchStatus: "failed", errorCode: "work_interrupted" });
  });

  it("settles orphaned match sessions and reclaims work with no lease", async () => {
    const { database } = harness.createDatabase();
    const company = insertCompany(database);
    const job = database.insert(jobs).values({ companyId: company.id, title: "Role", url: "https://example.test/recovery" }).returning().get();
    for (const id of ["orphaned", "missing-lease"]) {
      enqueueMatchWork(database, { id, jobIds: [job.id], triggerSource: "manual" });
    }
    database.delete(aiWorkItems).where(eq(aiWorkItems.id, "orphaned")).run();
    database.update(aiWorkItems).set({ status: "running", attemptCount: 1, leaseExpiresAt: null })
      .where(eq(aiWorkItems.id, "missing-lease")).run();
    await new DrizzleAIWorkStore(database).recoverExpired(new Date());
    expect(database.select().from(matchSessions).where(eq(matchSessions.id, "orphaned")).get())
      .toMatchObject({ status: "failed", jobsFailed: 1 });
    expect(database.select().from(matchSessionJobs).where(eq(matchSessionJobs.sessionId, "orphaned")).get())
      .toMatchObject({ analysisStatus: "failed", matchStatus: "failed" });
    expect(database.select().from(aiWorkItems).get())
      .toMatchObject({ status: "queued", attemptCount: 1, lastErrorCode: "lease_expired" });
  });

  it("creates a match session and validated work item atomically", () => {
    const { database } = harness.createDatabase();
    const company = insertCompany(database);

    const queued = enqueueMatchWork(database, {
      jobIds: [3, 3, 7],
      triggerSource: "company_refresh",
      companyId: company.id,
    });

    expect(queued).toEqual({
      sessionId: expect.any(String),
      status: "queued",
      total: 2,
    });
    const session = database.select().from(matchSessions).get();
    const work = database.select().from(aiWorkItems).get();
    expect(session).toMatchObject({ id: queued.sessionId, jobsTotal: 2, status: "queued" });
    expect(work).toMatchObject({
      id: queued.sessionId,
      matchSessionId: queued.sessionId,
      workType: "match_jobs",
      companyId: company.id,
      status: "queued",
    });
    expect(parseMatchWorkPayload(work!.payloadJson)).toMatchObject({ jobIds: [3, 7] });
  });

  it("persists pollable per-job pipeline progress", async () => {
    const { database } = harness.createDatabase();
    const company = insertCompany(database);
    const jobRows = database.insert(jobs).values([
      { companyId: company.id, title: "First role", url: "https://example.test/first" },
      { companyId: company.id, title: "Second role", url: "https://example.test/second" },
    ]).returning({ id: jobs.id }).all();
    const queued = enqueueMatchWork(database, {
      jobIds: jobRows.map((row) => row.id),
      triggerSource: "manual",
    });

    expect(database.select().from(matchSessionJobs).all()).toHaveLength(2);
    await markJobAnalysisStarted(queued.sessionId, [jobRows[0]!.id], database);
    await logMatchFailure(
      queued.sessionId,
      jobRows[1]!.id,
      25,
      new Error("provider response was invalid"),
      1,
      "analysis-model",
      database,
      "analysis"
    );

    const progress = await getMatchPipelineProgress(queued.sessionId, database);
    expect(progress.analysis).toMatchObject({
      total: 2,
      completed: 1,
      active: 1,
      failed: 1,
    });
    expect(progress.matching).toMatchObject({ total: 2, completed: 1, failed: 1 });
    expect(progress.jobs.map((row) => row.jobTitle)).toEqual([
      "Second role",
      "First role",
    ]);
    const secondPage = await getMatchPipelineProgress(
      queued.sessionId,
      database,
      { limit: 1, offset: 1 }
    );
    expect(secondPage.jobs).toHaveLength(1);
    expect(secondPage.jobPagination).toEqual({
      total: 2,
      limit: 1,
      offset: 1,
      hasMore: false,
    });
    expect(secondPage.analysis).toEqual(progress.analysis);
    expect(secondPage.matching).toEqual(progress.matching);
  });

  it("durably coalesces queued profile-update work", () => {
    const { database } = harness.createDatabase();

    const first = enqueueCoalescedProfileMatchWork(
      database,
      [1, 2],
      new Date(1)
    );
    const second = enqueueCoalescedProfileMatchWork(
      database,
      [2, 3],
      new Date(2)
    );

    expect(second.sessionId).toBe(first.sessionId);
    expect(second.total).toBe(3);
    expect(database.select().from(matchSessions).all()).toEqual([
      expect.objectContaining({
        id: first.sessionId,
        triggerSource: "profile_update",
        status: "queued",
        jobsTotal: 3,
      }),
    ]);
    const work = database.select().from(aiWorkItems).get();
    expect(parseMatchWorkPayload(work!.payloadJson).jobIds).toEqual([1, 2, 3]);
  });

  it("persists a pollable terminal session when there is no work", () => {
    const { database } = harness.createDatabase();
    const completed = insertCompletedEmptyMatchSession(database, {
      triggerSource: "match_unmatched",
      id: "empty-session",
      now: new Date("2026-07-15T00:00:00.000Z"),
    });

    expect(completed).toEqual({
      sessionId: "empty-session",
      status: "completed",
      total: 0,
    });
    expect(database.select().from(matchSessions).get()).toMatchObject({
      id: "empty-session",
      status: "completed",
      jobsTotal: 0,
      jobsCompleted: 0,
      completedAt: new Date("2026-07-15T00:00:00.000Z"),
    });
    expect(database.select().from(aiWorkItems).all()).toEqual([]);
  });

  it("rolls back the session when the work item cannot satisfy its company FK", () => {
    const { database } = harness.createDatabase();

    expect(() => enqueueMatchWork(database, {
      jobIds: [1],
      triggerSource: "company_refresh",
      companyId: 999,
    })).toThrow();
    expect(database.select().from(matchSessions).all()).toEqual([]);
    expect(database.select().from(aiWorkItems).all()).toEqual([]);
  });

  it("imports nonterminal legacy work once and preserves completed legacy history", () => {
    const { database } = harness.createDatabase();
    const company = insertCompany(database);
    const logs = database.insert(scrapingLogs).values([
      { companyId: company.id, status: "success" },
      { companyId: company.id, status: "success" },
      { companyId: company.id, status: "success" },
    ]).returning().all();
    for (const [index, status] of ["queued", "in_progress", "completed"].entries()) {
      database.insert(matchSessions).values({
        id: `legacy-${index}`,
        triggerSource: "auto_match",
        companyId: company.id,
        status,
        jobsTotal: 1,
      }).run();
    }
    database.insert(scrapeMatchOutbox).values([
      {
        id: "legacy-0",
        scrapingLogId: logs[0]!.id,
        companyId: company.id,
        jobIdsJson: "[11]",
        status: "pending",
      },
      {
        id: "legacy-1",
        scrapingLogId: logs[1]!.id,
        companyId: company.id,
        jobIdsJson: "[22]",
        status: "running",
        attemptCount: 1,
        workerId: "dead-worker",
        leaseExpiresAt: new Date(0),
      },
      {
        id: "legacy-2",
        scrapingLogId: logs[2]!.id,
        companyId: company.id,
        jobIdsJson: "[33]",
        status: "completed",
        completedAt: new Date(),
      },
    ]).run();

    expect(importLegacyMatchWork(database)).toBe(2);
    expect(importLegacyMatchWork(database)).toBe(0);
    expect(database.select().from(aiWorkItems).all()).toHaveLength(2);
    expect(database.select().from(aiWorkItems)
      .where(eq(aiWorkItems.id, "legacy-1")).get()).toMatchObject({
        status: "queued",
        attemptCount: 1,
        workerId: null,
        leaseExpiresAt: null,
      });
    expect(database.select().from(scrapeMatchOutbox).all().map((row) => row.status))
      .toEqual(["migrated", "migrated", "completed"]);
    expect(database.select().from(aiWorkItems)
      .where(eq(aiWorkItems.id, "legacy-2")).get()).toBeUndefined();
  });

  it("terminalizes exhausted legacy work without granting another provider attempt", () => {
    const { database } = harness.createDatabase();
    const company = insertCompany(database);
    const log = database.insert(scrapingLogs).values({
      companyId: company.id,
      status: "success",
      matcherStatus: "in_progress",
    }).returning().get();
    const jobRows = database.insert(jobs).values([
      { companyId: company.id, title: "Recovered", url: "https://example.test/recovered" },
      { companyId: company.id, title: "Pending", url: "https://example.test/pending" },
    ]).returning({ id: jobs.id }).all();
    database.insert(matchSessions).values({
      id: "legacy-exhausted",
      triggerSource: "auto_match",
      companyId: company.id,
      status: "in_progress",
      jobsTotal: 2,
    }).run();
    database.insert(matchLogs).values({
      sessionId: "legacy-exhausted",
      jobId: jobRows[0]!.id,
      status: "success",
    }).run();
    database.insert(scrapeMatchOutbox).values({
      id: "legacy-exhausted",
      scrapingLogId: log.id,
      companyId: company.id,
      jobIdsJson: JSON.stringify(jobRows.map((jobRow) => jobRow.id)),
      status: "running",
      attemptCount: 3,
      maxAttempts: 3,
      workerId: "dead-worker",
      leaseExpiresAt: new Date(0),
    }).run();

    expect(importLegacyMatchWork(database)).toBe(0);

    expect(database.select().from(aiWorkItems).all()).toEqual([]);
    expect(database.select().from(scrapeMatchOutbox).get()).toMatchObject({
      status: "failed",
      attemptCount: 3,
      lastError: "Legacy matcher work exhausted its retry attempts before migration.",
    });
    expect(database.select().from(matchSessions).get()).toMatchObject({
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

  it("fails one malformed legacy row without blocking valid legacy or current work", async () => {
    const { database } = harness.createDatabase();
    const company = insertCompany(database);
    const logs = database.insert(scrapingLogs).values([
      { companyId: company.id, status: "success", matcherStatus: "pending" },
      { companyId: company.id, status: "success", matcherStatus: "pending" },
    ]).returning().all();
    database.insert(matchSessions).values([
      {
        id: "legacy-malformed",
        triggerSource: "auto_match",
        companyId: company.id,
        status: "queued",
        jobsTotal: 2,
      },
      {
        id: "legacy-valid",
        triggerSource: "auto_match",
        companyId: company.id,
        status: "queued",
        jobsTotal: 1,
      },
    ]).run();
    database.insert(scrapeMatchOutbox).values([
      {
        id: "legacy-malformed",
        scrapingLogId: logs[0]!.id,
        companyId: company.id,
        jobIdsJson: "{not-json",
        status: "pending",
      },
      {
        id: "legacy-valid",
        scrapingLogId: logs[1]!.id,
        companyId: company.id,
        jobIdsJson: "[22]",
        status: "pending",
      },
    ]).run();
    const current = enqueueMatchWork(database, {
      id: "current-work",
      jobIds: [33],
      triggerSource: "manual",
      now: new Date(Date.now() + 1),
    });

    expect(importLegacyMatchWork(database)).toBe(1);
    expect(database.select().from(scrapeMatchOutbox)
      .where(eq(scrapeMatchOutbox.id, "legacy-malformed")).get()).toMatchObject({
        status: "failed",
        workerId: null,
        leaseExpiresAt: null,
        lastError: "Legacy matcher work payload was invalid and could not be migrated.",
      });
    expect(database.select().from(matchSessions)
      .where(eq(matchSessions.id, "legacy-malformed")).get()).toMatchObject({
        status: "failed",
        jobsCompleted: 2,
        jobsSucceeded: 0,
        jobsFailed: 2,
      });
    expect(database.select().from(scrapingLogs)
      .where(eq(scrapingLogs.id, logs[0]!.id)).get()).toMatchObject({
        matcherStatus: "failed",
        matcherJobsCompleted: 2,
        matcherErrorCount: 2,
      });
    expect(database.select().from(aiWorkItems)
      .where(eq(aiWorkItems.id, "legacy-valid")).get()).toMatchObject({ status: "queued" });
    expect(database.select().from(aiWorkItems)
      .where(eq(aiWorkItems.id, current.sessionId)).get()).toMatchObject({ status: "queued" });

    const store = new DrizzleAIWorkStore(database);
    const firstClaimed = await store.claimNext(
      "worker-1",
      new Date(Date.now() + 5),
      60_000
    );
    const secondClaimed = await store.claimNext(
      "worker-2",
      new Date(Date.now() + 5),
      60_000
    );
    expect(new Set([firstClaimed?.id, secondClaimed?.id])).toEqual(
      new Set(["legacy-valid", "current-work"])
    );
  });

  it("skips cancellation-requested queued work when claiming", async () => {
    const { database } = harness.createDatabase();
    const store = new DrizzleAIWorkStore(database);
    enqueueMatchWork(database, {
      id: "cancelled-head",
      jobIds: [1],
      triggerSource: "manual",
      now: new Date(0),
    });
    enqueueMatchWork(database, {
      id: "claimable-next",
      jobIds: [2],
      triggerSource: "manual",
      now: new Date(1),
    });
    database.update(aiWorkItems).set({ cancelRequested: true })
      .where(eq(aiWorkItems.id, "cancelled-head")).run();

    const claimed = await store.claimNext("worker-1", new Date(10), 60_000);

    expect(claimed?.id).toBe("claimable-next");
  });

  it("releases graceful shutdown work without consuming an attempt", async () => {
    const { database } = harness.createDatabase();
    const store = new DrizzleAIWorkStore(database);
    enqueueMatchWork(database, {
      id: "release-session",
      jobIds: [1],
      triggerSource: "manual",
      now: new Date(0),
    });
    const claimed = await store.claimNext("worker-1", new Date(1), 60_000);
    expect(claimed?.attemptCount).toBe(1);

    expect(await store.release(
      claimed!.id,
      "worker-1",
      claimed!.attemptCount,
      new Date(2)
    )).toBe(true);

    expect(database.select().from(aiWorkItems)
      .where(eq(aiWorkItems.id, "release-session")).get()).toMatchObject({
        status: "queued",
        attemptCount: 0,
        workerId: null,
      });
  });

  it("transactionally restores session and scrape projections when retrying", async () => {
    const { database } = harness.createDatabase();
    const company = insertCompany(database);
    const scrapingLog = database.insert(scrapingLogs).values({
      companyId: company.id,
      status: "success",
      matcherStatus: "in_progress",
      matcherJobsTotal: 3,
      matcherJobsCompleted: 99,
      matcherErrorCount: 99,
    }).returning().get();
    const jobRows = database.insert(jobs).values([1, 2, 3].map((index) => ({
      companyId: company.id,
      title: `Retry role ${index}`,
      url: `https://example.test/retry/${index}`,
    }))).returning({ id: jobs.id }).all();
    enqueueMatchWork(database, {
      id: "retry-session",
      jobIds: jobRows.map((job) => job.id),
      triggerSource: "auto_match",
      companyId: company.id,
      scrapingLogId: scrapingLog.id,
      now: new Date(0),
    });
    database.insert(matchLogs).values([
      { sessionId: "retry-session", jobId: jobRows[0]!.id, status: "success" },
      { sessionId: "retry-session", jobId: jobRows[1]!.id, status: "failed" },
    ]).run();
    database.update(matchSessions).set({
      status: "in_progress",
      jobsCompleted: 99,
      jobsSucceeded: 99,
      jobsFailed: 0,
      errorCount: 0,
    }).where(eq(matchSessions.id, "retry-session")).run();
    const store = new DrizzleAIWorkStore(database);
    const claimed = await store.claimNext("worker-1", new Date(1), 60_000);

    expect(await store.retry(
      claimed!.id,
      "worker-1",
      "temporary provider failure with private detail",
      new Date(5_000),
      new Date(2)
    )).toBe(true);

    expect(database.select().from(matchSessions)
      .where(eq(matchSessions.id, "retry-session")).get()).toMatchObject({
        status: "queued",
        jobsCompleted: 2,
        jobsSucceeded: 1,
        jobsFailed: 1,
        errorCount: 1,
      });
    expect(database.select().from(scrapingLogs)
      .where(eq(scrapingLogs.id, scrapingLog.id)).get()).toMatchObject({
        matcherStatus: "pending",
        matcherJobsCompleted: 2,
        matcherErrorCount: 1,
      });
    expect(database.select().from(aiWorkItems)
      .where(eq(aiWorkItems.id, "retry-session")).get()).toMatchObject({
        status: "queued",
        lastErrorCode: "unknown",
        lastError: "The AI request failed.",
      });
  });

  it("fetches jobs and company selections beyond one SQLite parameter chunk", async () => {
    const { database } = harness.createDatabase();
    const count = DEFAULT_SQLITE_PARAMETER_CHUNK_SIZE + 5;
    const companyIds: number[] = [];
    const jobIds: number[] = [];
    database.transaction((tx) => {
      for (let index = 0; index < count; index += 1) {
        const company = tx.insert(companies).values({
          name: `Chunk company ${index}`,
          careersUrl: `https://example.test/${index}`,
        }).returning({ id: companies.id }).get();
        const job = tx.insert(jobs).values({
          companyId: company.id,
          title: `Chunk role ${index}`,
          url: `https://example.test/${index}/role`,
        }).returning({ id: jobs.id }).get();
        companyIds.push(company.id);
        jobIds.push(job.id);
      }
    });

    const selectedJobIds = await fetchCompanyJobIds(companyIds, database);
    const fetchedJobs = await fetchJobsData(jobIds, database);

    expect(selectedJobIds).toHaveLength(count);
    expect(new Set(selectedJobIds)).toEqual(new Set(jobIds));
    expect(fetchedJobs.size).toBe(count);
    expect(fetchedJobs.get(jobIds.at(-1)!)).toMatchObject({
      title: `Chunk role ${count - 1}`,
    });
  });

  it("stores only sanitized provider errors on match failure", async () => {
    const { database } = harness.createDatabase();
    const company = database.insert(companies).values({
      name: "Sanitization Test",
      careersUrl: "https://example.test/careers",
    }).returning().get();
    const job = database.insert(jobs).values({
      companyId: company.id,
      title: "Private Candidate Role",
      url: "https://example.test/jobs/private",
    }).returning().get();
    database.insert(matchSessions).values({
      id: "session-1",
      triggerSource: "manual",
      status: "in_progress",
      jobsTotal: 1,
    }).run();
    database.insert(matchSessionJobs).values({
      sessionId: "session-1",
      jobId: job.id,
    }).run();
    database.insert(aiRuns).values({
      id: "failed-run",
      capability: "match_evaluation",
      subjectType: "job",
      subjectId: String(job.id),
      providerRecordId: "provider-1",
      provider: "openai",
      modelId: "synthetic-model",
      promptVersion: "p1",
      schemaVersion: "s1",
      policyVersion: "e1",
      inputFingerprint: "a".repeat(64),
      status: "failed",
      errorCode: "generation_failed",
      errorMessage: "The AI provider could not complete the request.",
      startedAt: new Date(),
      completedAt: new Date(),
      createdAt: new Date(),
    }).run();
    const providerError = new APICallError({
      message: "Provider rejected SENTINEL_CANDIDATE_DATA",
      url: "https://provider.invalid/generate",
      requestBodyValues: { prompt: "SENTINEL_CANDIDATE_DATA" },
      statusCode: 503,
      responseHeaders: {},
      responseBody: "SENTINEL_JOB_DESCRIPTION",
      isRetryable: true,
    });

    await logMatchFailure(
      "session-1",
      job.id,
      25,
      providerError,
      1,
      "synthetic-model",
      database,
      "matching",
      "failed-run"
    );

    const persisted = database.select().from(matchLogs).get();
    expect(persisted).toMatchObject({
      errorType: "generation_failed",
      errorMessage: "The AI provider could not complete the request.",
    });
    expect(JSON.stringify(persisted)).not.toContain("SENTINEL_CANDIDATE_DATA");
    expect(JSON.stringify(persisted)).not.toContain("SENTINEL_JOB_DESCRIPTION");
    expect(database.select().from(matchSessionJobs).get()?.matchRunId).toBe("failed-run");
  });

  it("preserves partial progress when cancelling a running item and settles all unfinished jobs", async () => {
    const { database } = harness.createDatabase();
    const company = insertCompany(database);
    const scrapingLog = database.insert(scrapingLogs).values({
      companyId: company.id,
      status: "success",
      matcherStatus: "in_progress",
      matcherJobsTotal: 2,
    }).returning().get();
    const jobRows = database.insert(jobs).values([
      { companyId: company.id, title: "Completed Role", url: "https://example.test/done" },
      { companyId: company.id, title: "Active Role", url: "https://example.test/active" },
    ]).returning({ id: jobs.id }).all();
    enqueueMatchWork(database, {
      id: "cancel-partial",
      jobIds: jobRows.map((row) => row.id),
      triggerSource: "auto_match",
      companyId: company.id,
      scrapingLogId: scrapingLog.id,
    });
    const store = new DrizzleAIWorkStore(database);
    const claimed = await store.claimNext("worker-1", new Date(), 60_000);
    database.insert(matchLogs).values({
      sessionId: "cancel-partial",
      jobId: jobRows[0]!.id,
      status: "success",
      score: 88,
    }).run();
    database.update(matchSessionJobs).set({ analysisStatus: "cached", matchStatus: "completed" })
      .where(eq(matchSessionJobs.jobId, jobRows[0]!.id)).run();
    await markJobAnalysisStarted("cancel-partial", [jobRows[1]!.id], database);

    expect(await store.cancel(claimed!.id, "worker-1", new Date())).toBe(true);

    expect(database.select().from(matchSessions).where(eq(matchSessions.id, "cancel-partial")).get()).toMatchObject({
      status: "cancelled",
      jobsCompleted: 1,
      jobsSucceeded: 1,
      jobsFailed: 0,
    });
    expect(database.select().from(scrapingLogs).where(eq(scrapingLogs.id, scrapingLog.id)).get()).toMatchObject({
      matcherStatus: "failed",
      matcherJobsCompleted: 1,
      matcherErrorCount: 0,
    });
    expect(database.select().from(matchSessionJobs).where(eq(matchSessionJobs.jobId, jobRows[1]!.id)).get()).toMatchObject({
      analysisStatus: "failed",
      matchStatus: "failed",
      errorStage: "analysis",
      errorCode: "aborted",
    });
  });

  it("handles deleted jobs in projectTerminalFailure and settles queued cancelRequested work on recovery", async () => {
    const { database } = harness.createDatabase();
    const company = insertCompany(database);
    const job = database.insert(jobs).values({ companyId: company.id, title: "Ephemeral", url: "https://example.test/eph" }).returning().get();
    enqueueMatchWork(database, {
      id: "deleted-job-session",
      jobIds: [job.id],
      triggerSource: "manual",
    });
    const store = new DrizzleAIWorkStore(database);
    const claimed = await store.claimNext("worker-1", new Date(), 60_000);
    database.delete(jobs).where(eq(jobs.id, job.id)).run();

    expect(await store.fail(claimed!.id, "worker-1", "The AI provider rate limit persisted past the retry window.", new Date())).toBe(true);
    expect(database.select().from(aiWorkItems).where(eq(aiWorkItems.id, "deleted-job-session")).get()).toMatchObject({
      status: "failed",
      lastErrorCode: "rate_limit",
    });
    expect(database.select().from(matchSessions).where(eq(matchSessions.id, "deleted-job-session")).get()).toMatchObject({
      status: "failed",
      jobsFailed: 1,
    });

    const job2 = database.insert(jobs).values({ companyId: company.id, title: "Queued Cancel", url: "https://example.test/qc" }).returning().get();
    enqueueMatchWork(database, {
      id: "queued-cancel-recover",
      jobIds: [job2.id],
      triggerSource: "manual",
    });
    database.update(aiWorkItems).set({ cancelRequested: true }).where(eq(aiWorkItems.id, "queued-cancel-recover")).run();

    await store.recoverExpired(new Date());
    expect(database.select().from(aiWorkItems).where(eq(aiWorkItems.id, "queued-cancel-recover")).get()).toMatchObject({
      status: "cancelled",
    });
    expect(database.select().from(matchSessions).where(eq(matchSessions.id, "queued-cancel-recover")).get()).toMatchObject({
      status: "cancelled",
    });
    expect(database.select().from(matchSessionJobs).where(eq(matchSessionJobs.sessionId, "queued-cancel-recover")).get()).toMatchObject({
      analysisStatus: "failed",
      matchStatus: "failed",
      errorCode: "aborted",
    });
  });

  it("chunks large matchSessionJobs inserts inside insertPipelineJobs without hitting SQLite variable limits", () => {
    const { database } = harness.createDatabase();
    const company = insertCompany(database);
    // 8,200 rows * 4 binds/row = 32,800 binds, exceeding SQLite's 32,766 variable limit (8,191 rows).
    const total = 8_200;
    const jobIds: number[] = [];
    database.transaction((tx) => {
      for (let start = 0; start < total; start += 500) {
        const batch = Array.from({ length: Math.min(500, total - start) }, (_, offset) => ({
          companyId: company.id,
          title: `Bulk role ${start + offset}`,
          url: `https://example.test/bulk/${start + offset}`,
        }));
        jobIds.push(
          ...tx.insert(jobs).values(batch).returning({ id: jobs.id }).all().map((row) => row.id)
        );
      }
    });

    const queued = enqueueMatchWork(database, {
      id: "bulk-pipeline-session",
      jobIds,
      triggerSource: "manual",
      companyId: company.id,
    });

    expect(queued.total).toBe(total);
    const insertedCount = database
      .select({ count: count() })
      .from(matchSessionJobs)
      .where(eq(matchSessionJobs.sessionId, "bulk-pipeline-session"))
      .get()?.count;
    expect(insertedCount).toBe(total);
  });
});
