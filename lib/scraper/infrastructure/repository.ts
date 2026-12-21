import { and, eq, inArray, sql } from "drizzle-orm";

import { buildJobFingerprintFromRecord } from "@/lib/ai/artifacts/fingerprints";
import { createAIWorkRecords } from "@/lib/ai/work-items/contracts";
import { db } from "@/lib/db";
import { chunkSqliteParameters } from "@/lib/db/sqlite-utils";
import {
  aiWorkItems,
  companies,
  jobs,
  matchSessionJobs,
  matchSessions,
  scrapeSessions,
  scrapingLogs,
  settings,
  type Job,
} from "@/lib/db/schema";
import { normalizeJobLocations } from "@/lib/jobs/locations";

import type {
  IScraperRepository,
  ExistingJob,
  SessionProgressUpdate,
  ScrapingLogCreate,
  PersistScrapeResultInput,
  PersistScrapeResultOutput,
} from "./types";

const SQLITE_INSERT_CHUNK_SIZE = 50;

function buildArchivedIdentityUrl(url: string, jobId: number): string {
  try {
    const archivedUrl = new URL(url);
    archivedUrl.hash = `switchy-archived-${jobId}`;
    return archivedUrl.toString();
  } catch {
    return `${url}#switchy-archived-${jobId}`;
  }
}

function buildScrapedJobFingerprint(job: {
  title: string;
  description?: string | null;
  location?: string | null;
  locationType?: string | null;
  seniorityLevel?: string | null;
  department?: string | null;
  employmentType?: string | null;
  salary?: string | null;
}): string | null {
  try {
    return buildJobFingerprintFromRecord({
      title: job.title,
      description: job.description ?? null,
      location: job.location ?? null,
      locationType: job.locationType ?? null,
      seniorityLevel: job.seniorityLevel ?? null,
      department: job.department ?? null,
      employmentType: job.employmentType ?? null,
      salary: job.salary ?? null,
    });
  } catch {
    return null;
  }
}

const JS_TRIM_WHITESPACE_CHARS = [
  "\t", "\n", "\v", "\f", "\r", " ",
  "\u00A0", "\u1680",
  "\u2000", "\u2001", "\u2002", "\u2003", "\u2004", "\u2005",
  "\u2006", "\u2007", "\u2008", "\u2009", "\u200A",
  "\u2028", "\u2029", "\u202F", "\u205F", "\u3000", "\uFEFF",
].join("");

export class DrizzleScraperRepository implements IScraperRepository {
  constructor(private readonly database: typeof db = db) {}

  async getCompany(id: number) {
    const [company] = await this.database
      .select()
      .from(companies)
      .where(eq(companies.id, id));
    return company ?? null;
  }

  async getActiveCompanies() {
    return this.database
      .select()
      .from(companies)
      .where(eq(companies.isActive, true));
  }

  async getExistingJobs(companyId: number): Promise<ExistingJob[]> {
    const rows = await this.database
      .select({
        id: jobs.id,
        externalId: jobs.externalId,
        title: jobs.title,
        url: jobs.url,
        location: jobs.location,
        status: jobs.status,
        hasDescription: sql<number>`case when ${jobs.description} is not null and trim(${jobs.description}, ${JS_TRIM_WHITESPACE_CHARS}) <> '' then 1 else 0 end`,
        descriptionFormat: jobs.descriptionFormat,
        locationType: jobs.locationType,
        department: jobs.department,
        salary: jobs.salary,
        employmentType: jobs.employmentType,
        seniorityLevel: jobs.seniorityLevel,
        postedDate: jobs.postedDate,
        sourceUpdatedAt: jobs.sourceUpdatedAt,
        sourceLocations: jobs.sourceLocations,
        lastSeenAt: jobs.lastSeenAt,
        detailsFetchedAt: jobs.detailsFetchedAt,
        descriptionQuality: jobs.descriptionQuality,
      })
      .from(jobs)
      .where(eq(jobs.companyId, companyId));
    return rows.map((row) => ({ ...row, hasDescription: Boolean(row.hasDescription) }));
  }

