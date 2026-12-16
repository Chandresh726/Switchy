import { rmSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  companies,
  jobs,
  matchResults,
  profile,
  resumes,
  settings,
} from "@/lib/db/schema";
import { migrateLocalDatabase } from "@/lib/db/migrations";
import { PersistencePreflightError, runPersistencePreflight } from "@/lib/db/persistence-preflight";
import { createMigrationsThrough } from "@test/helpers/migrations";
import { preMatchColumnsJobs } from "@test/helpers/migration-schema";
import { createSqliteTestHarness } from "@test/helpers/sqlite-test-database";
import { insertJobsWithMatches } from "@test/helpers/match-fixtures";

const harness = createSqliteTestHarness("switchy-persistence-invariants-");

afterEach(() => {
  vi.doUnmock("@/lib/db");
  vi.resetModules();
});

describe("local persistence invariants", () => {
  it("allows preflight on a new empty database before the first migration", () => {
    const { database } = harness.createDatabase({ migrate: false });
    expect(runPersistencePreflight(database)).toMatchObject({
      existingSchema: false,
      profileCount: 0,
    });
  });

  it("rolls back all setting updates when one upsert fails", async () => {
    const { database } = harness.createDatabase();
    vi.doMock("@/lib/db", () => ({ db: database }));
    const { upsertSettings } = await import("@/lib/settings/settings-service");

    await expect(upsertSettings([
      { key: "scheduler_enabled", value: "false" },
      { key: null as never, value: "invalid" },
    ])).rejects.toThrow();
    expect(database.select().from(settings).all()).toEqual([]);
  });

  it("enforces singleton profile, resume lineage, job status, and score constraints", () => {
    const { database } = harness.createDatabase();
    const localProfile = database.insert(profile).values({ name: "Local" }).returning().get();
    expect(() => database.insert(profile).values({
      name: "Second",
      singletonKey: "alternate",
    }).run()).toThrow();
    database.insert(resumes).values({
      profileId: localProfile.id,
      fileName: "one.txt",
      filePath: "resumes/one.txt",
      parsedData: "null",
      version: 1,
      isCurrent: true,
    }).run();
    expect(() => database.insert(resumes).values({
      profileId: localProfile.id,
      fileName: "duplicate.txt",
      filePath: "resumes/duplicate.txt",
      parsedData: "null",
      version: 1,
    }).run()).toThrow();
    expect(() => database.insert(resumes).values({
      profileId: localProfile.id,
      fileName: "current.txt",
      filePath: "resumes/current.txt",
      parsedData: "null",
      version: 2,
      isCurrent: true,
    }).run()).toThrow();

    const company = database.insert(companies).values({
      name: "Acme",
      careersUrl: "https://example.com/careers",
    }).returning().get();
    expect(() => database.insert(jobs).values({
      companyId: company.id,
      title: "Invalid status",
      url: "https://example.com/jobs/invalid-status",
      status: "unknown" as never,
    }).run()).toThrow();
    expect(() => insertJobsWithMatches(database, {
      companyId: company.id,
      title: "Invalid score",
      url: "https://example.com/jobs/invalid-score",
      matchScore: 101,
    })).toThrow();
  });

  it("preflight rejects semantic company duplicates before migration", () => {
    const { database } = harness.createDatabase();
    database.insert(companies).values([
      { name: "One", careersUrl: "https://www.example.com/careers/" },
      { name: "Two", careersUrl: "https://example.com/careers" },
    ]).run();

    expect(() => runPersistencePreflight(database)).toThrow(PersistencePreflightError);
  });

  it("drops obsolete job match storage while preserving application and result identities", () => {
    const { database, connection } = harness.createDatabase({ migrate: false });
    const previous = createMigrationsThrough(44, "switchy-before-read-model-");
    try {
      migrateLocalDatabase(database, previous);
      const company = database.insert(companies).values({ name: "Upgrade", careersUrl: "https://upgrade.example/jobs" }).returning().get();
      const job = database.insert(preMatchColumnsJobs).values({ companyId: company.id, title: "Applied role", url: "https://upgrade.example/jobs/1", status: "applied", matchScore: 50, matchReasons: "[]" }).returning().get();
      database.insert(matchResults).values({ id: "preserved-match", jobId: job.id, candidateFingerprint: "candidate", jobFingerprint: "job", scoringPolicyVersion: "current-policy", source: "ai", score: 88, confidence: 0, breakdownJson: "{}", evidenceJson: "{}" }).run();
      migrateLocalDatabase(database, join(process.cwd(), "drizzle"));
      expect(database.select().from(jobs).get()).toMatchObject({ id: job.id, companyId: company.id, status: "applied" });
      expect(database.select().from(matchResults).get()).toMatchObject({ id: "preserved-match", jobId: job.id, score: 88 });
      const columns = connection.pragma("table_info(jobs)") as Array<{ name: string }>;
      expect(columns.map((column) => column.name)).not.toContain("match_score");
      expect(connection.pragma("foreign_key_check")).toEqual([]);
    } finally { rmSync(previous, { recursive: true, force: true }); }
  });

  it("allows preflight before the versioned match ledger exists", () => {
    const { database } = harness.createDatabase({ migrate: false });
    const previous = createMigrationsThrough(15, "switchy-before-match-ledger-");
    try {
      migrateLocalDatabase(database, previous);
      expect(runPersistencePreflight(database)).toMatchObject({ existingSchema: true, invalidMatchScores: 0 });
    } finally { rmSync(previous, { recursive: true, force: true }); }
  });
});
