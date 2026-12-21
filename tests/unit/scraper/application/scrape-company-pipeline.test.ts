import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Company } from "@/lib/db/schema";
import type { ExistingJob } from "@/lib/scraper/infrastructure/types";
import { HttpError } from "@/lib/scraper/infrastructure/http-client";
import {
  createScraperError,
  type Platform,
  type ScrapeOptions,
  type ScraperResult,
} from "@/lib/scraper/types";
import { TitleBasedDeduplicationService } from "@/lib/scraper/services/deduplication-service";
import { DefaultFilterService } from "@/lib/scraper/services/filter-service";
import { ScrapeCompanyPipeline } from "@/lib/scraper/application/scrape-company-pipeline";
import { StoredScrapeSettingsProvider } from "@/lib/scraper/settings/provider";

const matcherMocks = vi.hoisted(() => ({
  getMatcherConfig: vi.fn(),
}));

const outboxMocks = vi.hoisted(() => ({
  dispatchPendingAIWork: vi.fn(),
}));

vi.mock("@/lib/ai/matcher", () => ({
  getMatcherConfig: matcherMocks.getMatcherConfig,
}));

vi.mock("@/lib/ai/work-items/dispatcher", () => ({
  dispatchPendingAIWork: outboxMocks.dispatchPendingAIWork,
}));