  async getSetting(key: string): Promise<string | null> {
    const [setting] = await this.database
      .select()
      .from(settings)
      .where(eq(settings.key, key));
    return setting?.value ?? null;
  }

  async persistScrapeResult(
    input: PersistScrapeResultInput
  ): Promise<PersistScrapeResultOutput> {
    return this.database.transaction((tx) => {
      const writeStartedAt = new Date();
      const activeSession = tx
        .select({ status: scrapeSessions.status })
        .from(scrapeSessions)
        .where(eq(scrapeSessions.id, input.log.sessionId))
        .limit(1)
        .get();
      if (activeSession?.status !== "in_progress") {
        throw new Error(`Scrape session ${input.log.sessionId} is no longer active.`);
      }
      const openExternalIds = new Set(input.openExternalIds);
      const currentJobs = tx
        .select({
          id: jobs.id,
          externalId: jobs.externalId,
          url: jobs.url,
          status: jobs.status,
          archiveSource: jobs.archiveSource,

        })
        .from(jobs)
        .where(eq(jobs.companyId, input.companyId))
        .all();
      // Only update candidates need full descriptions inside the transaction.
      const currentJobsById = new Map<number, Job>();
      const updateIds = [...new Set(input.existingJobUpdates.map((update) => update.existingJobId))];
      for (const ids of chunkSqliteParameters(updateIds)) {
        const rows = tx.select().from(jobs)
          .where(and(eq(jobs.companyId, input.companyId), inArray(jobs.id, ids))).all();
        for (const row of rows) currentJobsById.set(row.id, row);
      }
      const currentJobsByUrl = new Map(currentJobs.map((job) => [job.url, job]));

      const seenJobIds = currentJobs.filter((job) => job.externalId && openExternalIds.has(job.externalId)).map((job) => job.id);
      for (const ids of chunkSqliteParameters(seenJobIds)) {
        tx.update(jobs).set({ lastSeenAt: writeStartedAt })
          .where(and(eq(jobs.companyId, input.companyId), inArray(jobs.id, ids))).run();
      }

      const jobIdsToReopen = currentJobs
        .filter(
          (job) =>
            job.status === "archived" &&
            job.archiveSource === "scraper" &&
            Boolean(job.externalId && openExternalIds.has(job.externalId))
        )
        .map((job) => job.id);
      const reopenedJobIds = new Set(jobIdsToReopen);
      const listedJobIds = new Set(seenJobIds);
      const statusesToArchive = new Set(input.statusesToArchive);
      const archiveCandidates = input.archiveCandidateExternalIds
        ? new Set(input.archiveCandidateExternalIds) : undefined;
      const jobIdsToArchive = input.archiveMissing
        ? currentJobs
            .filter((job) => {
              if (!job.externalId) return false;
              return (
                statusesToArchive.has(job.status) &&
                (!archiveCandidates || archiveCandidates.has(job.externalId)) &&
                !openExternalIds.has(job.externalId)
              );
            })
            .map((job) => job.id)
        : [];

      for (const jobIdChunk of chunkSqliteParameters(jobIdsToReopen)) {
        tx.update(jobs)
          .set({
            status: "new",
            archivedAt: null,
            archiveSource: null,
            updatedAt: writeStartedAt,
          })
          .where(
            and(
              eq(jobs.companyId, input.companyId),
              eq(jobs.status, "archived"),
              eq(jobs.archiveSource, "scraper"),
              inArray(jobs.id, jobIdChunk)
            )
          )
          .run();
      }

      let jobsArchived = 0;
      for (const jobIdChunk of chunkSqliteParameters(jobIdsToArchive)) {
        jobsArchived += tx
          .update(jobs)
          .set({
            status: "archived",
            archivedAt: writeStartedAt,
            archiveSource: "scraper",
            updatedAt: writeStartedAt,
          })
          .where(
            and(
              eq(jobs.companyId, input.companyId),
              inArray(jobs.id, jobIdChunk),
              inArray(jobs.status, input.statusesToArchive)
            )
          )
          .returning({ id: jobs.id })
          .all().length;
      }

      const updatedMatchableIds = new Set<number>();
      let jobsUpdated = 0;
      const persistenceWarnings: string[] = [];
      for (const { existingJobId, job, detailsFetchedAt } of input.existingJobUpdates) {
        const existingJob = currentJobsById.get(existingJobId);
        if (!existingJob) continue;
        const incoming = { ...job, description: job.description?.trim() ? job.description : undefined };
        const mergedJob = { ...existingJob, ...Object.fromEntries(Object.entries(incoming).filter(([, value]) => value !== undefined)) };
        const fingerprint = buildScrapedJobFingerprint(mergedJob);
        const previousFingerprint = buildScrapedJobFingerprint(existingJob);
        const urlOwner = currentJobsByUrl.get(job.url);
        if (existingJob && urlOwner && urlOwner.id !== existingJobId) {
          if (
            urlOwner.status !== "archived" ||
            (urlOwner.archiveSource !== "scraper" && urlOwner.archiveSource !== "stale") ||
            listedJobIds.has(urlOwner.id)
          ) {
            // A single unresolvable URL collision must not discard the whole
            // company's fetch. Skip this hydration candidate and record a
            // warning so the collision stays visible in the scraping log.
            const collisionReason = listedJobIds.has(urlOwner.id)
              ? "which is still listed in this run"
              : urlOwner.status !== "archived"
                ? "which is active"
                : `which is archived (archiveSource=${urlOwner.archiveSource ?? "unknown"})`;
            persistenceWarnings.push(
              `Skipped hydration for job ${existingJobId}: URL owned by job ${urlOwner.id} ${collisionReason}.`
            );
            continue;
          }

          const archivedIdentityUrl = buildArchivedIdentityUrl(urlOwner.url, urlOwner.id);
          tx.update(jobs)
            .set({ url: archivedIdentityUrl, updatedAt: writeStartedAt })
            .where(and(eq(jobs.id, urlOwner.id), eq(jobs.companyId, input.companyId)))
            .run();
          currentJobsByUrl.delete(urlOwner.url);
          currentJobsByUrl.set(archivedIdentityUrl, {
            ...urlOwner,
            url: archivedIdentityUrl,
          });
        }

        const fingerprintChanged = fingerprint !== previousFingerprint;
        const locationsChanged = job.locations !== undefined &&
          JSON.stringify(normalizeJobLocations(existingJob.location, existingJob.sourceLocations).sort()) !==
          JSON.stringify(normalizeJobLocations(mergedJob.location, job.locations).sort());
        const listingChanged = fingerprintChanged || locationsChanged;
        const contentChanged = listingChanged || job.url !== existingJob.url ||
          (job.postedDate !== undefined && job.postedDate.getTime() !== existingJob.postedDate?.getTime()) ||
          (job.sourceUpdatedAt !== undefined && job.sourceUpdatedAt.getTime() !== existingJob.sourceUpdatedAt?.getTime()) ||
          (job.descriptionFormat !== undefined && job.descriptionFormat !== existingJob.descriptionFormat) ||
          (job.locations !== undefined && JSON.stringify(job.locations) !== JSON.stringify(existingJob.sourceLocations));
        const nextDescriptionQuality = job.description?.trim() ? job.descriptionQuality ?? "full" : undefined;
        const nextDetailsFetchedAt =
          detailsFetchedAt ??
          (job.description?.trim() && job.descriptionQuality !== "teaser" &&
            (contentChanged || existingJob.detailsFetchedAt === null)
            ? writeStartedAt
            : undefined);
        const aiFingerprintChanged = fingerprint !== existingJob.aiFingerprint;
        const descriptionQualityChanged =
          nextDescriptionQuality !== undefined && nextDescriptionQuality !== existingJob.descriptionQuality;
        const detailsFetchedAtChanged =
          nextDetailsFetchedAt !== undefined &&
          nextDetailsFetchedAt.getTime() !== existingJob.detailsFetchedAt?.getTime();
        const needsWrite =
          contentChanged || aiFingerprintChanged || descriptionQualityChanged || detailsFetchedAtChanged;
        if (needsWrite) {
          const affected = tx
            .update(jobs)
            .set({
              title: job.title,
              url: job.url,
              location: job.location,
              locationType: job.locationType,
              department: job.department,
              description: job.description?.trim() ? job.description : undefined,
              descriptionFormat: job.description?.trim() ? job.descriptionFormat : undefined,
              salary: job.salary,
              employmentType: job.employmentType,
              seniorityLevel: job.seniorityLevel,
              aiFingerprint: fingerprint,
              postedDate: job.postedDate,
              sourceUpdatedAt: job.sourceUpdatedAt,
              sourceLocations: job.locations,
              descriptionQuality: nextDescriptionQuality,
              detailsFetchedAt: nextDetailsFetchedAt,
              listingUpdatedAt: listingChanged ? writeStartedAt : undefined,
              updatedAt: contentChanged ? writeStartedAt : undefined,
            })
            .where(and(eq(jobs.id, existingJobId), eq(jobs.companyId, input.companyId)))
            .returning({ id: jobs.id })
            .all().length;
          if (contentChanged) jobsUpdated += affected;
          if (existingJob.url !== job.url) {
            currentJobsByUrl.delete(existingJob.url);
            currentJobsByUrl.set(job.url, { ...existingJob, url: job.url });
          }
        }
        if (fingerprintChanged && mergedJob.description?.trim() && job.descriptionQuality !== "teaser" &&
            (["new", "viewed", "interested", "rejected"].includes(existingJob.status) || reopenedJobIds.has(existingJobId))) {
          updatedMatchableIds.add(existingJobId);
        }
      }

      const insertedJobs: Array<{ id: number; description: string | null; descriptionQuality: "full" | "teaser" | null }> = [];
      for (const jobsToInsert of chunkSqliteParameters(
        input.jobsToInsert,
        SQLITE_INSERT_CHUNK_SIZE
      )) {
        insertedJobs.push(
          ...tx
            .insert(jobs)
            .values(
              jobsToInsert.map((job) => ({
                ...job,
                lastSeenAt: writeStartedAt,
                detailsFetchedAt: job.detailsFetchedAt ?? (job.description?.trim() && job.descriptionQuality !== "teaser" ? writeStartedAt : undefined),
                descriptionQuality: job.description?.trim() ? job.descriptionQuality ?? "full" : undefined,
                companyId: input.companyId,
                aiFingerprint: buildScrapedJobFingerprint(job),
              }))
            )
            .onConflictDoNothing()
            .returning({ id: jobs.id, description: jobs.description, descriptionQuality: jobs.descriptionQuality })
            .all()
        );
      }
      const insertedJobIds = insertedJobs.map((job) => job.id);
      // onConflictDoNothing silently drops rows racing an existing
      // (company, externalId/URL) pair. Warn on the delta so an undercount
      // of jobsAdded stays explainable in the scraping log.
      const skippedInserts = input.jobsToInsert.length - insertedJobIds.length;
      if (skippedInserts > 0) {
        persistenceWarnings.push(
          `Skipped ${skippedInserts} insert${skippedInserts === 1 ? "" : "s"} conflicting with existing jobs.`
        );
      }
      const matchableJobIds = input.enableMatching
        ? [...updatedMatchableIds, ...insertedJobs
            .filter(
              (job) =>
                typeof job.description === "string" && job.description.trim().length > 0 && job.descriptionQuality !== "teaser"
            )
            .map((job) => job.id)]
        : [];

      const completedAt = new Date();
      const logErrorMessage = [input.log.errorMessage, ...persistenceWarnings]
        .map((message) => message?.trim())
        .filter((message): message is string => Boolean(message))
        .join("; ");
      const insertedLog = tx
        .insert(scrapingLogs)
        .values({
          ...input.log,
          companyId: input.companyId,
          jobsAdded: insertedJobIds.length,
          jobsUpdated,
          jobsArchived,
          errorMessage: logErrorMessage.length > 0 ? logErrorMessage : undefined,
          matcherStatus: matchableJobIds.length > 0 ? "pending" : null,
          matcherJobsTotal: matchableJobIds.length > 0 ? matchableJobIds.length : null,
          matcherJobsCompleted: 0,
          startedAt: new Date(input.startedAtMs),
          duration: Math.max(0, completedAt.getTime() - input.startedAtMs),
          persistenceDuration: Math.max(
            0,
            completedAt.getTime() -
              (input.persistenceStartedAtMs ?? input.startedAtMs)
          ),
          completedAt,
        })
        .returning({ id: scrapingLogs.id })
        .get();
      if (!insertedLog) throw new Error("Failed to persist scrape audit log.");

      tx.update(companies)
        .set({
          lastScrapedAt: completedAt,
          updatedAt: completedAt,
          ...(input.companyBoardToken ? { boardToken: input.companyBoardToken } : {}),
        })
        .where(eq(companies.id, input.companyId))
        .run();

      const matchOutboxId = matchableJobIds.length > 0 ? crypto.randomUUID() : null;
      if (matchOutboxId) {
        const matchWork = createAIWorkRecords({
          id: matchOutboxId,
          scrapingLogId: insertedLog.id,
          companyId: input.companyId,
          jobIds: matchableJobIds,
          triggerSource: "auto_match",
          now: completedAt,
        });
        tx.insert(matchSessions).values(matchWork.session).run();
        tx.insert(aiWorkItems).values(matchWork.workItem).run();
        for (const jobIdChunk of chunkSqliteParameters(matchableJobIds, SQLITE_INSERT_CHUNK_SIZE)) {
          tx.insert(matchSessionJobs).values(jobIdChunk.map((jobId) => ({
            sessionId: matchOutboxId,
            jobId,
            createdAt: completedAt,
            updatedAt: completedAt,
          }))).run();
        }
      }

      return {
        insertedJobIds,
        matchableJobIds,
        jobsAdded: insertedJobIds.length,
        jobsUpdated,
        jobsArchived,
        logId: insertedLog.id,
        matchOutboxId,
        warnings: persistenceWarnings,
      };
    }, { behavior: "immediate" });
  }

