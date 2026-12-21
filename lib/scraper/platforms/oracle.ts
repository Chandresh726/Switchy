import {
  containsHtml,
  processDescription,
} from "@/lib/jobs/description-processor";
import type { IHttpClient } from "@/lib/scraper/infrastructure/http-client";
import { HttpError } from "@/lib/scraper/infrastructure/http-error";
import {
  parseEmploymentType,
  type SeniorityLevel,
} from "@/lib/scraper/types";

import { AbstractApiScraper, DEFAULT_API_CONFIG } from "../core";
import type {
  ApiScraperConfig,
  ScrapedJob,
  ScrapeOptions,
  ScraperResult,
} from "../core/types";
import { throwIfRateLimitedOrChallengedResponse } from "./shared/detail-hydrator";
import { parseSourceDate, sourceCountryHint } from "./shared/source-fields";
import {
  extractOracleDescription,
  type OracleListingRecord,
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

interface OracleBoard {
  origin: string;
  apiOrigin: string;
  hostname: string;
  siteNumber: string;
  siteAlias: string;
}

interface OracleListing {
  country?: string;
  id: string;
  title: string;
  url: string;
  location?: string;
  department?: string;
  jobType?: string;
  workplaceType?: string;
  postedDate?: Date;
  seniority?: SeniorityLevel;
}

export type OracleConfig = ApiScraperConfig & {
  listingPageSize: number;
  maxListingPages: number;
  detailBatchSize: number;
  detailDelayMs: number;
};

const DEFAULT_ORACLE_CONFIG: OracleConfig = {
  ...DEFAULT_API_CONFIG,
  baseUrl: "https://hdpc.fa.us2.oraclecloud.com",
  listingPageSize: 200,
  maxListingPages: 100,
  detailBatchSize: 5,
  detailDelayMs: 200,
};

const GOLDMAN_ORACLE_BOARD: OracleBoard = {
  origin: "https://hdpc.fa.us2.oraclecloud.com",
  apiOrigin: "https://hdpc.fa.us2.oraclecloud.com",
  hostname: "hdpc.fa.us2.oraclecloud.com",
  siteNumber: "CX_3002",
  siteAlias: "LateralHiring",
};

const ORACLE_BRANDED_SITE_NUMBERS = new Map([
  ["careers.oracle.com", "CX_45001"],
  ["careers.ti.com", "CX"],
]);
const ORACLE_BRANDED_HOSTS = new Set(ORACLE_BRANDED_SITE_NUMBERS.keys());

function isOracleCareersHost(hostname: string): boolean {
  const normalizedHostname = hostname.toLowerCase();
  return (
    normalizedHostname.endsWith(".oraclecloud.com") ||
    ORACLE_BRANDED_HOSTS.has(normalizedHostname)
  );
}

export class OracleScraper extends AbstractApiScraper<OracleConfig> {
  readonly platform = "oracle" as const;

  constructor(httpClient: IHttpClient, config: Partial<OracleConfig> = {}, private readonly queries?: ListingQueryOptimizer) {
    super(httpClient, { ...DEFAULT_ORACLE_CONFIG, ...config });
  }

  extractIdentifier(url: string): string | null {
    const parsed = this.parseSourceUrl(url);
    if (parsed?.hostname.toLowerCase() === "higher.gs.com") {
      return `${GOLDMAN_ORACLE_BOARD.hostname}/${GOLDMAN_ORACLE_BOARD.siteNumber}`;
    }
    if (!parsed || !isOracleCareersHost(parsed.hostname)) {
      return null;
    }
    const brandedSiteNumber = ORACLE_BRANDED_SITE_NUMBERS.get(
      parsed.hostname.toLowerCase()
    );
    if (brandedSiteNumber) {
      return `${parsed.hostname}/${brandedSiteNumber}`;
    }
    const alias = parsed.pathname.match(/\/sites\/([^/]+)/iu)?.[1];
    return alias ? `${parsed.hostname}/${alias}` : null;
  }

  async scrape(url: string, options?: ScrapeOptions): Promise<ScraperResult> {
    try {
      const board = await this.resolveBoard(url, options?.boardToken);
      if (!board) {
        return this.failure(
          "invalid_url",
          "Oracle careers URL or board token must identify an Oracle host and CX site."
        );
      }
      const boardToken = `${board.hostname}/${board.siteNumber}`;
      const listingResult = await this.fetchAllListings(board, url, options?.filters?.country);
      return await runOraclePlatformScrape({
        label: "Oracle",
        detailFailurePrefix: "Oracle detail request",
        listingResult,
        scrapeOptions: options,
        maxListingPages: this.config.maxListingPages,
        detailBatchSize: this.config.detailBatchSize,
        detailDelayMs: this.config.detailDelayMs,
        detectedBoardToken: options?.boardToken ? undefined : boardToken,
        getExternalId: (listing) => this.externalId(board, listing.id),
        mapListingToJob: (listing) => this.mapListingToJob(board, listing),
        hydrateListing: (listing) => this.fetchDetail(board, listing),
        onEmptyHttpFailure: (status) =>
          this.failureForHttpStatus(status, "Failed to fetch Oracle Recruiting jobs."),
        onEmptyUnknownFailure: (error) => this.failureFromUnknown(error),
        onEmptyParseFailure: () =>
          this.failure("parse_error", "Oracle Recruiting returned no usable jobs."),
      });
    } catch (error) {
      return this.failureFromUnknown(error);
    }
  }

  private async resolveBoard(url: string, token?: string): Promise<OracleBoard | null> {
    const parsedToken = token?.trim().match(/^([^/]+)\/(CX(?:_\d+)?)$/iu);
    const source = this.parseSourceUrl(url);
    const sourceAlias = source?.pathname.match(/\/sites\/([^/]+)/iu)?.[1];
    const tokenHostname = parsedToken?.[1]?.toLowerCase();
    const tokenSiteNumber = parsedToken?.[2]?.toUpperCase();
    if (tokenHostname && !isOracleCareersHost(tokenHostname)) return null;
    if (
      tokenHostname &&
      ORACLE_BRANDED_HOSTS.has(tokenHostname) &&
      source?.hostname.toLowerCase() !== tokenHostname
    ) {
      return null;
    }
    if (
      tokenHostname &&
      tokenSiteNumber &&
      !ORACLE_BRANDED_HOSTS.has(tokenHostname)
    ) {
      const origin = `https://${tokenHostname}`;
      return {
        origin,
        apiOrigin: origin,
        hostname: tokenHostname,
        siteNumber: tokenSiteNumber,
        siteAlias: sourceAlias || tokenSiteNumber,
      };
    }
    if (source?.hostname.toLowerCase() === "higher.gs.com") {
      return GOLDMAN_ORACLE_BOARD;
    }
    if (!source || !isOracleCareersHost(source.hostname)) {
      return null;
    }
    if (
      sourceAlias?.toUpperCase().match(/^CX(?:_\d+)?$/u) &&
      !ORACLE_BRANDED_HOSTS.has(source.hostname.toLowerCase())
    ) {
      return {
        origin: source.origin,
        apiOrigin: source.origin,
        hostname: source.hostname,
        siteNumber: sourceAlias.toUpperCase(),
        siteAlias: sourceAlias,
      };
    }

    const response = await this.fetchResponse(source.toString(), {
      headers: this.htmlRequestHeaders(),
    });
    if (!response.ok) {
      const targetUrl = response.url || source.toString();
      throwIfRateLimitedOrChallengedResponse(
        response,
        targetUrl,
        "Oracle board discovery request was rate limited"
      );
      if (response.status === 408 || response.status === 425 || response.status >= 500) {
        throw new HttpError(
          response.status,
          `Failed to discover Oracle board configuration: HTTP ${response.status}`,
          targetUrl,
          response.headers
        );
      }
      return null;
    }
    const html = await response.text();
    const siteNumber =
      tokenSiteNumber ||
      html.match(/siteSettings\/(CX(?:_\d+)?)/iu)?.[1] ||
      html.match(/["']siteNumber["']\s*:\s*["'](CX(?:_\d+)?)["']/iu)?.[1] ||
      html.match(/data-sitenumber=["'](CX(?:_\d+)?)["']/iu)?.[1] ||
      html.match(/[?&]siteNumber=(CX(?:_\d+)?)/iu)?.[1];
    if (!siteNumber) return null;
    const apiOrigin = this.extractApiOrigin(html) ?? source.origin;
    if (
      ORACLE_BRANDED_HOSTS.has(source.hostname.toLowerCase()) &&
      apiOrigin === source.origin
    ) {
      return null;
    }
    return {
      origin: source.origin,
      apiOrigin,
      hostname: tokenHostname || source.hostname,
      siteNumber: siteNumber.toUpperCase(),
      siteAlias: sourceAlias || siteNumber.toUpperCase(),
    };
  }

  private extractApiOrigin(html: string): string | null {
    const matchedUrl = html.match(
      /https:\/\/[a-z0-9.-]+\.oraclecloud\.com(?::\d+)?\/(?:hcmRestApi|hcmUI)\//iu
    )?.[0];
    if (!matchedUrl) return null;
    try {
      const parsed = new URL(matchedUrl);
      return parsed.hostname.toLowerCase().endsWith(".oraclecloud.com")
        ? parsed.origin
        : null;
    } catch {
      return null;
    }
  }

  private async fetchAllListings(board: OracleBoard, source: string, country?: string) {
    const pageSize = this.queries?.policy(this.platform, source, `${board.hostname}/${board.siteNumber}`).pageSize ?? this.config.listingPageSize;
    return fetchOptimizedOracleListings({
      platform: this.platform, source, board: `${board.hostname}/${board.siteNumber}`, country, queries: this.queries,
      fetchPage: (offset, filters) =>
        fetchOracleListingPage({
          label: "Oracle",
          url: createOracleListingUrl(board.apiOrigin, board.siteNumber, pageSize, offset, filters),
          offset,
          fetchResponse: (url) => this.fetchResponse(url, { headers: this.jsonRequestHeaders() }),
          mapListing: (listing) => this.mapListing(board, listing),
        }),
      maxPages: this.config.maxListingPages, overlapRatio: 0.05,
    });
  }

  private fetchDetail(
    board: OracleBoard,
    listing: OracleListing
  ): Promise<OracleHydratedJob> {
    return hydrateOracleJobDetail({
      label: "Oracle",
      apiOrigin: board.apiOrigin,
      siteNumber: board.siteNumber,
      listingId: listing.id,
      fallback: this.mapListingToJob(board, listing),
      retryDelayMs: Math.max(100, this.config.detailDelayMs),
      fetchResponse: (url) => this.fetchResponse(url, { headers: this.jsonRequestHeaders() }),
      mapDetail: (detail, fallback) => {
        const description = extractOracleDescription(detail);
        const processed = description
          ? processDescription(description, containsHtml(description) ? "html" : "plain")
          : null;
        const normalizedLocation = this.normalizeLocation(
          this.collectLocations(detail, listing.location) ?? ""
        );
        return {
          failed: !processed?.text,
          job: {
            ...fallback,
            title: detail.Title.trim(),
            location: normalizedLocation.location,
            locationType: this.resolveLocationType(
              detail.WorkplaceType,
              normalizedLocation.locationType
            ),
            department:
              detail.JobFunction ??
              detail.JobFamily ??
              detail.Department ??
              detail.Organization ??
              fallback.department,
            employmentType: parseEmploymentType(detail.JobType ?? listing.jobType),
            description: processed?.text ?? fallback.description,
            descriptionFormat: processed?.format ?? fallback.descriptionFormat,
          },
        };
      },
    });
  }

  private mapListing(board: OracleBoard, listing: OracleListingRecord): OracleListing {
    return {
      id: listing.Id,
      title: listing.Title.trim(),
      url: new URL(
        `/hcmUI/CandidateExperience/en/sites/${board.siteAlias}/job/${listing.Id}`,
        board.origin
      ).toString(),
      location: this.collectLocations(listing),
      country: sourceCountryHint([listing.PrimaryLocationCountry], [this.collectLocations(listing) ?? ""]),
      department:
        listing.JobFunction ??
        listing.JobFamily ??
        listing.Department ??
        listing.Organization ??
        undefined,
      jobType: listing.JobType ?? undefined,
      workplaceType: listing.WorkplaceType ?? undefined,
      postedDate: parseSourceDate(listing.PostedDate),
      seniority: this.mapSeniority(listing.Title),
    };
  }

  private mapListingToJob(board: OracleBoard, listing: OracleListing): ScrapedJob {
    const normalizedLocation = this.normalizeLocation(listing.location ?? "");
    return {
      externalId: this.externalId(board, listing.id),
      title: listing.title,
      url: listing.url,
      location: normalizedLocation.location,
      country: listing.country,
      locationType: this.resolveLocationType(
        listing.workplaceType,
        normalizedLocation.locationType
      ),
      department: listing.department,
      employmentType: parseEmploymentType(listing.jobType),
      seniorityLevel: listing.seniority,
      postedDate: listing.postedDate,
    };
  }

  private externalId(board: OracleBoard, id: string): string {
    return this.generateExternalId(
      this.platform,
      board.hostname,
      board.siteNumber,
      id
    );
  }

  private collectLocations(
    record: {
      PrimaryLocation?: string | null;
      otherWorkLocations?: Array<{ LocationName?: string | null }>;
      secondaryLocations?: Array<{ LocationName?: string | null }>;
    },
    fallback?: string
  ): string | undefined {
    const locations = [
      record.PrimaryLocation,
      ...(record.otherWorkLocations?.map((location) => location.LocationName) ?? []),
      ...(record.secondaryLocations?.map((location) => location.LocationName) ?? []),
      ...(fallback?.split(/\s*\|\s*/u) ?? []),
    ];
    const uniqueLocations = new Map<string, string>();
    for (const location of locations) {
      const normalized = location?.replace(/\s+/gu, " ").trim();
      if (!normalized) continue;
      uniqueLocations.set(normalized.toLowerCase(), normalized);
    }
    return uniqueLocations.size > 0
      ? Array.from(uniqueLocations.values()).join(" | ")
      : undefined;
  }

  private resolveLocationType(
    workplaceType: string | null | undefined,
    fallback: ScrapedJob["locationType"]
  ): ScrapedJob["locationType"] {
    const normalized = workplaceType?.toLowerCase() ?? "";
    if (normalized.includes("remote")) return "remote";
    if (normalized.includes("hybrid")) return "hybrid";
    return fallback;
  }

  private mapSeniority(title: string): SeniorityLevel | undefined {
    const normalized = title.toLowerCase();
    if (/\b(?:intern|graduate|junior|jr\.?)\b/u.test(normalized)) return "entry";
    if (/\b(?:staff|principal|lead|vice president)\b/u.test(normalized)) return "lead";
    if (/\b(?:manager|director)\b/u.test(normalized)) return "manager";
    if (/\b(?:senior|sr\.?)\b/u.test(normalized)) return "senior";
    if (/\bii\b/u.test(normalized)) return "mid";
    return undefined;
  }
}