const company: Company = {
  id: 1,
  name: "Acme",
  careersUrl: "https://jobs.example.com",
  normalizedCareersUrl: "jobs.example.com/",
  logoUrl: null,
  notes: null,
  platform: "greenhouse",
  boardToken: null,
  isActive: true,
  lastScrapedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const uberCompany = {
  ...company,
  id: 3,
  name: "Uber",
  platform: "uber",
} as Company;

const customCompany = {
  ...company,
  id: 4,
  name: "Custom Co",
  careersUrl: "https://careers.example.com",
  platform: "custom",
} as Company;

interface RepositoryMockOptions {
  activeCompanies?: Company[];
  insertedJobIds?: number[];
  matchableJobIds?: number[];
  existingJobs?: ExistingJob[];
  updatedExistingJobsCount?: number;
  jobsArchived?: number;
  settingValues?: Record<string, string | null | undefined>;
}

function createRepositoryMock(options: RepositoryMockOptions = {}) {
  const activeCompanies = options.activeCompanies ?? [company];
  const insertedJobIds = options.insertedJobIds ?? [101];
  const matchableJobIds = options.matchableJobIds ?? insertedJobIds;
  const existingJobs = options.existingJobs ?? [];
  const updatedExistingJobsCount = options.updatedExistingJobsCount ?? 0;
  const jobsArchived = options.jobsArchived ?? 0;
  const settingValues = options.settingValues ?? {};

  return {
    getCompany: vi.fn(async (id: number) => activeCompanies.find((item) => item.id === id) ?? null),
    getExistingJobs: vi.fn(async () => existingJobs),
    getSetting: vi.fn(async (key: string) => settingValues[key] ?? null),
    persistScrapeResult: vi.fn(async (input: { enableMatching: boolean }) => {
      const persistedMatchableJobIds = input.enableMatching ? matchableJobIds : [];
      return {
        insertedJobIds,
        matchableJobIds: persistedMatchableJobIds,
        jobsAdded: insertedJobIds.length,
        jobsUpdated: updatedExistingJobsCount,
        jobsArchived,
        logId: 7,
        matchOutboxId: persistedMatchableJobIds.length > 0 ? "outbox-1" : null,
        warnings: [] as string[],
      };
    }),
    createScrapingLog: vi.fn(async () => 7),
  };
}

function createRegistryMock(
  result:
    | ScraperResult
    | ((
        url: string,
        platform?: Platform | null,
        options?: ScrapeOptions
      ) => Promise<ScraperResult>)
) {
  const scrape = typeof result === "function"
    ? vi.fn(result)
    : vi.fn(async () => result);
  return {
    register: vi.fn(),
    getScraperForUrl: vi.fn(),
    getScraperByPlatform: vi.fn(),
    scrape,
    getSupportedPlatforms: vi.fn(() => []),
  };
}

describe("ScrapeCompanyPipeline", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    matcherMocks.getMatcherConfig.mockResolvedValue({ autoMatchAfterScrape: false });
  });

  it("maps partial scraper results to failed FetchResult and partial log status", async () => {
    const repository = createRepositoryMock();
    const registry = createRegistryMock({
      outcome: "partial",
      jobs: [
        {
          externalId: "greenhouse-acme-1",
          title: "Software Engineer",
          url: "https://jobs.example.com/1",
        },
      ],
      totalListings: 1,
      openExternalIds: ["greenhouse-acme-1"],
      listingCompleteness: "partial",
      issues: [createScraperError("parse_error", "one job was skipped")],
    });

    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: true, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => (await matcherMocks.getMatcherConfig()).autoMatchAfterScrape, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );

    const result = await pipeline.scrape(company.id, {
      sessionId: "session-1",
      triggerSource: "manual",
    });

    expect(result.outcome).toBe("partial");
    expect(result.success).toBe(false);
    expect(result.warnings).toEqual(["one job was skipped"]);
    expect(repository.persistScrapeResult).toHaveBeenCalledWith(
      expect.objectContaining({
        archiveMissing: false,
        log: expect.objectContaining({
          status: "partial",
          errorMessage: "one job was skipped",
        }),
      })
    );
  });

  it("surfaces persistence warnings without flipping success to partial", async () => {
    const repository = createRepositoryMock();
    repository.persistScrapeResult.mockResolvedValueOnce({
      insertedJobIds: [101],
      matchableJobIds: [],
      jobsAdded: 1,
      jobsUpdated: 0,
      jobsArchived: 0,
      logId: 7,
      matchOutboxId: null,
      warnings: ["Skipped hydration for job 8741: URL owned by active job 1264."],
    });
    const registry = createRegistryMock({
      outcome: "success",
      jobs: [
        {
          externalId: "eightfold-nvidia-1",
          title: "Software Engineer",
          url: "https://jobs.example.com/1",
        },
      ],
      totalListings: 1,
      openExternalIds: ["eightfold-nvidia-1"],
      listingCompleteness: "complete",
    });
    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: false, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => (await matcherMocks.getMatcherConfig()).autoMatchAfterScrape, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );

    const result = await pipeline.scrape(company.id, {
      sessionId: "session-persistence-warning",
      triggerSource: "manual",
    });

    expect(result.outcome).toBe("success");
    expect(result.success).toBe(true);
    expect(result.warnings).toEqual([
      "Skipped hydration for job 8741: URL owned by active job 1264.",
    ]);
  });

  it("skips the error log for retryable failures before the final attempt", async () => {
    const repository = createRepositoryMock();
    const registry = createRegistryMock({
      outcome: "error",
      jobs: [],
      listingCompleteness: "unknown",
      error: createScraperError("network_error", "upstream unavailable"),
    });
    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: false, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => (await matcherMocks.getMatcherConfig()).autoMatchAfterScrape, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );

    const retried = await pipeline.scrape(company.id, {
      sessionId: "session-retry",
      triggerSource: "manual",
      attemptCount: 1,
      maxAttempts: 3,
    });

    expect(retried).toMatchObject({ outcome: "error", retryable: true });
    expect(retried.logId).toBeUndefined();
    expect(repository.createScrapingLog).not.toHaveBeenCalled();

    const terminal = await pipeline.scrape(company.id, {
      sessionId: "session-retry",
      triggerSource: "manual",
      attemptCount: 3,
      maxAttempts: 3,
    });

    expect(terminal).toMatchObject({ outcome: "error", retryable: true });
    expect(repository.createScrapingLog).toHaveBeenCalledTimes(1);
  });

  it("logs non-retryable failures on the first attempt", async () => {
    const repository = createRepositoryMock();
    const registry = createRegistryMock({
      outcome: "error",
      jobs: [],
      listingCompleteness: "unknown",
      error: createScraperError("invalid_url", "bad board token"),
    });
    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: false, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => (await matcherMocks.getMatcherConfig()).autoMatchAfterScrape, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );

    const result = await pipeline.scrape(company.id, {
      sessionId: "session-fatal",
      triggerSource: "manual",
      attemptCount: 1,
      maxAttempts: 3,
    });

    expect(result).toMatchObject({ outcome: "error", retryable: false });
    expect(repository.createScrapingLog).toHaveBeenCalledTimes(1);
  });

  it("skips the error log for thrown retryable failures before the final attempt", async () => {
    const repository = createRepositoryMock();
    const registry = createRegistryMock(async () => {
      throw new Error("connection timed out");
    });
    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: false, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => (await matcherMocks.getMatcherConfig()).autoMatchAfterScrape, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );

    const retried = await pipeline.scrape(company.id, {
      sessionId: "session-throw",
      triggerSource: "manual",
      attemptCount: 2,
      maxAttempts: 3,
    });

    expect(retried).toMatchObject({ outcome: "error", retryable: true });
    expect(repository.createScrapingLog).not.toHaveBeenCalled();

    const terminal = await pipeline.scrape(company.id, {
      sessionId: "session-throw",
      triggerSource: "manual",
      attemptCount: 3,
      maxAttempts: 3,
    });

    expect(terminal).toMatchObject({ outcome: "error", retryable: true });
    expect(repository.createScrapingLog).toHaveBeenCalledTimes(1);
  });

  it("ends a rate limit the queue cannot wait for with one logged, non-retryable failure", async () => {
    const repository = createRepositoryMock();
    const registry = createRegistryMock({
      outcome: "error",
      jobs: [],
      listingCompleteness: "unknown",
      error: createScraperError("rate_limited", "HTTP 429", { retryAfterMs: 960_000 }),
    });
    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: false, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => false, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );
    const canDeferRateLimit = vi.fn(() => false);

    const ended = await pipeline.scrape(company.id, {
      sessionId: "session-rate-limit", triggerSource: "scheduler", attemptCount: 1, maxAttempts: 3, canDeferRateLimit,
    });

    expect(canDeferRateLimit).toHaveBeenCalledWith(960_000);
    expect(ended).toMatchObject({ outcome: "error", retryable: false, error: expect.stringContaining("next scheduled run") });
    expect(repository.createScrapingLog).toHaveBeenCalledWith(expect.objectContaining({
      status: "error", errorMessage: expect.stringContaining("next scheduled run"),
    }));

    canDeferRateLimit.mockReturnValue(true);
    const deferred = await pipeline.scrape(company.id, {
      sessionId: "session-rate-limit", triggerSource: "scheduler", attemptCount: 1, maxAttempts: 3, canDeferRateLimit,
    });
    expect(deferred).toMatchObject({ outcome: "error", retryable: true, error: "HTTP 429" });
    expect(repository.createScrapingLog).toHaveBeenCalledTimes(1);
  });

  it("applies the same rate-limit policy to thrown HTTP 429 errors", async () => {
    const repository = createRepositoryMock();
    const registry = createRegistryMock(async () => {
      throw new HttpError(429, "Failed to fetch jobs: HTTP 429", "https://jobs.example.com", new Headers({ "retry-after": "60" }));
    });
    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: false, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => false, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );

    const result = await pipeline.scrape(company.id, {
      sessionId: "session-thrown-rate-limit", triggerSource: "scheduler", attemptCount: 1, maxAttempts: 3,
      canDeferRateLimit: () => false,
    });

    expect(result).toMatchObject({ outcome: "error", retryable: false });
    expect(repository.createScrapingLog).toHaveBeenCalledTimes(1);
  });

  it("surfaces tolerated scraper issues as warnings on success", async () => {
    const repository = createRepositoryMock();
    const registry = createRegistryMock({
      outcome: "success",
      jobs: [],
      totalListings: 10,
      openExternalIds: [],
      listingCompleteness: "complete",
      issues: [createScraperError("network_error", "1 detail request failed")],
    });
    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: false, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => (await matcherMocks.getMatcherConfig()).autoMatchAfterScrape, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );

    const result = await pipeline.scrape(company.id, {
      sessionId: "session-success-warnings",
      triggerSource: "manual",
    });

    expect(result.outcome).toBe("success");
    expect(result.success).toBe(true);
    expect(result.warnings).toEqual(["1 detail request failed"]);
    expect(repository.persistScrapeResult).toHaveBeenCalledWith(
      expect.objectContaining({
        log: expect.objectContaining({
          status: "success",
          errorMessage: "1 detail request failed",
        }),
      })
    );
  });

  it("passes the queue cancellation signal into the scraper registry", async () => {
    const repository = createRepositoryMock();
    const registry = createRegistryMock({
      outcome: "success",
      jobs: [],
      totalListings: 0,
      openExternalIds: [],
      listingCompleteness: "complete",
    });
    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: false, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => (await matcherMocks.getMatcherConfig()).autoMatchAfterScrape, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );
    const controller = new AbortController();

    await pipeline.scrape(company.id, {
      sessionId: "session-cancel",
      triggerSource: "manual",
      signal: controller.signal,
    });

    expect(registry.scrape).toHaveBeenCalledWith(
      company.careersUrl,
      company.platform,
      expect.objectContaining({ signal: controller.signal })
    );
  });

  it("does not retry an error-log insert inside the same scrape attempt", async () => {
    const repository = createRepositoryMock();
    repository.createScrapingLog.mockRejectedValueOnce(
      new Error("database write failed after dispatch")
    );
    const registry = createRegistryMock({
      outcome: "error",
      jobs: [],
      listingCompleteness: "unknown",
      error: createScraperError("network_error", "upstream unavailable"),
    });
    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: false, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => (await matcherMocks.getMatcherConfig()).autoMatchAfterScrape, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );

    const result = await pipeline.scrape(company.id, {
      sessionId: "session-log-write-failure",
      triggerSource: "manual",
    });

    expect(result).toMatchObject({
      outcome: "error",
      retryable: false,
      error: "Failed to persist scrape error log: database write failed after dispatch",
    });
    expect(repository.createScrapingLog).toHaveBeenCalledTimes(1);
  });


  it("includes early-filtered listings in persisted and returned jobsFound totals", async () => {
    const repository = createRepositoryMock();
    const registry = createRegistryMock({
      outcome: "success",
      jobs: [
        {
          externalId: "greenhouse-acme-1",
          title: "Software Engineer",
          url: "https://jobs.example.com/1",
        },
      ],
      earlyFiltered: { total: 4, country: 4 },
      totalListings: 9,
      openExternalIds: Array.from(
        { length: 9 },
        (_, index) => `greenhouse-acme-${index + 1}`
      ),
      listingCompleteness: "complete",
    });
    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: true, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => (await matcherMocks.getMatcherConfig()).autoMatchAfterScrape, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );

    const result = await pipeline.scrape(company.id, {
      sessionId: "session-early-filter",
      triggerSource: "manual",
    });

    expect(result.jobsFound).toBe(9);
    expect(repository.persistScrapeResult).toHaveBeenCalledWith(
      expect.objectContaining({
        log: expect.objectContaining({ jobsFound: 9, jobsFiltered: 4 }),
      })
    );
  });


  it("reports unsupported custom companies as skipped without scraping", async () => {
    const repository = createRepositoryMock({
      activeCompanies: [customCompany],
    });
    const registry = createRegistryMock({
      outcome: "success",
      jobs: [],
      totalListings: 0,
      openExternalIds: [],
      listingCompleteness: "complete",
    });

    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: true, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => (await matcherMocks.getMatcherConfig()).autoMatchAfterScrape, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );

    const result = await pipeline.scrape(customCompany.id, {
      sessionId: "session-custom",
      triggerSource: "manual",
    });

    expect(result).toMatchObject({
      companyId: customCompany.id,
      skipped: true,
      skippedReason: "Skipping custom platform company",
    });
    expect(registry.scrape).not.toHaveBeenCalled();
    expect(repository.createScrapingLog).not.toHaveBeenCalled();
  });

  it("passes new supported platforms through to the registry", async () => {
    const serviceNowCompany = {
      ...company,
      id: 5,
      name: "ServiceNow",
      careersUrl: "https://careers.servicenow.com/jobs",
      platform: "servicenow",
    } as Company;
    const repository = createRepositoryMock({
      activeCompanies: [serviceNowCompany],
    });
    const registry = createRegistryMock({
      outcome: "success",
      jobs: [
        {
          externalId: "servicenow-1",
          title: "Software Engineer",
          url: "https://careers.servicenow.com/jobs/1/software-engineer/",
        },
      ],
      totalListings: 1,
      openExternalIds: ["servicenow-1"],
      listingCompleteness: "complete",
    });

    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: true, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => (await matcherMocks.getMatcherConfig()).autoMatchAfterScrape, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );

    const result = await pipeline.scrape(serviceNowCompany.id, {
      sessionId: "session-servicenow",
      triggerSource: "manual",
    });

    expect(result.outcome).not.toBe("error");
    expect(registry.scrape).toHaveBeenCalledWith(
      serviceNowCompany.careersUrl,
      "servicenow",
      expect.objectContaining({
        boardToken: undefined,
        existingExternalIds: expect.any(Set),
        filters: expect.objectContaining({
          city: undefined,
          country: undefined,
          titleKeywords: undefined,
        }),
      })
    );
  });

  it("skips uber archiving when missing open jobs exceed conservative threshold", async () => {
    const existingJobs: ExistingJob[] = Array.from({ length: 100 }, (_, index) => ({
      id: index + 1,
      externalId: `uber-${index + 1}`,
      title: `Role ${index + 1}`,
      url: `https://jobs.example.com/${index + 1}`,
      location: null,
      status: "new",
      description: "Existing description",
    }));
    const openExternalIds = existingJobs.slice(0, 90).map((job) => job.externalId as string);
    const repository = createRepositoryMock({
      activeCompanies: [uberCompany],
      existingJobs,
      insertedJobIds: [],
    });
    const registry = createRegistryMock({
      outcome: "success",
      jobs: [],
      totalListings: openExternalIds.length,
      openExternalIds,
      listingCompleteness: "complete",
    });

    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: true, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => (await matcherMocks.getMatcherConfig()).autoMatchAfterScrape, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );

    await pipeline.scrape(uberCompany.id, {
      sessionId: "session-uber-guard",
      triggerSource: "manual",
    });

    expect(repository.persistScrapeResult).toHaveBeenCalledWith(
      expect.objectContaining({ archiveMissing: false })
    );
  });

  it("archives uber jobs when missing open jobs stay below conservative threshold", async () => {
    const existingJobs: ExistingJob[] = Array.from({ length: 100 }, (_, index) => ({
      id: index + 1,
      externalId: `uber-${index + 1}`,
      title: `Role ${index + 1}`,
      url: `https://jobs.example.com/${index + 1}`,
      location: null,
      status: "new",
      description: "Existing description",
    }));
    const openExternalIds = existingJobs.slice(0, 96).map((job) => job.externalId as string);
    const repository = createRepositoryMock({
      activeCompanies: [uberCompany],
      existingJobs,
      insertedJobIds: [],
    });
    const registry = createRegistryMock({
      outcome: "success",
      jobs: [],
      totalListings: openExternalIds.length,
      openExternalIds,
      listingCompleteness: "complete",
    });

    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: true, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => (await matcherMocks.getMatcherConfig()).autoMatchAfterScrape, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );

    await pipeline.scrape(uberCompany.id, {
      sessionId: "session-uber-archive",
      triggerSource: "manual",
    });

    expect(repository.persistScrapeResult).toHaveBeenCalledWith(
      expect.objectContaining({ archiveMissing: true })
    );
  });

  it("skips stale archival on tolerance-completed listings", async () => {
    const existingJobs: ExistingJob[] = Array.from({ length: 100 }, (_, index) => ({
      id: index + 1,
      externalId: `uber-${index + 1}`,
      title: `Role ${index + 1}`,
      url: `https://jobs.example.com/${index + 1}`,
      location: null,
      status: "new",
      description: "Existing description",
    }));
    const openExternalIds = existingJobs.slice(0, 98).map((job) => job.externalId as string);
    const repository = createRepositoryMock({
      activeCompanies: [uberCompany],
      existingJobs,
      insertedJobIds: [],
    });
    // 98 of 100 advertised: tolerance-completed, but the gap may still be
    // open, so archival must stay off.
    const registry = createRegistryMock({
      outcome: "success",
      jobs: [],
      totalListings: openExternalIds.length,
      advertisedTotal: 100,
      openExternalIds,
      listingCompleteness: "complete",
    });

    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: true, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => (await matcherMocks.getMatcherConfig()).autoMatchAfterScrape, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );

    await pipeline.scrape(uberCompany.id, {
      sessionId: "session-tolerance-no-archive",
      triggerSource: "manual",
    });

    expect(repository.persistScrapeResult).toHaveBeenCalledWith(
      expect.objectContaining({ archiveMissing: false })
    );
  });


  it("does not trigger auto-match when inserted jobs have no descriptions", async () => {
    matcherMocks.getMatcherConfig.mockResolvedValue({ autoMatchAfterScrape: true });
    const repository = createRepositoryMock({
      insertedJobIds: [101, 102],
      matchableJobIds: [],
    });
    const registry = createRegistryMock({
      outcome: "success",
      jobs: [
        {
          externalId: "greenhouse-acme-1",
          title: "Software Engineer",
          url: "https://jobs.example.com/1",
          description: "",
        },
      ],
      totalListings: 1,
      openExternalIds: ["greenhouse-acme-1"],
      listingCompleteness: "complete",
    });

    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: true, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => (await matcherMocks.getMatcherConfig()).autoMatchAfterScrape, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );

    await pipeline.scrape(company.id, {
      sessionId: "session-1",
      triggerSource: "manual",
    });

    expect(repository.persistScrapeResult).toHaveBeenCalledWith(
      expect.objectContaining({ enableMatching: true })
    );
    expect(outboxMocks.dispatchPendingAIWork).not.toHaveBeenCalled();
  });

  it("only auto-matches inserted jobs that have descriptions", async () => {
    matcherMocks.getMatcherConfig.mockResolvedValue({ autoMatchAfterScrape: true });
    const repository = createRepositoryMock({
      insertedJobIds: [101, 102, 103],
      matchableJobIds: [102, 103],
    });
    const registry = createRegistryMock({
      outcome: "success",
      jobs: [
        {
          externalId: "greenhouse-acme-1",
          title: "Software Engineer",
          url: "https://jobs.example.com/1",
          description: "Role details",
        },
      ],
      totalListings: 1,
      openExternalIds: ["greenhouse-acme-1"],
      listingCompleteness: "complete",
    });

    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: true, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => (await matcherMocks.getMatcherConfig()).autoMatchAfterScrape, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );

    await pipeline.scrape(company.id, {
      sessionId: "session-1",
      triggerSource: "manual",
    });

    expect(repository.persistScrapeResult).toHaveBeenCalledWith(
      expect.objectContaining({ enableMatching: true })
    );

    expect(outboxMocks.dispatchPendingAIWork).toHaveBeenCalledOnce();
  });

  it("heals duplicate jobs when existing description is empty", async () => {
    const existingJobs: ExistingJob[] = [
      {
        id: 41,
        externalId: "greenhouse-acme-1",
        title: "Software Engineer",
        url: "https://jobs.example.com/1",
        location: null,
        status: "new",
        description: null,
      },
    ];
    const repository = createRepositoryMock({
      existingJobs,
      insertedJobIds: [],
      updatedExistingJobsCount: 1,
    });
    const registry = createRegistryMock({
      outcome: "success",
      jobs: [
        {
          externalId: "greenhouse-acme-1",
          title: "Software Engineer",
          url: "https://jobs.example.com/1",
          description: "Updated role details",
          descriptionFormat: "plain",
        },
      ],
      totalListings: 1,
      openExternalIds: ["greenhouse-acme-1"],
      listingCompleteness: "complete",
    });

    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: true, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => (await matcherMocks.getMatcherConfig()).autoMatchAfterScrape, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );

    await pipeline.scrape(company.id, {
      sessionId: "session-heal-duplicate",
      triggerSource: "manual",
    });

    expect(registry.scrape).toHaveBeenCalledWith(
      company.careersUrl,
      company.platform,
      expect.objectContaining({
        existingExternalIds: new Set<string>(),
      })
    );

    expect(repository.persistScrapeResult).toHaveBeenCalledWith(
      expect.objectContaining({
        existingJobUpdates: expect.arrayContaining([
          expect.objectContaining({
            existingJobId: 41,
            job: expect.objectContaining({
              description: "Updated role details",
            }),
          }),
        ]),
      })
    );
  });

  it("does not heal duplicates matched by title similarity only", async () => {
    const existingJobs: ExistingJob[] = [
      {
        id: 52,
        externalId: "greenhouse-acme-existing",
        title: "Software Engineer",
        url: "https://jobs.example.com/existing",
        location: null,
        status: "new",
        description: "Existing description",
      },
    ];
    const repository = createRepositoryMock({
      existingJobs,
      insertedJobIds: [],
      updatedExistingJobsCount: 0,
    });
    const registry = createRegistryMock({
      outcome: "success",
      jobs: [
        {
          externalId: "greenhouse-acme-new",
          title: "Software Engineer",
          url: "https://jobs.example.com/new",
          description: "New role details",
          descriptionFormat: "plain",
        },
      ],
      totalListings: 1,
      openExternalIds: ["greenhouse-acme-new"],
      listingCompleteness: "complete",
    });

    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: true, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => (await matcherMocks.getMatcherConfig()).autoMatchAfterScrape, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );

    await pipeline.scrape(company.id, {
      sessionId: "session-no-heal-similarity",
      triggerSource: "manual",
    });

    expect(repository.persistScrapeResult).toHaveBeenCalledWith(
      expect.objectContaining({
        existingJobUpdates: [],
      })
    );
  });
  it("updates metadata without replacing a saved description and preserves URL aliases", async () => {
    const existing: ExistingJob = {
      id: 41, externalId: "legacy-id", title: "Engineer", url: "https://example.com/job/1",
      status: "interested", description: "Unchanged description", location: "London",
    };
    const repository = createRepositoryMock({ existingJobs: [existing] });
    const registry = createRegistryMock({
      outcome: "partial", listingCompleteness: "complete", totalListings: 1,
      openExternalIds: ["opaque-id"],
      listingJobs: [{ externalId: "opaque-id", title: "Senior Engineer", url: existing.url, location: "Bengaluru" }],
      jobs: [],
    });
    const pipeline = new ScrapeCompanyPipeline(repository, registry,
      new TitleBasedDeduplicationService(), new DefaultFilterService(),
      { autoMatchAfterScrape: false, defaultFilters: {} }, new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => false, dispatchMatching: outboxMocks.dispatchPendingAIWork });
    await pipeline.scrape(company.id, { sessionId: "metadata", triggerSource: "manual" });
    expect(repository.persistScrapeResult).toHaveBeenCalledWith(expect.objectContaining({
      openExternalIds: expect.arrayContaining(["legacy-id", "opaque-id"]),
      jobsToInsert: [],
      existingJobUpdates: [{ existingJobId: 41, job: {
        externalId: "opaque-id", title: "Senior Engineer", url: existing.url, location: "Bengaluru",
      } }],
    }));
  });

  it("does not archive open jobs when an uncorroborated empty feed returns partial/unknown completeness", async () => {
    const existing: ExistingJob = {
      id: 51,
      externalId: "atlassian-101",
      title: "Software Engineer",
      url: "https://www.atlassian.com/company/careers/details/101",
      status: "new",
    };
    const repository = createRepositoryMock({ existingJobs: [existing] });
    const registry = createRegistryMock({
      outcome: "partial",
      listingCompleteness: "unknown",
      totalListings: 0,
      openExternalIds: [],
      jobs: [],
      issues: [
        createScraperError(
          "parse_error",
          "Atlassian listings endpoint returned an uncorroborated empty feed; treating listing coverage as incomplete to avoid archiving open jobs."
        ),
      ],
    });
    const pipeline = new ScrapeCompanyPipeline(
      repository,
      registry,
      new TitleBasedDeduplicationService(),
      new DefaultFilterService(),
      { autoMatchAfterScrape: false, defaultFilters: {} },
      new StoredScrapeSettingsProvider(repository),
      { matchingEnabled: async () => false, dispatchMatching: outboxMocks.dispatchPendingAIWork }
    );

    const result = await pipeline.scrape(company.id, {
      sessionId: "atlassian-empty-feed",
      triggerSource: "manual",
    });

    expect(result.outcome).toBe("partial");
    expect(result.warnings?.[0]).toContain("uncorroborated empty feed");
    expect(repository.persistScrapeResult).toHaveBeenCalledWith(
      expect.objectContaining({
        archiveMissing: false,
        openExternalIds: [],
        jobsToInsert: [],
      })
    );
  });

});
