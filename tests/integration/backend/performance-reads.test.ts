import { afterEach, describe, expect, it, vi } from "vitest";

import { jobsQuerySchema, jobsResponseSchema, jobStatusCountsSchema } from "@/lib/api/contracts/jobs";
import { companies } from "@/lib/db/schema";
import { createSqliteTestHarness } from "@test/helpers/sqlite-test-database";
import { insertJobsWithMatches } from "@test/helpers/match-fixtures";

const harness = createSqliteTestHarness("switchy-performance-reads-");

afterEach(() => {
  vi.doUnmock("@/lib/db");
  vi.doUnmock("@/lib/ai/matcher/presentation");
  vi.resetModules();
});

async function setup() {
  const { database } = harness.createDatabase();
  vi.doMock("@/lib/db", () => ({ db: database }));
  vi.doMock("@/lib/ai/matcher/presentation", async (importOriginal) => ({
    ...await importOriginal<typeof import("@/lib/ai/matcher/presentation")>(),
    getCurrentMatchContext: vi.fn().mockResolvedValue(null),

  }));
  const company = database.insert(companies).values({ name: "Acme", careersUrl: "https://example.test/jobs" }).returning().get();
  insertJobsWithMatches(database, [
    { companyId: company.id, title: "Engineer", description: "TypeScript", url: "https://example.test/1", status: "new", matchScore: 90 },
    { companyId: company.id, title: "Engineer", description: "TypeScript", url: "https://example.test/2", status: "applied", matchScore: 80 },
    { companyId: company.id, title: "Designer", description: "Design", url: "https://example.test/3", status: "archived", matchScore: 50 },
  ]);
  return { database, company };
}

