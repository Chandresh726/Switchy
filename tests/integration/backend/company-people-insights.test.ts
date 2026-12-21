import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { companyOverviewResponseSchema } from "@/lib/api/contracts/companies";
import { peopleListResponseSchema } from "@/lib/api/contracts/people";
import { companies, jobs, people } from "@/lib/db/schema";
import { insertJobsWithMatches } from "@test/helpers/match-fixtures";
import { createSqliteTestHarness } from "@test/helpers/sqlite-test-database";

const harness = createSqliteTestHarness("switchy-company-people-insights-");

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock("@/lib/ai/matcher/presentation");
  vi.resetModules();
});

describe("company and people insights", () => {
  it("exposes existing people facts and truthful company job aggregates", async () => {
    const { database } = harness.createMockedDatabase();
    vi.doMock("@/lib/ai/matcher/presentation", async (importOriginal) => ({
    ...await importOriginal<typeof import("@/lib/ai/matcher/presentation")>(),
      getCurrentMatchContext: vi.fn().mockResolvedValue(null),

    }));
    const company = database.insert(companies).values({
      name: "Insight Company",
      careersUrl: "https://example.com/insights",
    }).returning().get();
    const emptyCompany = database.insert(companies).values({
      name: "Empty Company",
      careersUrl: "https://example.com/empty-insights",
    }).returning().get();
    const now = new Date("2026-07-18T12:00:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const sevenDaysAgo = new Date("2026-07-11T12:00:00.000Z");
    const beforeWindow = new Date(sevenDaysAgo.getTime() - 1);
    const future = new Date(now.getTime() + 24 * 60 * 60 * 1_000);
    database.insert(jobs).values([
      { companyId: company.id, title: "New", url: "https://example.com/jobs/new", status: "new", discoveredAt: sevenDaysAgo },
      { companyId: company.id, title: "Viewed", url: "https://example.com/jobs/viewed", status: "viewed", discoveredAt: now },
      { companyId: company.id, title: "Interested", url: "https://example.com/jobs/interested", status: "interested", discoveredAt: beforeWindow },
      { companyId: company.id, title: "Applied", url: "https://example.com/jobs/applied", status: "applied", discoveredAt: beforeWindow },
      { companyId: company.id, title: "Rejected", url: "https://example.com/jobs/rejected", status: "rejected", discoveredAt: beforeWindow },
      { companyId: company.id, title: "Archived", url: "https://example.com/jobs/archived", status: "archived", discoveredAt: future },
    ]).run();
    const recruiter = database.insert(people).values({
      identityKey: "recruiter-active",
      source: "linkedin",
      sourceRecordKey: "recruiter-1",
      firstName: "Riya",
      lastName: "Recruiter",
      fullName: "Riya Recruiter",
      profileUrl: "https://linkedin.example/riya",
      profileUrlNormalized: "https://linkedin.example/riya",
      email: "riya@example.com",
      companyRaw: "Insight Company",
      companyNormalized: "insight company",
      position: "Senior Technical Recruiter",
      connectedOn: new Date("2026-06-01T00:00:00.000Z"),
      mappedCompanyId: company.id,
      isStarred: true,
      roleTag: "recruiter",
      roleTagSource: "inferred",
      notes: "Primary recruiting contact",
      lastSeenAt: new Date("2026-07-17T00:00:00.000Z"),
      createdAt: new Date("2026-06-01T00:00:00.000Z"),
      updatedAt: new Date("2026-07-17T00:00:00.000Z"),
    }).returning().get();
    database.insert(people).values([
      {
        identityKey: "engineer-active",
        source: "apollo",
        firstName: "Evan",
        lastName: "Engineer",
        fullName: "Evan Engineer",
        profileUrl: "https://linkedin.example/evan",
        profileUrlNormalized: "https://linkedin.example/evan",
        position: "Staff Engineer",
        mappedCompanyId: company.id,
        lastSeenAt: new Date("2026-07-16T00:00:00.000Z"),
      },
      {
        identityKey: "recruiter-inactive",
        source: "linkedin",
        firstName: "Inactive",
        lastName: "Recruiter",
        fullName: "Inactive Recruiter",
        profileUrl: "https://linkedin.example/inactive",
        profileUrlNormalized: "https://linkedin.example/inactive",
        position: "Recruiter",
        mappedCompanyId: company.id,
        isActive: false,
        lastSeenAt: new Date("2026-07-15T00:00:00.000Z"),
      },
    ]).run();

    const [overviewRoute, peopleRoute] = await Promise.all([
      import("@/app/api/companies/[id]/overview/route"),
      import("@/app/api/people/route"),
    ]);
    const overviewResponse = await overviewRoute.GET(
      new NextRequest(`http://localhost/api/companies/${company.id}/overview`),
      { params: Promise.resolve({ id: String(company.id) }) }
    );
    const overview = companyOverviewResponseSchema.parse(await overviewResponse.json());
    const emptyOverviewResponse = await overviewRoute.GET(
      new NextRequest(`http://localhost/api/companies/${emptyCompany.id}/overview`),
      { params: Promise.resolve({ id: String(emptyCompany.id) }) }
    );
    const emptyOverview = companyOverviewResponseSchema.parse(await emptyOverviewResponse.json());
    const peopleResponse = await peopleRoute.GET(
      new NextRequest("http://localhost/api/people?limit=20&offset=0")
    );
    const peoplePayload = peopleListResponseSchema.parse(await peopleResponse.json());

    expect(overviewResponse.status).toBe(200);
    expect(emptyOverviewResponse.status).toBe(200);
    expect(overview.stats).toEqual({
      openJobs: 4,
      highMatchJobs: 0,
      mappedPeople: 2,
      starredPeople: 1,
      statusCounts: { new: 1, viewed: 1, interested: 1, applied: 1, rejected: 1, archived: 1 },
      jobsDiscoveredLast7Days: 2,
      lastJobDiscoveredAt: future.toISOString(),
    });
    expect(emptyOverview.stats).toEqual({
      openJobs: 0,
      highMatchJobs: 0,
      mappedPeople: 0,
      starredPeople: 0,
      statusCounts: { new: 0, viewed: 0, interested: 0, applied: 0, rejected: 0, archived: 0 },
      jobsDiscoveredLast7Days: 0,
      lastJobDiscoveredAt: null,
    });
    expect(overview.people).toHaveLength(2);
    expect(overview.people.map((person) => person.fullName)).not.toContain("Inactive Recruiter");
    expect(peoplePayload.people).toHaveLength(2);
    expect(peoplePayload.people.map((person) => person.fullName)).not.toContain("Inactive Recruiter");

    const overviewRecruiter = overview.people.find((person) => person.id === recruiter.id);
    const listedRecruiter = peoplePayload.people.find((person) => person.id === recruiter.id);
    expect(overviewRecruiter).toMatchObject({
      isRecruiter: true,
      connectedOn: "2026-06-01T00:00:00.000Z",
      roleTag: "recruiter",
      roleTagSource: "inferred",
      notes: "Primary recruiting contact",
    });
    expect(listedRecruiter).toMatchObject({
      isRecruiter: true,
      connectedOn: overviewRecruiter?.connectedOn,
      roleTag: overviewRecruiter?.roleTag,
      roleTagSource: overviewRecruiter?.roleTagSource,
      notes: overviewRecruiter?.notes,
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-07-17T00:00:00.000Z",
    });
    expect(overview.people.find((person) => person.fullName === "Evan Engineer"))
      .toMatchObject({ isRecruiter: false, connectedOn: null, roleTag: null, notes: null });
  });

  it("returns authoritative top matches beyond the newest 50 display jobs", async () => {
    const { database } = harness.createMockedDatabase();
    vi.doMock("@/lib/ai/matcher/presentation", async (importOriginal) => ({
      ...await importOriginal<typeof import("@/lib/ai/matcher/presentation")>(),
      getCurrentMatchContext: vi.fn().mockResolvedValue(null),
    }));
    const { GET } = await import("@/app/api/companies/[id]/overview/route");
    const company = database.insert(companies).values({
      name: "Overview fixture",
      careersUrl: "https://example.com/careers",
    }).returning().get();
    const oldestTopMatch = insertJobsWithMatches(database, {
      companyId: company.id,
      title: "Oldest top match",
      url: "https://example.com/jobs/top",
      matchScore: 96,
      discoveredAt: new Date("2020-01-01T00:00:00.000Z"),
    })[0];
    insertJobsWithMatches(database, Array.from({ length: 54 }, (_, index) => ({
      companyId: company.id,
      title: `Newer role ${index}`,
      url: `https://example.com/jobs/newer-${index}`,
      matchScore: index === 0 ? 75 : null,
      discoveredAt: new Date(`2025-01-${String((index % 28) + 1).padStart(2, "0")}T00:00:00.000Z`),
    })));

    const response = await GET(
      new Request(`http://localhost/api/companies/${company.id}/overview`) as NextRequest,
      { params: Promise.resolve({ id: String(company.id) }) }
    );
    const body = await response.json();

    expect(body.jobs).toHaveLength(50);
    expect(body.jobs.map((job: { id: number }) => job.id)).not.toContain(oldestTopMatch.id);
    expect(body.topMatches[0]).toMatchObject({
      id: oldestTopMatch.id,
      title: "Oldest top match",
      matchScore: 96,
    });
    expect(body.stats.highMatchJobs).toBe(2);
  });

  it("excludes archived and rejected jobs from company topMatches and highMatchJobs", async () => {
    const { database } = harness.createMockedDatabase();
    vi.doMock("@/lib/ai/matcher/presentation", async (importOriginal) => ({
      ...await importOriginal<typeof import("@/lib/ai/matcher/presentation")>(),
      getCurrentMatchContext: vi.fn().mockResolvedValue(null),
    }));
    const { GET } = await import("@/app/api/companies/[id]/overview/route");
    const company = database.insert(companies).values({
      name: "Apollo fixture",
      careersUrl: "https://jobs.ashbyhq.com/apollo",
    }).returning().get();
    const [openMatch] = insertJobsWithMatches(database, [
      {
        companyId: company.id,
        title: "Active Senior Engineer",
        url: "https://jobs.ashbyhq.com/apollo/active",
        status: "new",
        matchScore: 82,
      },
      {
        companyId: company.id,
        title: "Archived Senior Engineer",
        url: "https://jobs.ashbyhq.com/apollo/archived",
        status: "archived",
        matchScore: 95,
      },
      {
        companyId: company.id,
        title: "Rejected Staff Engineer",
        url: "https://jobs.ashbyhq.com/apollo/rejected",
        status: "rejected",
        matchScore: 91,
      },
    ]);

    const response = await GET(
      new Request(`http://localhost/api/companies/${company.id}/overview`) as NextRequest,
      { params: Promise.resolve({ id: String(company.id) }) }
    );
    const body = await response.json();

    expect(body.stats.openJobs).toBe(1);
    expect(body.stats.highMatchJobs).toBe(1);
    expect(body.topMatches).toHaveLength(1);
    expect(body.topMatches[0]).toMatchObject({
      id: openMatch.id,
      title: "Active Senior Engineer",
      matchScore: 82,
    });
  });
});
