import {
  abortableDelay,
  throwIfScrapeAborted,
} from "@/lib/scraper/infrastructure/cancellation";
import { HttpError } from "@/lib/scraper/infrastructure/http-client";
import {
  createScraperError,
  parseExternalItems,
  parseExternalPayload,
  type ScrapedJob,
  type ScrapeOptions,
  type ScraperResult,
} from "@/lib/scraper/types";

import {
  isDetailFailuresTolerable,
  resolveListingCompleteness,
} from "./completeness";
import {
  hydrateDetailsInBatches,
  isDeferrableHttpError,
  throwIfRateLimitedOrChallengedResponse,
} from "./detail-hydrator";
import { selectListingsForHydration } from "./listing-selection";
import {
  createOracleDetailUrl,
  OracleDetailPayloadSchema,
  OracleListingPayloadSchema,
  OracleListingSchema,
  type OracleDetailRecord,
  type OracleListingRecord,
} from "./oracle-api";
import type { ListingQueryOptimizer } from "./query-optimizer";

interface OracleListingPage<T> {
  ok: true;
  offset: number;
  limit: number;
  totalJobs: number;
  listings: T[];
  invalidListings: number;
}
interface OracleFailedPage {
  ok: false;
  offset: number;
  status?: number;
  error?: unknown;
}
export type OracleListingPageResult<T> = OracleListingPage<T> | OracleFailedPage;

async function fetchOracleListingPages<T extends { id: string }>(options: {
  fetchPage: (offset: number) => Promise<OracleListingPageResult<T>>;
  maxPages: number;
  overlapRatio: number;
}) {
  const first = await options.fetchPage(0);
  if (!first.ok) return { listings: [] as T[], advertisedTotal: 0, failedOffsets: [first],
    invalidListings: 0, truncated: false, isComplete: false };
  const overlap = first.limit >= 50 ? Math.min(20, Math.ceil(first.limit * options.overlapRatio)) : 0;
  const stride = Math.max(1, first.limit - overlap);
  const required = first.totalJobs <= first.limit ? 1 : 1 + Math.ceil((first.totalJobs - first.limit) / stride);
  const pages = await Promise.all(Array.from({ length: Math.max(0, Math.min(required, options.maxPages) - 1) },
    (_, index) => options.fetchPage(first.offset + (index + 1) * stride)));
  const successes = [first, ...pages.filter((page): page is OracleListingPage<T> => page.ok)]
    .sort((a, b) => a.offset - b.offset);
  const failedOffsets = pages.filter((page): page is OracleFailedPage => !page.ok);
  const listings = [...new Map(successes.flatMap((page) => page.listings).map((job) => [job.id, job])).values()];
  const advertisedTotal = Math.max(...successes.map((page) => page.totalJobs));
  const last = successes.at(-1)!;
  const truncated = required > options.maxPages ||
    (failedOffsets.length === 0 && last.offset + last.limit < advertisedTotal);
  const { isComplete } = resolveListingCompleteness(new Set(listings.map((job) => job.id)).size, advertisedTotal);
  return { listings, advertisedTotal, failedOffsets, truncated,
    invalidListings: successes.reduce((count, page) => count + page.invalidListings, 0),
    isComplete: failedOffsets.length === 0 && !truncated && isComplete };
}

export interface OracleQueryFilters {
  location?: string;
  selectedWorkplaceTypesFacet?: string;
}

