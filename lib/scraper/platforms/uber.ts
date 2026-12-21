import { containsHtml, processDescription } from "@/lib/jobs/description-processor";
import type { IHttpClient } from "@/lib/scraper/infrastructure/http-client";
import {
  type ApiScraperConfig,
  type ScrapedJob,
  type ScrapeOptions,
  type ScraperResult,
  type SeniorityLevel,
} from "@/lib/scraper/types";

import { AbstractApiScraper, DEFAULT_API_CONFIG } from "../core";
import { parseSourceDate, sourceCountryHint, sourceLocations } from "./shared/source-fields";
import {
  extractOracleDescription,
  type OracleDetailRecord as UberDetailRecord,
  type OracleListingRecord as UberListingRecord,
} from "./shared/oracle-api";
import type { ListingQueryOptimizer } from "./shared/query-optimizer";
import {
  createOracleListingUrl,
  fetchOptimizedOracleListings,
  fetchOracleListingPage,
  hydrateOracleJobDetail,
  runOraclePlatformScrape,
  type OracleHydratedJob,
} from "./shared/oracle-pagination";

interface UberListingJob {
  country?: string;
  primaryLocationCountry?: string;
  locations?: string[];
  id: string;
  title: string;
  url: string;
  location?: string;
  department?: string;
  postedDate?: Date;
  seniority?: SeniorityLevel;
}

export type UberConfig = ApiScraperConfig & {
  apiBaseUrl: string;
  siteNumber: string;
  listingPageSize: number;
  maxListingPages: number;
  detailBatchSize: number;
  detailDelayMs: number;
};

const DEFAULT_UBER_CONFIG: UberConfig = {
  ...DEFAULT_API_CONFIG,
  baseUrl: "https://jobs.uber.com",
  apiBaseUrl: "https://iaziqy.fa.ocs.oraclecloud.com",
  siteNumber: "CX_1",
  listingPageSize: 200,
  maxListingPages: 10,
  detailBatchSize: 4,
  detailDelayMs: 400,
};

export class UberScraper extends AbstractApiScraper<UberConfig> {
  readonly platform = "uber" as const;

  constructor(httpClient: IHttpClient, config: Partial<UberConfig> = {}, private readonly queries?: ListingQueryOptimizer) {
    super(httpClient, { ...DEFAULT_UBER_CONFIG, ...config });
  }

  extractIdentifier(url: string): string | null {
    void url;
    return "global";
  }

  async scrape(url: string, options?: ScrapeOptions): Promise<ScraperResult> {
    try {
      if (!this.parseSourceUrl(url)) {
        return this.failure("invalid_url", "Invalid Uber Careers URL.");
      }

      const listingResult = await this.fetchAllListings(url, options?.filters?.country);
      return await runOraclePlatformScrape({
        label: "Uber",
        detailFailurePrefix: "Uber job detail request",
        listingResult,
        scrapeOptions: options,
        maxListingPages: this.config.maxListingPages,
        detailBatchSize: this.config.detailBatchSize,
        detailDelayMs: this.config.detailDelayMs,
        getExternalId: (listing) => this.generateExternalId(this.platform, listing.id),
        mapListingToJob: (listing) => this.mapListingToJob(listing),
        hydrateListing: (listing) => this.fetchAndHydrateJob(listing),
        onEmptyHttpFailure: (status) =>
          this.failureForHttpStatus(status, "Failed to fetch Uber jobs from the official careers API."),
        onEmptyUnknownFailure: (error) => this.failureFromUnknown(error),
        onEmptyParseFailure: () =>
          this.failure("parse_error", "Uber careers API returned no usable job listings."),
      });
    } catch (error) {
      return this.failureFromUnknown(error);
    }
  }

  private async fetchAllListings(source: string, country?: string) {
    const pageSize = this.queries?.policy(this.platform, source, this.config.siteNumber).pageSize ?? this.config.listingPageSize;
    return fetchOptimizedOracleListings({
      platform: this.platform, source, board: this.config.siteNumber, country, queries: this.queries,
      fetchPage: (offset, filters) =>
        fetchOracleListingPage({
          label: "Uber",
          url: createOracleListingUrl(this.config.apiBaseUrl, this.config.siteNumber, pageSize, offset, filters),
          offset,
          fetchResponse: (url) => this.fetchResponse(url, { headers: this.jsonRequestHeaders() }),
          mapListing: (listing) => this.mapOracleListing(listing),
        }),
      maxPages: this.config.maxListingPages, overlapRatio: 0,
    });
  }