  async stopSession(id: string): Promise<boolean> {
    const updated = await this.database
      .update(scrapeSessions)
      .set({
        status: "failed",
        completedAt: new Date(),
      })
      .where(and(eq(scrapeSessions.id, id), eq(scrapeSessions.status, "in_progress")))
      .returning({ id: scrapeSessions.id });

    return updated.length > 0;
  }

  async updateSessionProgress(id: string, progress: SessionProgressUpdate): Promise<void> {
    await this.database
      .update(scrapeSessions)
      .set({
        companiesCompleted: progress.companiesCompleted,
        totalJobsFound: progress.totalJobsFound,
        totalJobsAdded: progress.totalJobsAdded,
        totalJobsFiltered: progress.totalJobsFiltered,
        totalJobsArchived: progress.totalJobsArchived,
      })
      .where(and(eq(scrapeSessions.id, id), eq(scrapeSessions.status, "in_progress")));
  }

  async completeSession(id: string, status: "completed" | "partial" | "failed"): Promise<void> {
    await this.database
      .update(scrapeSessions)
      .set({
        status,
        completedAt: new Date(),
      })
      .where(and(eq(scrapeSessions.id, id), eq(scrapeSessions.status, "in_progress")));
  }

  async createScrapingLog(log: ScrapingLogCreate): Promise<number> {
    const [inserted] = await this.database
      .insert(scrapingLogs)
      .values({
        companyId: log.companyId,
        sessionId: log.sessionId,
        triggerSource: log.triggerSource,
        platform: log.platform,
        status: log.status,
        jobsFound: log.jobsFound,
        jobsAdded: log.jobsAdded,
        jobsUpdated: log.jobsUpdated,
        jobsFiltered: log.jobsFiltered,
        jobsArchived: log.jobsArchived,
        errorMessage: log.errorMessage,
        duration: log.duration,
        fetchDuration: log.fetchDuration,
        processingDuration: log.processingDuration,
        persistenceDuration: log.persistenceDuration,
        completedAt: log.completedAt,
        matcherStatus: log.matcherStatus,
        matcherJobsTotal: log.matcherJobsTotal,
        matcherJobsCompleted: log.matcherJobsCompleted ?? 0,
      })
      .returning({ id: scrapingLogs.id });
    
    return inserted?.id ?? 0;
  }

}
