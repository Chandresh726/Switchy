import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gte,
  inArray,
  like,
  lt,
  lte,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { z } from "zod";

import { JobAnalysisEvidenceSchema, MatchSourceSchema } from "@/lib/ai/artifacts";
import {
  getCurrentMatchContext,
  MATCH_SUMMARY_SELECTION,
  presentMatchSummary,
  type MatchPresentation,
  getMatchPresentations,
} from "@/lib/ai/matcher/presentation";
import { buildPreferredMatchResultId } from "@/lib/ai/matcher/presentation-query";
import { getUnmatchedJobCount, getUnmatchedJobIds } from "@/lib/ai/matcher";
import { completeEmptyMatchSession, getAIWorkSession, queueMatchWork } from "@/lib/ai/work-items";
import { NotFoundError } from "@/lib/errors";
import type { jobResourceUpdateBodySchema, jobsQuerySchema } from "@/lib/api/contracts/jobs";
import { db } from "@/lib/db";
import {
  aiWorkItems,
  companies,
  jobAnalyses,
  jobs,
  matchLogs,
  matchResults,
  notificationJobAlerts,
  scrapingLogs,
} from "@/lib/db/schema";
import { RECENT_JOB_WINDOW_MS } from "@/lib/jobs/recency";
import { JOB_STATUSES } from "@/lib/jobs/status";
import type { JobStatus } from "@/lib/jobs/status";
import { getLocalDataMaintenanceService } from "@/lib/scraper/maintenance";

type JobUpdate = z.infer<typeof jobResourceUpdateBodySchema>;
type JobsQuery = z.infer<typeof jobsQuerySchema>;
type MatchBand = "high" | "good";
const DAY_MS = 24 * 60 * 60 * 1_000;

const JOB_SUMMARY_SELECTION = {
  job: {
    id: jobs.id, companyId: jobs.companyId, externalId: jobs.externalId,
    title: jobs.title, descriptionFormat: jobs.descriptionFormat,
    url: jobs.url, location: jobs.location, sourceLocations: jobs.sourceLocations, locationType: jobs.locationType,
    salary: jobs.salary, department: jobs.department, employmentType: jobs.employmentType,
    seniorityLevel: jobs.seniorityLevel, status: jobs.status, postedDate: jobs.postedDate,
    discoveredAt: jobs.discoveredAt, listingUpdatedAt: jobs.listingUpdatedAt, updatedAt: jobs.updatedAt, archivedAt: jobs.archivedAt,
    archiveSource: jobs.archiveSource, viewedAt: jobs.viewedAt, appliedAt: jobs.appliedAt,
  },
  company: { id: companies.id, name: companies.name, logoUrl: companies.logoUrl, platform: companies.platform },
} as const;

const JOB_DETAIL_SELECTION = {
  ...JOB_SUMMARY_SELECTION.job,
  description: jobs.description,
} as const;

function baseConditions(query: JobsQuery) {
  const conditions = [];
  if (query.companyId) conditions.push(eq(jobs.companyId, query.companyId));
  if (query.companyIds?.length === 1) conditions.push(eq(jobs.companyId, query.companyIds[0]));
  else if (query.companyIds && query.companyIds.length > 1) conditions.push(or(...query.companyIds.map((id) => eq(jobs.companyId, id))));
  if (query.status) conditions.push(eq(jobs.status, query.status));
  else if (query.excludeStatus?.length) conditions.push(notInArray(jobs.status, query.excludeStatus));
  if (query.locationType?.length === 1) conditions.push(eq(jobs.locationType, query.locationType[0]));
  else if (query.locationType && query.locationType.length > 1) conditions.push(or(...query.locationType.map((value) => eq(jobs.locationType, value))));
  if (query.search) conditions.push(or(like(jobs.title, `%${query.search}%`), like(jobs.description, `%${query.search}%`)));
  if (query.department) conditions.push(like(jobs.department, `%${query.department}%`));
  const employmentTypes = query.employmentType?.split(",").filter(Boolean) ?? [];
  if (employmentTypes.length === 1) conditions.push(eq(jobs.employmentType, employmentTypes[0]));
  else if (employmentTypes.length > 1) conditions.push(or(...employmentTypes.map((value) => eq(jobs.employmentType, value))));
  const seniorityLevels = query.seniorityLevel?.split(",").filter(Boolean) ?? [];
  if (seniorityLevels.length === 1) conditions.push(eq(jobs.seniorityLevel, seniorityLevels[0]));
  else if (seniorityLevels.length > 1) conditions.push(or(...seniorityLevels.map((value) => eq(jobs.seniorityLevel, value))));
  if (query.locationSearch) conditions.push(or(
    like(jobs.location, `%${query.locationSearch}%`),
    like(jobs.sourceLocations, `%${query.locationSearch}%`)
  ));
  if (query.discoveredSince) conditions.push(gte(jobs.discoveredAt, query.discoveredSince));
  if (query.updatedSince) conditions.push(gte(jobs.updatedAt, query.updatedSince));
  if (query.recentlyUpdated === "true") {
    const now = Date.now();
    conditions.push(gte(jobs.listingUpdatedAt, new Date(now - RECENT_JOB_WINDOW_MS)), lte(jobs.listingUpdatedAt, new Date(now)));
  }
  if (query.viewedSince) conditions.push(gte(jobs.viewedAt, query.viewedSince));
  if (query.appliedSince) conditions.push(gte(jobs.appliedAt, query.appliedSince));
  return conditions;
}