describe("optimized resource reads", () => {
  it("shares match context across dashboard sections and skips preview totals", async () => {
    await setup();
    const { getDashboard } = await import("@/lib/application/dashboard-service");
    const { getCurrentMatchContext } = await import("@/lib/ai/matcher/presentation");
    const response = await getDashboard({ requestId: "dashboard-test" });
    expect(response.errors).toEqual({});
    expect(response.stats?.totalJobs).toBe(3);
    expect(response.recentJobs?.totalCount).toBeNull();
    expect(response.recentJobs?.jobs).toHaveLength(1);
    expect(getCurrentMatchContext).toHaveBeenCalledTimes(1);
  });

  it("returns current status counts, including zero buckets, after a job mutation", async () => {
    await setup();
    const { GET } = await import("@/app/api/jobs/counts/route");
    const { updateJob } = await import("@/lib/application/jobs-service");
    const response = await GET(new Request("http://localhost/api/jobs/counts"));
    expect(jobStatusCountsSchema.parse(await response.json())).toEqual({
      new: 1, viewed: 0, interested: 0, applied: 1, rejected: 0, archived: 1,
    });
    await updateJob(1, { status: "interested" });
    const updated = await GET(new Request("http://localhost/api/jobs/counts"));
    expect(await updated.json()).toMatchObject({ new: 0, interested: 1 });
  });

  it.each(["discoveredAt", "matchScore"] as const)("keeps search totals correct for %s, empty pages, and score filters", async (sortBy) => {
    await setup();
    const { listJobs } = await import("@/lib/application/jobs-service");
    const first = await listJobs(jobsQuerySchema.parse({ search: "TypeScript", sortBy, limit: 1 }));
    expect(first).toMatchObject({ totalCount: 2, hasMore: true });
    expect(jobsResponseSchema.parse(JSON.parse(JSON.stringify(first))).jobs).toHaveLength(1);
    expect(first.jobs[0]).not.toHaveProperty("matchReasoning");
    expect(first.jobs[0]).not.toHaveProperty("matchReasons");
    const emptyPage = await listJobs(jobsQuerySchema.parse({ search: "TypeScript", sortBy, limit: 1, offset: 10 }));
    expect(emptyPage).toEqual({ jobs: [], totalCount: 2, hasMore: false });
    const filtered = await listJobs(jobsQuerySchema.parse({ search: "TypeScript", sortBy, minScore: 85 }));
    expect(filtered.totalCount).toBe(1);
    const missing = await listJobs(jobsQuerySchema.parse({ search: "absent", sortBy }));
    expect(missing).toEqual({ jobs: [], totalCount: 0, hasMore: false });
  });

  it("keeps score-filtered totals accurate across pages, empty results, and offsets past the end", async () => {
    await setup();
    const { listJobs } = await import("@/lib/application/jobs-service");
    const first = await listJobs(jobsQuerySchema.parse({ minScore: 70, sortBy: "matchScore", limit: 1 }));
    expect(first).toMatchObject({ totalCount: 2, hasMore: true });
    expect(first.jobs.map((job) => job.matchScore)).toEqual([90]);
    const pastEnd = await listJobs(jobsQuerySchema.parse({ minScore: 70, sortBy: "matchScore", limit: 1, offset: 10 }));
    expect(pastEnd).toEqual({ jobs: [], totalCount: 2, hasMore: false });
    const empty = await listJobs(jobsQuerySchema.parse({ minScore: 95, sortBy: "matchScore", limit: 10 }));
    expect(empty).toEqual({ jobs: [], totalCount: 0, hasMore: false });
    const bands = await listJobs(jobsQuerySchema.parse({ matchBands: ["high", "good"], sortBy: "matchScore", limit: 1 }));
    expect(bands).toMatchObject({ totalCount: 2, hasMore: true });
  });

  it("loads only the requested company section while preserving shared statistics", async () => {
    const { company } = await setup();
    const { getCompanyOverview } = await import("@/lib/application/companies-service");
    const all = await getCompanyOverview(company.id);
    const notes = await getCompanyOverview(company.id, new Date(), "notes");
    expect(all.jobs).toHaveLength(3);
    expect(all.jobs[0]).not.toHaveProperty("matchBreakdown");
    expect(all.jobs[0]).not.toHaveProperty("matchReasons");
    expect(notes.jobs).toEqual([]);
    expect(notes.topMatches).toEqual([]);
    expect(notes.people).toEqual([]);
    expect(notes.activity).toEqual({ scrapeLogs: [], matchSessions: [] });
    expect(notes.stats).toEqual(all.stats);
  });

  it("batches people duplicate groups and consolidates unmatched company summary counts", async () => {
    const { database } = await setup();
    const { people, personSourceRecords } = await import("@/lib/db/schema");
    const { setUnmatchedCompanyIgnored, getUnmatchedCompaniesSummary } = await import("@/lib/people/sync/unmatched");
    const { listPeopleDuplicates } = await import("@/lib/application/people-service");

    const seenAt = new Date("2026-07-20T00:00:00.000Z");
    const seedPerson = (
      source: "linkedin" | "apollo",
      key: string,
      firstName: string,
      lastName: string,
      slug: string,
      email: string,
      companyRaw: string,
      companyNormalized: string
    ) => {
      const profileUrl = `https://linkedin.com/in/${slug}`;
      const row = database.insert(people).values({
        identityKey: `${source}:${key}`,
        source,
        sourceRecordKey: key,
        firstName,
        lastName,
        fullName: `${firstName} ${lastName}`,
        profileUrl,
        profileUrlNormalized: profileUrl,
        email,
        companyRaw,
        companyNormalized,
        isActive: true,
        lastSeenAt: seenAt,
      }).returning().get();
      database.insert(personSourceRecords).values({
        personId: row.id,
        source,
        sourceRecordKey: key,
        stableIdentityKey: `${source}:${profileUrl}`,
        identityKind: "linkedin_url",
        firstName,
        lastName,
        fullName: row.fullName,
        profileUrl,
        profileUrlNormalized: profileUrl,
        email,
        emailNormalized: email,
        companyRaw,
        companyNormalized,
        isActive: true,
        firstSeenAt: seenAt,
        lastSeenAt: seenAt,
      }).run();
      return row;
    };
    const p1 = seedPerson("linkedin", "ada-1", "Ada", "Lovelace", "ada", "ada@example.test", "Beta Corp", "beta");
    const p2 = seedPerson("apollo", "ada-2", "Ada", "L.", "ada", "ada@example.test", "Beta Corp", "beta");
    seedPerson("linkedin", "grace-1", "Grace", "Hopper", "grace", "grace@example.test", "Ignored Inc", "ignored");

    await setUnmatchedCompanyIgnored("Ignored Inc", true);
    const summary = await getUnmatchedCompaniesSummary();
    expect(summary).toEqual({
      unmatchedCompanyCount: 1,
      unmatchedPeopleCount: 2,
      ignoredCompanyCount: 1,
    });
    const searched = await getUnmatchedCompaniesSummary({ search: "beta" });
    expect(searched).toEqual({
      unmatchedCompanyCount: 1,
      unmatchedPeopleCount: 2,
      ignoredCompanyCount: 1,
    });

    const page1 = await listPeopleDuplicates({ limit: 1, offset: 0 });
    expect(page1.totalCount).toBe(2);
    expect(page1.hasMore).toBe(true);
    expect(page1.groups).toHaveLength(1);
    expect(page1.groups[0]).toMatchObject({
      identityKind: "email",
      identityValue: "ada@example.test",
      matchReasons: ["exact_email"],
    });
    expect(page1.groups[0]?.people.map((person) => person.id).sort()).toEqual([p1.id, p2.id].sort());

    const page2 = await listPeopleDuplicates({ limit: 1, offset: 1 });
    expect(page2.hasMore).toBe(false);
    expect(page2.groups[0]).toMatchObject({
      identityKind: "linkedin_url",
      identityValue: "https://linkedin.com/in/ada",
      matchReasons: ["exact_linkedin_url"],
    });
  });

  it("projects 80-char UTF-16 writing history previews and keeps empty past-the-end totals accurate", async () => {
    const { database } = await setup();
    const { aiGeneratedContent } = await import("@/lib/db/schema");
    const { getWritingHistoryPage } = await import("@/lib/ai/observability/writing-history");

    const longText = "A".repeat(120);
    const emojiText = "🚀".repeat(50);
    database.insert(aiGeneratedContent).values([
      {
        jobId: 1,
        type: "cover_letter",
        content: longText,
        updatedAt: new Date("2026-07-20T00:00:00.000Z"),
      },
      {
        jobId: 2,
        type: "referral",
        content: emojiText,
        updatedAt: new Date("2026-07-21T00:00:00.000Z"),
      },
    ]).run();

    const first = await getWritingHistoryPage({ limit: 10, offset: 0 }, database);
    expect(first.pagination).toEqual({ total: 2, limit: 10, offset: 0, hasMore: false });
    expect(first.contents).toHaveLength(2);
    expect(first.contents[0]?.preview).toBe(emojiText.slice(0, 80));
    expect(first.contents[0]?.preview.length).toBe(80);
    expect(first.contents[1]?.preview).toBe("A".repeat(80));
    expect(first.contents[0]).not.toHaveProperty("content");

    const pastEnd = await getWritingHistoryPage({ limit: 10, offset: 50 }, database);
    expect(pastEnd.pagination).toEqual({ total: 2, limit: 10, offset: 50, hasMore: false });
    expect(pastEnd.contents).toEqual([]);
  });

  it("sorts getProfile experience and education identically to standalone endpoints", async () => {
    const { database } = await setup();
    const { education, experience, profile, skills } = await import("@/lib/db/schema");
    const { getProfile, listEducation, listExperience, listSkills } = await import("@/lib/application/profile-service");

    const createdProfile = database.insert(profile).values({ name: "Ada Lovelace" }).returning().get();
    database.insert(skills).values([
      { profileId: createdProfile.id, name: "TypeScript", category: "languages" },
      { profileId: createdProfile.id, name: "SQLite", category: "databases" },
    ]).run();
    database.insert(experience).values([
      { profileId: createdProfile.id, company: "Old Co", title: "Junior", startDate: "2020-01", endDate: "2021-01" },
      { profileId: createdProfile.id, company: "Current Co", title: "Staff", startDate: "2023-01", endDate: null },
      { profileId: createdProfile.id, company: "Mid Co", title: "Senior", startDate: "2021-02", endDate: "2022-12" },
    ]).run();
    database.insert(education).values([
      { profileId: createdProfile.id, institution: "Old U", degree: "BS", startDate: "2014-09", endDate: "2018-05" },
      { profileId: createdProfile.id, institution: "Grad U", degree: "MS", startDate: "2018-09", endDate: "2020-05" },
    ]).run();

    const aggregate = await getProfile();
    expect(aggregate?.experience.map((item) => item.company)).toEqual(["Current Co", "Mid Co", "Old Co"]);
    expect(aggregate?.education.map((item) => item.institution)).toEqual(["Grad U", "Old U"]);
    expect(aggregate?.experience).toEqual(await listExperience(createdProfile.id));
    expect(aggregate?.education).toEqual(await listEducation(createdProfile.id));
    expect(aggregate?.skills).toEqual(await listSkills(createdProfile.id));
  });
});
