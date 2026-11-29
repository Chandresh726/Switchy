import { z } from "zod";

import { PLATFORMS, type Platform } from "./platform";
import type { ScrapedJob } from "./job";

export type ScrapeOutcome = "success" | "partial" | "error";

export type ScraperErrorCode =
  | "invalid_url"
  | "board_not_found"
  | "rate_limited"
  | "network_error"
  | "parse_error"
  | "auth_required"
  | "browser_challenge"
  | "browser_error"
  | "csrf_error"
  | "timeout"
  | "cancelled"
  | "unknown";

export interface ScraperError {
  code: ScraperErrorCode;
  message: string;
  retryable: boolean;
  statusCode?: number;
  retryAfterMs?: number;
}

export function createScraperError(
  code: ScraperErrorCode,
  message: string,
  metadata: Pick<ScraperError, "statusCode" | "retryAfterMs"> = {}
): ScraperError {
  const retryable = ["rate_limited", "network_error", "timeout", "browser_error"].includes(code);
  return { code, message, retryable, ...metadata };
}

interface ScraperMetadata {
  detectedBoardToken?: string;
  platform: Platform;
  durationMs: number;
  jobsFiltered?: number;
}

export interface EarlyFilterStats {
  total: number;
  country?: number;
  city?: number;
  title?: number;
}

interface ScraperResultBase<T extends ScrapedJob> {
  jobs: T[];
  /** Listing metadata, independent of filtering and detail-download success. */
  listingJobs?: ScrapedJob[];
  metadata?: ScraperMetadata;
  detectedBoardToken?: string;
  earlyFiltered?: EarlyFilterStats;
  /**
   * Board-advertised total, when the platform exposes one. The pipeline uses
   * it to distinguish exact listings (safe for stale archival) from
   * tolerance-completed ones (archival skipped: the gap may still be open).
   * Absent means "unknown", which preserves legacy archival behavior.
   */
  advertisedTotal?: number | null;
  /** Canonical source query identity used to isolate archival membership. */
  listingScopeKey?: string;
}

type ListingContract =
  | {
      listingCompleteness: "complete";
      openExternalIds: string[];
    }
  | {
      listingCompleteness: "partial" | "unknown";
      openExternalIds?: string[];
    };

interface ScraperNonErrorResult<T extends ScrapedJob> extends ScraperResultBase<T> {
  totalListings: number;
}

type ScraperSuccessResult<T extends ScrapedJob = ScrapedJob> =
  ScraperNonErrorResult<T> & ListingContract & {
  outcome: "success";
  error?: never;
  /**
   * Tolerated gaps (see the listing-completeness helper) travel as warnings
   * on success so they stay visible without failing the board.
   */
  issues?: ScraperError[];
};

type ScraperPartialResult<T extends ScrapedJob = ScrapedJob> =
  ScraperNonErrorResult<T> & ListingContract & {
  outcome: "partial";
  issues?: ScraperError[];
  error?: never;
};

export interface ScraperErrorResult extends ScraperResultBase<never> {
  outcome: "error";
  jobs: [];
  listingCompleteness: "unknown";
  openExternalIds?: never;
  error: ScraperError;
}

export type ScraperResult<T extends ScrapedJob = ScrapedJob> =
  | ScraperSuccessResult<T>
  | ScraperPartialResult<T>
  | ScraperErrorResult;

export function createScraperFailure(
  code: ScraperErrorCode,
  message: string,
  metadata: Pick<ScraperError, "statusCode" | "retryAfterMs"> = {}
): ScraperErrorResult {
  return {
    outcome: "error",
    jobs: [],
    listingCompleteness: "unknown",
    error: createScraperError(code, message, metadata),
  };
}

const ScrapeMetricsSchema = z.object({
  readyQueueMs: z.number().nonnegative(),
  executionWaitMs: z.number().nonnegative(),
  platformLockWaitMs: z.number().nonnegative(),
  hostSlotWaitMs: z.number().nonnegative(),
  httpRequests: z.number().nonnegative(),
  httpSuccesses: z.number().nonnegative().default(0),
  httpMs: z.number().nonnegative(),
  pacingWaitMs: z.number().nonnegative(),
  retryWaitMs: z.number().nonnegative(),
  retries: z.number().nonnegative(),
  rateLimits: z.number().nonnegative(),
  cooldownBlocks: z.number().nonnegative(),
  priorityDetailsSelected: z.number().nonnegative(),
  maintenanceDetailsSelected: z.number().nonnegative(),
});
export type ScrapeMetrics = z.infer<typeof ScrapeMetricsSchema>;

export const FetchResultSchema = z.object({
  companyId: z.number(),
  companyName: z.string(),
  success: z.boolean(),
  outcome: z.enum(["success", "partial", "error"]),
  skipped: z.boolean().optional(),
  skippedReason: z.string().optional(),
  jobsFound: z.number(),
  jobsAdded: z.number(),
  jobsUpdated: z.number(),
  jobsFiltered: z.number(),
  jobsArchived: z.number(),
  platform: z.enum(PLATFORMS).nullable(),
  error: z.string().optional(),
  retryable: z.boolean().optional(),
  retryAfterMs: z.number().optional(),
  warnings: z.array(z.string()).optional(),
  duration: z.number(),
  logId: z.number().optional(),
  metrics: ScrapeMetricsSchema.optional(),
  /** Set when a concurrent session already scraped this company after it was requested. */
  reusedFromSessionId: z.string().optional(),
});

export type FetchResult = z.infer<typeof FetchResultSchema>;

export interface BatchFetchResult {
  sessionId: string;
  results: FetchResult[];
  summary: {
    totalCompanies: number;
    successfulCompanies: number;
    partialCompanies: number;
    skippedCompanies: number;
    failedCompanies: number;
    cancelledCompanies: number;
    /** Companies satisfied by a concurrent session's scrape instead of a new fetch. */
    reusedCompanies: number;
    totalJobsFound: number;
    totalJobsAdded: number;
    totalJobsFiltered: number;
    totalJobsArchived: number;
    totalDuration: number;
  };
}

export type DeduplicationMatchReason = "externalId" | "url" | "titleSimilarity";

export interface DeduplicationResult {
  isNew: boolean;
  existingJobId?: number;
  similarity: number;
  matchReason?: DeduplicationMatchReason;
}

export interface BatchDeduplicationResult {
  newJobs: ScrapedJob[];
  duplicates: Array<{
    job: ScrapedJob;
    existingJobId: number;
    similarity: number;
    matchReason: DeduplicationMatchReason;
  }>;
}