function orderByFor(query: JobsQuery, scoreExpression: typeof matchResults.score | SQL<number | null> = matchResults.score) {
  const direction = query.sortOrder === "asc" ? asc : desc;
  switch (query.sortBy) {
    case "postedDate": return [sql`CASE WHEN ${jobs.postedDate} IS NULL THEN 1 ELSE 0 END`, direction(jobs.postedDate), desc(jobs.id)] as const;
    case "discoveredAt": return [direction(jobs.discoveredAt), desc(jobs.id)] as const;
    case "activityAt": return [sql`${direction(jobs.activityAt)} nulls last`, desc(jobs.id)] as const;
    case "updatedAt": return [sql`CASE WHEN ${jobs.updatedAt} IS NULL THEN 1 ELSE 0 END`, direction(jobs.updatedAt), desc(jobs.id)] as const;
    case "viewedAt": return [sql`CASE WHEN ${jobs.viewedAt} IS NULL THEN 1 ELSE 0 END`, direction(jobs.viewedAt), desc(jobs.id)] as const;
    case "appliedAt": return [sql`CASE WHEN ${jobs.appliedAt} IS NULL THEN 1 ELSE 0 END`, direction(jobs.appliedAt), desc(jobs.id)] as const;
    case "companyName": return [direction(companies.name), desc(jobs.discoveredAt), desc(jobs.id)] as const;
    case "title": return [direction(jobs.title), desc(jobs.discoveredAt), desc(jobs.id)] as const;
    default: return [sql`CASE WHEN ${scoreExpression} IS NULL THEN 1 ELSE 0 END`, direction(scoreExpression), desc(jobs.discoveredAt), desc(jobs.id)] as const;
  }
}

async function presentRows(rows: Array<{ job: Omit<Parameters<typeof getMatchPresentations>[0][number], "description"> & Record<string, unknown>; company: { id: number; name: string; logoUrl: string | null; platform: string | null } }>, context?: Awaited<ReturnType<typeof getCurrentMatchContext>>, preloaded?: Map<number, MatchPresentation>) {
  const matchableJobs = rows.map(({ job }) => ({ ...job, description: null }));
  const presentations = preloaded ?? await getMatchPresentations(matchableJobs, context, { summaryOnly: true });
  return rows.map(({ job, company }) => {
    const presentation = presentations.get(job.id);
    if (!presentation) throw new Error(`Missing match presentation for job ${job.id}`);
    return {
      ...job, company,
      matchScore: presentation.matchScore,
      matchResultId: presentation.matchResultId,
      matchStale: presentation.matchStale,
      matchLegacy: presentation.matchLegacy,
      matchRunId: presentation.matchRunId,
      matchPolicyVersion: presentation.matchPolicyVersion,
      scoringPolicyVersion: presentation.scoringPolicyVersion,
    };
  });
}

async function getStoredJobIntelligence(jobId: number, matchResultId: string | null) {
  if (!matchResultId) return { matchMetadata: null, jobAnalysis: null };

  const [row] = await db.select({
    source: matchResults.source,
    matchCreatedAt: matchResults.createdAt,
    analysisId: jobAnalyses.id,
    extractorVersion: jobAnalyses.extractorVersion,
    analysisEvidenceJson: jobAnalyses.evidenceJson,
    analysisCreatedAt: jobAnalyses.createdAt,
  }).from(matchResults)
    .leftJoin(jobAnalyses, eq(matchResults.jobAnalysisId, jobAnalyses.id))
    .where(and(eq(matchResults.id, matchResultId), eq(matchResults.jobId, jobId)))
    .limit(1);

  if (!row) return { matchMetadata: null, jobAnalysis: null };
  const source = MatchSourceSchema.safeParse(row.source);
  if (!source.success) return { matchMetadata: null, jobAnalysis: null };
  const matchMetadata = {
    source: source.data,
    createdAt: row.matchCreatedAt.toISOString(),
  };
  if (!row.analysisId || !row.extractorVersion || !row.analysisEvidenceJson || !row.analysisCreatedAt) {
    return { matchMetadata, jobAnalysis: null };
  }
  let analysis;
  try {
    analysis = JobAnalysisEvidenceSchema.parse(JSON.parse(row.analysisEvidenceJson));
  } catch {
    return { matchMetadata, jobAnalysis: null };
  }
  return {
    matchMetadata,
    jobAnalysis: {
      id: row.analysisId,
      extractorVersion: row.extractorVersion,
      createdAt: row.analysisCreatedAt.toISOString(),
      ...analysis,
    },
  };
}