export async function fetchOptimizedOracleListings<T extends { id: string; location?: string }>(options: {
  platform: "oracle" | "uber";
  source: string;
  board: string;
  country?: string;
  queries?: ListingQueryOptimizer;
  fetchPage: (offset: number, filters?: OracleQueryFilters) => Promise<OracleListingPageResult<T>>;
  maxPages: number;
  overlapRatio: number;
}) {
  const fetch = (filters?: OracleQueryFilters) => fetchOracleListingPages({
    ...options, fetchPage: (offset) => options.fetchPage(offset, filters),
  });
  const baseline = async () => {
    const value = await fetch();
    return { value, items: value.listings, complete: value.isComplete, advertisedTotal: value.advertisedTotal };
  };
  if (!options.queries || !options.country || /[,;=]/.test(options.country) || new URL(options.source).search) {
    return { ...(await baseline()).value, listingScopeKey: undefined };
  }
  const result = await options.queries.fetch({
    platform: options.platform, source: options.source, board: options.board, country: options.country,
    minimumItems: 201, candidateKey: { remote: "ORA_REMOTE", version: 1 }, baseline,
    candidate: async () => {
      // Country-qualified and unrestricted remote jobs remain separate queries.
      const pages = await Promise.all([
        fetch({ location: options.country }),
        fetch({ selectedWorkplaceTypesFacet: "ORA_REMOTE" }),
      ]);
      const listings = [...new Map(pages.flatMap((page) => page.listings).map((job) => [job.id, job])).values()];
      const complete = pages.every((page) => page.isComplete &&
        new Set(page.listings.map((job) => job.id)).size >= page.advertisedTotal);
      const value = {
        listings, advertisedTotal: complete ? listings.length : pages.reduce((sum, page) => sum + page.advertisedTotal, 0),
        failedOffsets: pages.flatMap((page) => page.failedOffsets),
        invalidListings: pages.reduce((sum, page) => sum + page.invalidListings, 0),
        truncated: pages.some((page) => page.truncated), isComplete: complete,
      };
      return { value, items: listings, complete, advertisedTotal: value.advertisedTotal };
    },
    getId: (job) => job.id, toFilterable: (job) => job,
  });
  return { ...result.value, listingScopeKey: result.listingScopeKey };
}