  private mapOracleListing(listing: UberListingRecord): UberListingJob {
    const locations = this.collectLocations(listing);
    return {
      id: listing.Id,
      title: listing.Title.trim(),
      url: new URL(`/en/jobs/${listing.Id}/`, this.config.baseUrl).toString(),
      location: locations.join(" | ") || undefined,
      locations,
      primaryLocationCountry: listing.PrimaryLocationCountry ?? undefined,
      country: sourceCountryHint([listing.PrimaryLocationCountry], locations),
      department:
        listing.Category ?? listing.Department ?? listing.Organization ?? undefined,
      postedDate: parseSourceDate(listing.PostedDate),
      seniority: this.mapSeniority(listing.Title),
    };
  }

  private fetchAndHydrateJob(
    listing: UberListingJob
  ): Promise<OracleHydratedJob> {
    return hydrateOracleJobDetail({
      label: "Uber",
      apiOrigin: this.config.apiBaseUrl,
      siteNumber: this.config.siteNumber,
      listingId: listing.id,
      fallback: this.mapListingToJob(listing),
      retryDelayMs: this.config.detailDelayMs,
      fetchResponse: (url) => this.fetchResponse(url, { headers: this.jsonRequestHeaders() }),
      mapDetail: (detail, fallback) => this.mapDetailToJob(listing, detail, fallback),
    });
  }

  private mapDetailToJob(
    listing: UberListingJob,
    detail: UberDetailRecord,
    fallback: ScrapedJob
  ): OracleHydratedJob {
    const rawDescription = extractOracleDescription(detail);
    const processed = rawDescription
      ? processDescription(
          rawDescription,
          containsHtml(rawDescription) ? "html" : "plain"
        )
      : null;
    const locations = this.collectLocations(detail, listing.locations, listing.location);
    const normalizedLocation = this.normalizeLocation(locations.join(" | "));

    return {
      failed: !processed?.text,
      job: {
        ...fallback,
        title: detail.Title.trim() || fallback.title,
        location: normalizedLocation.location,
        locations,
        country:
          sourceCountryHint([listing.primaryLocationCountry], locations) ??
          fallback.country,
        locationType: normalizedLocation.locationType,
        department:
          detail.Category ??
          detail.Department ??
          detail.Organization ??
          fallback.department,
        description: processed?.text ?? fallback.description,
        descriptionFormat: processed?.format ?? fallback.descriptionFormat,
      },
    };
  }

  private collectLocations(
    record: {
      PrimaryLocation?: string | null;
      otherWorkLocations?: Array<{ LocationName?: string | null }>;
      secondaryLocations?: Array<{ LocationName?: string | null }>;
    },
    fallbackLocations?: string[],
    fallbackLocation?: string
  ): string[] {
    const candidates = sourceLocations([
      record.PrimaryLocation,
      ...(record.otherWorkLocations ?? []).map((item) => item.LocationName),
      ...(record.secondaryLocations ?? []).map((item) => item.LocationName),
      ...(fallbackLocations ?? []),
      ...(fallbackLocation?.split(/\s*\|\s*/u) ?? []),
    ]);
    const unique = new Map<string, string>();
    for (const candidate of candidates) {
      const normalized = candidate.replace(/\s+/gu, " ").trim();
      if (!normalized) continue;
      const key = normalized.toLowerCase();
      if (!unique.has(key)) unique.set(key, normalized);
    }
    return Array.from(unique.values());
  }

  private mapListingToJob(listing: UberListingJob): ScrapedJob {
    const normalizedLocation = this.normalizeLocation(listing.location ?? "");
    return {
      externalId: this.generateExternalId(this.platform, listing.id),
      title: listing.title,
      url: listing.url,
      location: normalizedLocation.location,
      country: listing.country,
      locations: listing.locations,
      locationType: normalizedLocation.locationType,
      department: listing.department,
      postedDate: listing.postedDate,
      seniorityLevel: listing.seniority,
    };
  }

  private mapSeniority(title: string): SeniorityLevel | undefined {
    const lower = title.toLowerCase();
    if (/\b(?:intern|graduate|junior|jr\.?|i)\b/.test(lower)) return "entry";
    if (/\b(?:staff|principal|lead)\b/.test(lower)) return "lead";
    if (/\b(?:manager|director)\b/.test(lower)) return "manager";
    if (/\b(?:senior|sr\.?)\b/.test(lower)) return "senior";
    if (/\bii\b/.test(lower)) return "mid";
    return undefined;
  }
}