export async function listJobs(query: JobsQuery, contextInput?: Awaited<ReturnType<typeof getCurrentMatchContext>>) {
  const includeTotal = query.includeTotal !== "false";
  const fetchLimit = query.limit + (includeTotal ? 0 : 1);
  const conditions = baseConditions(query);
  if (query.notificationId) {
    conditions.push(exists(db.select({ jobId: notificationJobAlerts.jobId })
      .from(notificationJobAlerts).where(and(
        eq(notificationJobAlerts.deliveryId, query.notificationId),
        eq(notificationJobAlerts.jobId, jobs.id)
      ))));
  }
  if (query.scrapeSessionId) {
    conditions.push(exists(
      db.select({ id: matchLogs.id })
        .from(matchLogs)
        .innerJoin(aiWorkItems, eq(matchLogs.sessionId, aiWorkItems.matchSessionId))
        .innerJoin(scrapingLogs, eq(aiWorkItems.scrapingLogId, scrapingLogs.id))
        .where(and(
          eq(scrapingLogs.sessionId, query.scrapeSessionId),
          eq(aiWorkItems.workType, "match_jobs"),
          eq(matchLogs.jobId, jobs.id),
          eq(matchLogs.status, "success")
        ))
    ));
  }
  const requestedBands: MatchBand[] = query.matchBands ?? [];
  const scoreAware = query.sortBy === "matchScore" || query.minScore !== undefined
    || query.maxScore !== undefined || requestedBands.length > 0;
  const baseWhere = conditions.length > 0 ? and(...conditions) : undefined;
  if (!scoreAware) {
    const select = db.select({ ...JOB_SUMMARY_SELECTION, total: query.search && includeTotal ? sql<number>`count(*) over ()` : sql<number>`0` }).from(jobs).innerJoin(companies, eq(jobs.companyId, companies.id)).where(baseWhere);
    const rows = await select.orderBy(...orderByFor(query)).limit(fetchLimit).offset(query.offset);
    const totalCount = !includeTotal ? null
      : query.search && rows.length > 0 ? rows[0].total
      : rows.length === 0 && query.offset === 0 ? 0
      : (await db.select({ value: count() }).from(jobs).where(baseWhere))[0].value;
    return { jobs: await presentRows(rows.slice(0, query.limit), contextInput), totalCount, hasMore: totalCount === null ? rows.length > query.limit : query.offset + query.limit < totalCount };
  }

  const currentContext = contextInput === undefined ? await getCurrentMatchContext() : contextInput;
  const preferredMatchResults = matchResults;
  const preferredResultJoin = eq(matchResults.id, buildPreferredMatchResultId(currentContext));
  const effectiveScore = preferredMatchResults.score;
  const scoreConditions = [...conditions];
  if (query.minScore !== undefined) scoreConditions.push(gte(effectiveScore, query.minScore));
  if (query.maxScore !== undefined) scoreConditions.push(lte(effectiveScore, query.maxScore));
  if (requestedBands.length > 0) {
    const high = requestedBands.includes("high");
    const good = requestedBands.includes("good");
    scoreConditions.push(
      high && good
        ? gte(effectiveScore, 70)
        : high
          ? gte(effectiveScore, 85)
          : and(gte(effectiveScore, 70), lt(effectiveScore, 85))
    );
  }
  const where = scoreConditions.length > 0 ? and(...scoreConditions) : undefined;
  const scoreFiltered = query.minScore !== undefined || query.maxScore !== undefined || requestedBands.length > 0;
  const useWindowTotal = includeTotal && Boolean(query.search || scoreFiltered);
  // Sort a narrow ID page before loading job text and summary columns.
  // The default score ordering can scan the discovery index without reading
  // every description-bearing job row.
  const pageQuery = db.select({ id: jobs.id, match: MATCH_SUMMARY_SELECTION,
    total: useWindowTotal ? sql<number>`count(*) over ()` : sql<number>`0`,
  }).from(jobs).leftJoin(preferredMatchResults, preferredResultJoin);
  const sortable = query.sortBy === "companyName"
    ? pageQuery.innerJoin(companies, eq(jobs.companyId, companies.id)) : pageQuery;
  const page = await sortable.where(where).orderBy(...orderByFor(query, effectiveScore))
    .limit(fetchLimit).offset(query.offset);
  const rows = page.length ? await db.select(JOB_SUMMARY_SELECTION).from(jobs)
    .innerJoin(companies, eq(jobs.companyId, companies.id))
    .where(inArray(jobs.id, page.slice(0, query.limit).map((row) => row.id))) : [];
  const rowsById = new Map(rows.map((row) => [row.job.id, row]));
  const orderedRows = page.slice(0, query.limit).flatMap((row) => {
    const detail = rowsById.get(row.id);
    return detail ? [detail] : [];
  });
  const totalCount = !includeTotal ? null
    : useWindowTotal && page.length > 0 ? page[0].total
    : page.length === 0 && query.offset === 0 ? 0
    : (scoreFiltered
      ? await db.select({ value: count() }).from(jobs)
        .leftJoin(preferredMatchResults, preferredResultJoin).where(where)
      : await db.select({ value: count() }).from(jobs).where(baseWhere))[0].value;
  return { jobs: await presentRows(orderedRows, currentContext, new Map(page.map(({ id, match }) => [id, presentMatchSummary(match, currentContext)]))), totalCount, hasMore: totalCount === null ? page.length > query.limit : query.offset + query.limit < totalCount };
}

