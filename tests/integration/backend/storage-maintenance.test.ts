import { describe, expect, it } from "vitest";

import { buildCandidateEvidence, buildCandidateFingerprint } from "@/lib/ai/artifacts/fingerprints";
import { enrichCandidateEvidence } from "@/lib/ai/matcher/evidence/candidate";
import {
  aiGeneratedContent,
  aiRuns,
  candidateSnapshots,
  companies,
  jobAnalyses,
  jobs,
  matchLogs,
  matchResults,
  matchSessions,
  profile,
  scrapeQueueItems,
  scrapeSessions,
} from "@/lib/db/schema";
import { runStorageMaintenance } from "@/lib/db/storage-maintenance";
import { createSqliteTestHarness } from "@test/helpers/sqlite-test-database";

const harness = createSqliteTestHarness("switchy-storage-maintenance-");

describe("runStorageMaintenance", () => {
  it("prunes stale telemetry, superseded matches, orphaned analyses, and compacts old archived descriptions while preserving active and applied data", () => {
    const { database } = harness.createMockedDatabase();
    const now = new Date("2026-12-20T12:00:00.000Z");
    const oldDate = new Date("2026-10-01T12:00:00.000Z");
    const recentDate = new Date("2026-12-19T12:00:00.000Z");

    const company = database.insert(companies).values({
      name: "Storage Co",
      careersUrl: "https://example.com/careers",
    }).returning().get();

    // Queue items: old completed vs recent completed vs in-progress session
    database.insert(scrapeSessions).values([
      { id: "s-old", triggerSource: "manual", status: "completed", startedAt: oldDate, completedAt: oldDate },
      { id: "s-recent", triggerSource: "manual", status: "completed", startedAt: recentDate, completedAt: recentDate },
    ]).run();
    database.insert(scrapeQueueItems).values([
      { id: "q-old", sessionId: "s-old", companyId: company.id, status: "completed", createdAt: oldDate, completedAt: oldDate },
      { id: "q-recent", sessionId: "s-recent", companyId: company.id, status: "completed", createdAt: recentDate, completedAt: recentDate },
    ]).run();

    // Jobs: active, applied, old archived, old archived with AI writing content
    const [activeJob, appliedJob, oldArchivedJob, archivedWithContentJob] = database.insert(jobs).values([
      { companyId: company.id, title: "Active Eng", url: "https://example.com/1", status: "new", description: "active desc", aiFingerprint: "fp-active", discoveredAt: recentDate },
      { companyId: company.id, title: "Applied Eng", url: "https://example.com/2", status: "applied", description: "applied desc", aiFingerprint: "fp-applied", discoveredAt: oldDate },
      { companyId: company.id, title: "Old Archived Eng", url: "https://example.com/3", status: "archived", description: "old desc", aiFingerprint: "fp-archived", archivedAt: oldDate, discoveredAt: oldDate },
      { companyId: company.id, title: "Archived Written Eng", url: "https://example.com/4", status: "archived", description: "keep desc", aiFingerprint: "fp-written", archivedAt: oldDate, discoveredAt: oldDate },
    ]).returning().all();

    database.insert(aiGeneratedContent).values({
      jobId: archivedWithContentJob.id,
      type: "cover_letter",
      content: "Dear Hiring Manager",
    }).run();

    // Candidate snapshots: old vs current
    database.insert(candidateSnapshots).values([
      { id: "snap-old", fingerprint: "cfp-old", snapshotVersion: "1", evidenceJson: "{}", createdAt: oldDate },
      { id: "snap-new", fingerprint: "cfp-new", snapshotVersion: "1", evidenceJson: "{}", createdAt: recentDate },
    ]).run();

    // AI runs: old unreferenced vs old referenced by kept analysis
    database.insert(aiRuns).values([
      { id: "run-old-unused", capability: "match_evaluation", status: "succeeded", providerRecordId: "p1", provider: "openai", modelId: "gpt", promptVersion: "1", schemaVersion: "1", policyVersion: "1", inputFingerprint: "ifp-1", startedAt: oldDate, completedAt: oldDate },
      { id: "run-old-kept", capability: "job_analysis", status: "succeeded", providerRecordId: "p1", provider: "openai", modelId: "gpt", promptVersion: "1", schemaVersion: "1", policyVersion: "1", inputFingerprint: "ifp-2", startedAt: oldDate, completedAt: oldDate },
    ]).run();

    // Job analyses: active, applied, old archived, orphan
    database.insert(jobAnalyses).values([
      { id: "ja-active", jobFingerprint: "fp-active", extractorVersion: "1", evidenceJson: "{}", aiRunId: "run-old-kept", createdAt: recentDate },
      { id: "ja-applied", jobFingerprint: "fp-applied", extractorVersion: "1", evidenceJson: "{}", createdAt: oldDate },
      { id: "ja-archived", jobFingerprint: "fp-archived", extractorVersion: "1", evidenceJson: "{}", createdAt: oldDate },
      { id: "ja-orphan", jobFingerprint: "fp-missing", extractorVersion: "1", evidenceJson: "{}", createdAt: oldDate },
    ]).run();

    // Match results: current active, superseded active, applied old-snapshot (must keep latest), old archived
    database.insert(matchResults).values([
      { id: "mr-active-new", jobId: activeJob.id, candidateSnapshotId: "snap-new", jobAnalysisId: "ja-active", candidateFingerprint: "cfp-new", jobFingerprint: "fp-active", scoringPolicyVersion: "1", matchPolicyVersion: "1", score: 88, confidence: 0, breakdownJson: "{}", evidenceJson: "{}", source: "ai", createdAt: recentDate },
      { id: "mr-active-old", jobId: activeJob.id, candidateSnapshotId: "snap-old", jobAnalysisId: "ja-active", candidateFingerprint: "cfp-old", jobFingerprint: "fp-active", scoringPolicyVersion: "1", matchPolicyVersion: "1", score: 80, confidence: 0, breakdownJson: "{}", evidenceJson: "{}", source: "ai", createdAt: oldDate },
      { id: "mr-applied-old", jobId: appliedJob.id, candidateSnapshotId: "snap-old", jobAnalysisId: "ja-applied", candidateFingerprint: "cfp-old", jobFingerprint: "fp-applied", scoringPolicyVersion: "1", matchPolicyVersion: "1", score: 92, confidence: 0, breakdownJson: "{}", evidenceJson: "{}", source: "ai", createdAt: oldDate },
      { id: "mr-archived", jobId: oldArchivedJob.id, candidateSnapshotId: "snap-new", jobAnalysisId: "ja-archived", candidateFingerprint: "cfp-new", jobFingerprint: "fp-archived", scoringPolicyVersion: "1", matchPolicyVersion: "1", score: 75, confidence: 0, breakdownJson: "{}", evidenceJson: "{}", source: "ai", createdAt: oldDate },
    ]).run();

    // Match sessions & logs (including a recent log referencing a deleted match result to verify FK handling)
    database.insert(matchSessions).values([
      { id: "ms-old", triggerSource: "manual", status: "completed", startedAt: oldDate, completedAt: oldDate },
      { id: "ms-recent", triggerSource: "manual", status: "completed", startedAt: recentDate, completedAt: recentDate },
    ]).run();
    database.insert(matchLogs).values([
      { sessionId: "ms-recent", jobId: activeJob.id, status: "success", matchResultId: "mr-active-old", completedAt: recentDate },
    ]).run();

    const result = runStorageMaintenance(database, { now, fullVacuum: true });

    expect(result.queueItemsDeleted).toBe(1);
    expect(result.archivedDescriptionsCompacted).toBe(1);
    expect(result.matchResultsDeleted).toBe(2);
    expect(result.jobAnalysesDeleted).toBe(2);
    expect(result.matchSessionsDeleted).toBe(1);
    expect(result.aiRunsDeleted).toBe(1);

    const remainingJobs = database.select().from(jobs).all();
    expect(remainingJobs.find((j) => j.id === activeJob.id)?.description).toBe("active desc");
    expect(remainingJobs.find((j) => j.id === appliedJob.id)?.description).toBe("applied desc");
    expect(remainingJobs.find((j) => j.id === oldArchivedJob.id)?.description).toBeNull();
    expect(remainingJobs.find((j) => j.id === archivedWithContentJob.id)?.description).toBe("keep desc");

    const remainingMatchIds = database.select({ id: matchResults.id }).from(matchResults).all().map((r) => r.id).sort();
    expect(remainingMatchIds).toEqual(["mr-active-new", "mr-applied-old"]);

    const remainingAnalysisIds = database.select({ id: jobAnalyses.id }).from(jobAnalyses).all().map((r) => r.id).sort();
    expect(remainingAnalysisIds).toEqual(["ja-active", "ja-applied"]);

    const remainingRunIds = database.select({ id: aiRuns.id }).from(aiRuns).all().map((r) => r.id);
    expect(remainingRunIds).toEqual(["run-old-kept"]);
  });

  it("preserves matches for a restored profile snapshot that predates a later snapshot", () => {
    const { database } = harness.createMockedDatabase();
    const now = new Date("2026-12-20T12:00:00.000Z");
    const oldDate = new Date("2026-12-01T12:00:00.000Z");
    const recentDate = new Date("2026-12-19T12:00:00.000Z");

    const company = database.insert(companies).values({
      name: "Restore Co",
      careersUrl: "https://example.com/restore",
    }).returning().get();

    const profileRow = database.insert(profile).values({
      name: "Candidate",
      summary: "Profile A",
    }).returning().get();

    const snapshotFor = (summary: string, createdAt: Date, id: string) => {
      const evidence = enrichCandidateEvidence(buildCandidateEvidence({
        profile: {
          id: profileRow.id,
          summary,
          preferredCountry: profileRow.preferredCountry,
          preferredCity: profileRow.preferredCity,
        },
        skills: [],
        experience: [],
        education: [],
      }), createdAt);
      const fingerprint = buildCandidateFingerprint(evidence);
      return {
        row: {
          id,
          sourceProfileId: profileRow.id,
          fingerprint,
          snapshotVersion: "1",
          evidenceJson: JSON.stringify(evidence),
          createdAt,
        },
        fingerprint,
      };
    };

    // Profile history: A (older snapshot) -> B (newer snapshot) -> restored to A.
    const snapshotA = snapshotFor("Profile A", oldDate, "snap-profile-a");
    const snapshotB = snapshotFor("Profile B", recentDate, "snap-profile-b");
    database.insert(candidateSnapshots).values([snapshotA.row, snapshotB.row]).run();
    database.update(profile).set({ summary: "Profile B" }).run();
    database.update(profile).set({ summary: "Profile A" }).run();

    const [jobA, jobB] = database.insert(jobs).values([
      { companyId: company.id, title: "Role A", url: "https://example.com/a", status: "new", aiFingerprint: "fp-a", discoveredAt: recentDate },
      { companyId: company.id, title: "Role B", url: "https://example.com/b", status: "new", aiFingerprint: "fp-b", discoveredAt: recentDate },
    ]).returning().all();
    database.insert(jobAnalyses).values([
      { id: "ja-a", jobFingerprint: "fp-a", extractorVersion: "1", evidenceJson: "{}", createdAt: recentDate },
      { id: "ja-b", jobFingerprint: "fp-b", extractorVersion: "1", evidenceJson: "{}", createdAt: recentDate },
    ]).run();
    database.insert(matchResults).values([
      {
        id: "mr-profile-a", jobId: jobA.id, candidateSnapshotId: snapshotA.row.id,
        jobAnalysisId: "ja-a", candidateFingerprint: snapshotA.fingerprint, jobFingerprint: "fp-a",
        scoringPolicyVersion: "1", matchPolicyVersion: "1", score: 86, confidence: 0,
        breakdownJson: "{}", evidenceJson: "{}", source: "ai", createdAt: oldDate,
      },
      {
        id: "mr-profile-b", jobId: jobB.id, candidateSnapshotId: snapshotB.row.id,
        jobAnalysisId: "ja-b", candidateFingerprint: snapshotB.fingerprint, jobFingerprint: "fp-b",
        scoringPolicyVersion: "1", matchPolicyVersion: "1", score: 74, confidence: 0,
        breakdownJson: "{}", evidenceJson: "{}", source: "ai", createdAt: recentDate,
      },
    ]).run();

    const result = runStorageMaintenance(database, { now });

    expect(result.matchResultsDeleted).toBe(1);
    expect(database.select({ id: matchResults.id }).from(matchResults).all().map((r) => r.id))
      .toEqual(["mr-profile-a"]);
  });
});