export function createOracleListingUrl(origin: string, site: string, limit: number, offset: number, filters: OracleQueryFilters = {}): string {
  const url = new URL("/hcmRestApi/resources/latest/recruitingCEJobRequisitions", origin);
  url.searchParams.set("onlyData", "true");
  url.searchParams.set("expand", "requisitionList.workLocation,requisitionList.otherWorkLocations,requisitionList.secondaryLocations");
  url.searchParams.set("finder", `findReqs;${[
    `siteNumber=${site}`,
    "facetsList=WORK_LOCATIONS;WORKPLACE_TYPES;TITLES;CATEGORIES;ORGANIZATIONS;POSTING_DATES;FLEX_FIELDS;LOCATIONS",
    `limit=${Math.min(200, Math.max(1, Math.floor(limit)))}`, `offset=${offset}`, "sortBy=POSTING_DATES_DESC",
    ...Object.entries(filters).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}=${value}`),
  ].join(",")}`);
  return url.toString();
}

export async function fetchOracleListingPage<T>(options: {
  label: string;
  url: string;
  offset: number;
  fetchResponse: (url: string) => Promise<Response>;
  mapListing: (listing: OracleListingRecord) => T;
}): Promise<OracleListingPageResult<T>> {
  try {
    const response = await options.fetchResponse(options.url);
    if (response.status === 429) {
      throw new HttpError(
        response.status,
        `${options.label} listings were throttled`,
        response.url,
        response.headers
      );
    }
    if (!response.ok) return { ok: false, offset: options.offset, status: response.status };
    const payload = parseExternalPayload(
      OracleListingPayloadSchema,
      await response.json(),
      `${options.label} listings at offset ${options.offset}`
    );
    const page = payload.items[0];
    if (!page) {
      return {
        ok: false,
        offset: options.offset,
        error: new TypeError(`${options.label} API returned no listing page.`),
      };
    }
    const parsed = parseExternalItems(
      OracleListingSchema,
      page.requisitionList,
      `${options.label} listings at offset ${options.offset}`
    );
    return {
      ok: true,
      offset: page.Offset,
      limit: page.requisitionList.length > 0 && page.TotalJobsCount > page.Limit
        ? Math.min(page.Limit, 200, Math.max(1, page.requisitionList.length))
        : Math.min(page.Limit, 200),
      totalJobs: page.TotalJobsCount,
      listings: parsed.items.map(options.mapListing),
      invalidListings: parsed.invalidCount,
    };
  } catch (error) {
    throwIfScrapeAborted(error);
    if (error instanceof HttpError && (error.status === 429 || error.isBrowserChallenge)) throw error;
    return { ok: false, offset: options.offset, error };
  }
}

function createOracleListingIssue(options: {
  label: string;
  advertisedTotal: number;
  failedOffsets: OracleFailedPage[];
  invalidListings: number;
  truncated: boolean;
  maxPages: number;
  fetched: number;
}) {
  const details = [
    options.failedOffsets.length > 0
      ? `failed offsets: ${options.failedOffsets
          .map((failure) =>
            failure.status ? `${failure.offset} (HTTP ${failure.status})` : failure.offset
          )
          .join(", ")}`
      : null,
    options.invalidListings > 0
      ? `${options.invalidListings} invalid listing${options.invalidListings === 1 ? "" : "s"}`
      : null,
    options.truncated ? `truncated at ${options.maxPages} pages` : null,
    options.fetched < options.advertisedTotal
      ? `received ${options.fetched} of ${options.advertisedTotal} advertised jobs`
      : null,
  ].filter((detail): detail is string => detail !== null);
  return createScraperError(
    "network_error",
    `${options.label} listings were only partially fetched (${details.join("; ") || "unknown API pagination failure"}).`
  );
}

export interface OracleHydratedJob {
  job: ScrapedJob;
  failed: boolean;
}

export interface OracleListingFetchResult<T> {
  listings: T[];
  advertisedTotal: number;
  failedOffsets: OracleFailedPage[];
  truncated: boolean;
  invalidListings: number;
  isComplete: boolean;
  listingScopeKey?: string;
}

export async function hydrateOracleJobDetail(options: {
  label: string;
  apiOrigin: string;
  siteNumber: string;
  listingId: string;
  fallback: ScrapedJob;
  fetchResponse: (url: string) => Promise<Response>;
  mapDetail: (detail: OracleDetailRecord, fallback: ScrapedJob) => OracleHydratedJob;
  retryDelayMs?: number;
}): Promise<OracleHydratedJob> {
  const attempt = async (): Promise<OracleHydratedJob> => {
    try {
      const detailUrl = createOracleDetailUrl(options.apiOrigin, options.siteNumber, options.listingId);
      const response = await options.fetchResponse(detailUrl);
      if (!response.ok) {
        throwIfRateLimitedOrChallengedResponse(
          response,
          detailUrl,
          `${options.label} job detail request was rate limited`
        );
        return { job: options.fallback, failed: true };
      }
      const payload = parseExternalPayload(
        OracleDetailPayloadSchema,
        await response.json(),
        `${options.label} job detail ${options.listingId}`
      );
      const detail = payload.items[0];
      if (!detail) return { job: options.fallback, failed: true };
      return options.mapDetail(detail, options.fallback);
    } catch (error) {
      throwIfScrapeAborted(error);
      if (isDeferrableHttpError(error)) throw error;
      return { job: options.fallback, failed: true };
    }
  };
  const first = await attempt();
  if (!first.failed || options.retryDelayMs === undefined) return first;
  await abortableDelay(options.retryDelayMs);
  return attempt();
}

export async function runOraclePlatformScrape<
  TListing extends { id: string; title: string; location?: string; country?: string }
>(options: {
  label: "Oracle" | "Uber";
  detailFailurePrefix: string;
  listingResult: OracleListingFetchResult<TListing>;
  scrapeOptions?: ScrapeOptions;
  maxListingPages: number;
  detailBatchSize: number;
  detailDelayMs: number;
  detectedBoardToken?: string;
  getExternalId: (listing: TListing) => string;
  mapListingToJob: (listing: TListing) => ScrapedJob;
  hydrateListing: (listing: TListing) => Promise<OracleHydratedJob>;
  onEmptyHttpFailure: (status: number) => ScraperResult;
  onEmptyUnknownFailure: (error: unknown) => ScraperResult;
  onEmptyParseFailure: () => ScraperResult;
}): Promise<ScraperResult> {
  const { listingResult, detectedBoardToken } = options;
  const listingScopeKey = listingResult.listingScopeKey;
  const boardTokenField = detectedBoardToken !== undefined ? { detectedBoardToken } : {};
  if (listingResult.listings.length === 0) {
    const firstFailure = listingResult.failedOffsets[0];
    if (firstFailure?.status) return options.onEmptyHttpFailure(firstFailure.status);
    if (firstFailure?.error) return options.onEmptyUnknownFailure(firstFailure.error);
    if (listingResult.advertisedTotal === 0 && listingResult.isComplete) {
      return {
        outcome: "success",
        jobs: [],
        totalListings: 0,
        advertisedTotal: listingResult.advertisedTotal,
        openExternalIds: [],
        listingScopeKey,
        listingCompleteness: "complete",
        ...boardTokenField,
      };
    }
    return options.onEmptyParseFailure();
  }

  const listings = listingResult.listings;
  const openExternalIds = listings.map(options.getExternalId);
  const listingJobs = listings.map(options.mapListingToJob);
  const selection = selectListingsForHydration({
    listings,
    filters: options.scrapeOptions?.filters,
    existingExternalIds: options.scrapeOptions?.existingExternalIds,
    detailRefresh: options.scrapeOptions?.detailRefresh,
    toFilterable: (listing) => ({
      title: listing.title,
      location: listing.location,
      country: listing.country,
    }),
    getExternalId: options.getExternalId,
  });
  const listingIssue = listingResult.isComplete
    ? undefined
    : createOracleListingIssue({
        label: options.label,
        advertisedTotal: listingResult.advertisedTotal,
        failedOffsets: listingResult.failedOffsets,
        invalidListings: listingResult.invalidListings,
        truncated: listingResult.truncated,
        maxPages: options.maxListingPages,
        fetched: listings.length,
      });

  if (selection.listings.length === 0) {
    return {
      outcome: listingResult.isComplete ? "success" : "partial",
      jobs: [],
      listingJobs,
      totalListings: listings.length,
      advertisedTotal: listingResult.advertisedTotal,
      openExternalIds,
      listingScopeKey,
      listingCompleteness: listingResult.isComplete ? "complete" : "partial",
      earlyFiltered: selection.earlyFiltered,
      ...boardTokenField,
      issues: listingIssue ? [listingIssue] : undefined,
    };
  }

  const hydrated = await hydrateDetailsInBatches<TListing, OracleHydratedJob>({
    items: selection.listings,
    initialBatchSize: options.detailBatchSize,
    initialDelayMs: options.detailDelayMs,
    fetcher: options.hydrateListing,
  });
  let detailFailures = hydrated.failures;
  const jobs = hydrated.results.map((result) => {
    if (result.failed) detailFailures++;
    return result.job;
  });
  const issues = [...hydrated.issues];
  if (listingIssue) issues.push(listingIssue);
  if (detailFailures > 0) {
    issues.push(
      createScraperError(
        "network_error",
        `${detailFailures} ${options.detailFailurePrefix}${detailFailures === 1 ? "" : "s"} could not be hydrated; listing data was retained.`
      )
    );
  }
  const detailsTolerable = isDetailFailuresTolerable(detailFailures, selection.listings.length);
  return {
    outcome: listingResult.isComplete && detailsTolerable ? "success" : "partial",
    jobs,
    listingJobs,
    totalListings: listings.length,
    advertisedTotal: listingResult.advertisedTotal,
    openExternalIds,
    listingScopeKey,
    listingCompleteness: listingResult.isComplete ? "complete" : "partial",
    earlyFiltered: selection.earlyFiltered,
    ...boardTokenField,
    issues: issues.length > 0 ? issues : undefined,
  };
}