export async function getJob(id: number) {
  const [row] = await db
    .select({ job: JOB_DETAIL_SELECTION, company: {
      id: companies.id,
      name: companies.name,
      logoUrl: companies.logoUrl,
      platform: companies.platform,
    } })
    .from(jobs)
    .innerJoin(companies, eq(jobs.companyId, companies.id))
    .where(eq(jobs.id, id))
    .limit(1);
  if (!row) throw new NotFoundError("Job not found", "job_not_found");

  const presentations = await getMatchPresentations([row.job]);
  const presentation = presentations.get(row.job.id);
  if (!presentation) throw new Error(`Missing match presentation for job ${row.job.id}`);
  const intelligence = await getStoredJobIntelligence(id, presentation.matchResultId);
  return { ...row.job, company: row.company, ...presentation, ...intelligence };
}

export async function updateJob(id: number, input: JobUpdate) {
  const updateData: Record<string, unknown> = { updatedAt: new Date() };
  if (input.status) updateData.status = input.status;
  if (input.viewedAt) updateData.viewedAt = input.viewedAt;
  if (input.appliedAt) updateData.appliedAt = input.appliedAt;

  if (input.status === "archived") {
    updateData.archivedAt = new Date();
    updateData.archiveSource = "manual";
  } else if (input.status) {
    updateData.archivedAt = null;
    updateData.archiveSource = null;
  }
  if (input.status === "viewed" && !input.viewedAt) updateData.viewedAt = new Date();
  if (input.status === "applied" && !input.appliedAt) updateData.appliedAt = new Date();

  const [updated] = await db.update(jobs).set(updateData).where(eq(jobs.id, id)).returning();
  if (!updated) throw new NotFoundError("Job not found", "job_not_found");
  return updated;
}

export async function deleteJob(id: number): Promise<{ success: true }> {
  const deleted = await getLocalDataMaintenanceService().deleteJobs([id]);
  if (deleted === 0) throw new NotFoundError("Job not found", "job_not_found");
  return { success: true };
}

export async function getUnmatchedMatchStatus(days: number, sessionId?: string) {
  if (sessionId) {
    const session = await getAIWorkSession(sessionId);
    if (!session) throw new NotFoundError("Session not found", "session_not_found");
    return {
      sessionId: session.id, status: session.status, total: session.jobsTotal,
      completed: session.jobsCompleted, succeeded: session.jobsSucceeded,
      failed: session.jobsFailed, startedAt: session.startedAt, completedAt: session.completedAt,
    };
  }
  return { count: await getUnmatchedJobCount({ discoveredSince: new Date(Date.now() - days * DAY_MS) }), days };
}

export async function queueUnmatchedJobs(days: number) {
  const jobIds = await getUnmatchedJobIds({ discoveredSince: new Date(Date.now() - days * DAY_MS) });
  return jobIds.length === 0
    ? completeEmptyMatchSession({ triggerSource: "match_unmatched" })
    : queueMatchWork({ jobIds, triggerSource: "match_unmatched" });
}

export async function getJobStatusCounts(): Promise<Record<JobStatus, number>> {
  const counts = Object.fromEntries(JOB_STATUSES.map((status) => [status, 0])) as Record<JobStatus, number>;
  const rows = await db.select({ status: jobs.status, value: count() }).from(jobs).groupBy(jobs.status);
  for (const row of rows) counts[row.status] = row.value;
  return counts;
}
