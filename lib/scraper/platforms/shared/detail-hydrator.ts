import {
  abortableDelay,
  throwIfScrapeAborted,
} from "@/lib/scraper/infrastructure/cancellation";
import { HttpError } from "@/lib/scraper/infrastructure/http-error";
import { createFailureFromUnknown } from "@/lib/scraper/types/validation";
import type { ScrapedJob, ScraperError } from "@/lib/scraper/types";

export function isDeferrableHttpError(error: unknown): error is HttpError {
  return error instanceof HttpError && (error.isRateLimited || error.isBrowserChallenge);
}

export function throwIfRateLimitedOrChallengedResponse(
  response: Response,
  url: string,
  message = "Detail request was rate limited"
): void {
  if (response.headers.get("cf-mitigated") === "challenge") {
    throw new HttpError(response.status, "Blocked by browser challenge", url, response.headers);
  }
  if (response.status === 429) {
    throw new HttpError(429, message, url, response.headers);
  }
}

export interface DetailHydratorOptions<TItem, TResult> {
  items: TItem[];
  initialBatchSize: number;
  minBatchSize?: number;
  maxBatchSize?: number;
  initialDelayMs: number;
  minDelayMs?: number;
  maxDelayMs?: number;
  fetcher: (item: TItem) => Promise<TResult | null>;
  isFailure?: (result: TResult) => boolean;
}

export interface DetailHydratorResult<TResult> {
  results: TResult[];
  failures: number;
  issues: ScraperError[];
}

export interface HydratedJob {
  job: ScrapedJob;
  failed: boolean;
}

export interface HydratedJobsResult {
  jobs: ScrapedJob[];
  detailFailures: number;
  issues: ScraperError[];
}

export async function hydrateDetailsInBatches<TItem, TResult>(
  options: DetailHydratorOptions<TItem, TResult>
): Promise<DetailHydratorResult<TResult>> {
  const {
    items,
    initialBatchSize,
    minBatchSize = 1,
    maxBatchSize = initialBatchSize,
    initialDelayMs,
    minDelayMs = Math.max(0, initialDelayMs - 300),
    maxDelayMs = Math.max(initialDelayMs, initialDelayMs + 2000),
    fetcher,
    isFailure,
  } = options;

  const results: TResult[] = [];
  let failures = 0;
  const issues: ScraperError[] = [];
  let index = 0;
  let currentBatchSize = Math.max(minBatchSize, Math.min(maxBatchSize, initialBatchSize));
  let currentDelayMs = Math.max(minDelayMs, Math.min(maxDelayMs, initialDelayMs));

  while (index < items.length) {
    const batch = items.slice(index, index + currentBatchSize);

    const settled = await Promise.allSettled(
      batch.map(async (item) => {
        try {
          return await fetcher(item);
        } catch (error) {
          throwIfScrapeAborted(error);
          if (isDeferrableHttpError(error)) throw error;
          if (issues.length < 10) issues.push(createFailureFromUnknown(error).error);
          return null;
        }
      })
    );

    const rejections = settled
      .filter((entry): entry is PromiseRejectedResult => entry.status === "rejected")
      .map((entry) => entry.reason as unknown);
    if (rejections.length > 0) {
      const nonHttp = rejections.find((error) => !isDeferrableHttpError(error));
      if (nonHttp !== undefined) throw nonHttp;
      const challenge = rejections.find(
        (error): error is HttpError => error instanceof HttpError && error.isBrowserChallenge
      );
      if (challenge) throw challenge;
      const limits = rejections
        .filter((error): error is HttpError => error instanceof HttpError && error.isRateLimited)
        .sort((left, right) => (right.retryAfterMs ?? 0) - (left.retryAfterMs ?? 0));
      throw limits[0] ?? rejections[0];
    }

    const batchResults = settled.map((entry) =>
      entry.status === "fulfilled" ? entry.value : null
    );

    let batchFailures = 0;
    for (const result of batchResults) {
      if (result) {
        results.push(result);
        if (isFailure?.(result)) {
          failures++;
          batchFailures++;
        }
      } else {
        failures++;
        batchFailures++;
      }
    }

    if (batchFailures > 0) {
      currentBatchSize = Math.max(minBatchSize, currentBatchSize - 1);
      currentDelayMs = Math.min(maxDelayMs, currentDelayMs + 250);
    } else {
      currentBatchSize = Math.min(maxBatchSize, currentBatchSize + 1);
      currentDelayMs = Math.max(minDelayMs, currentDelayMs - 100);
    }

    index += batch.length;
    if (index < items.length) {
      await abortableDelay(currentDelayMs);
    }
  }

  return { results, failures, issues };
}

export async function hydrateJobsInBatches<TItem>(
  options: DetailHydratorOptions<TItem, HydratedJob>
): Promise<HydratedJobsResult> {
  const hydrated = await hydrateDetailsInBatches({
    ...options,
    isFailure: (result) => result.failed || Boolean(options.isFailure?.(result)),
  });
  return {
    jobs: hydrated.results.map((result) => result.job),
    detailFailures: hydrated.failures,
    issues: hydrated.issues,
  };
}
