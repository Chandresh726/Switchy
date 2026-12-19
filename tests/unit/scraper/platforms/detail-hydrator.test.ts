import { describe, expect, it, vi } from "vitest";

import { createScrapeAbortError } from "@/lib/scraper/infrastructure/cancellation";
import { HttpError } from "@/lib/scraper/infrastructure/http-error";
import {
  hydrateDetailsInBatches,
  hydrateJobsInBatches,
} from "@/lib/scraper/platforms/shared/detail-hydrator";
import type { ScrapedJob } from "@/lib/scraper/types";

describe("hydrateDetailsInBatches", () => {
  it.each([
    {
      name: "drains the current batch on 429 and throws the longest Retry-After without starting later batches",
      firstError: () => new HttpError(429, "short throttle", "https://example.test/1", new Headers({ "retry-after": "5" })),
      secondError: () => new HttpError(429, "long throttle", "https://example.test/2", new Headers({ "retry-after": "30" })),
      expected: { status: 429, message: "long throttle" },
    },
    {
      name: "propagates browser challenge immediately without starting later batches",
      firstError: () => new HttpError(429, "throttle", "https://example.test/1", new Headers({ "retry-after": "60" })),
      secondError: () => new HttpError(403, "Blocked by browser challenge", "https://example.test/2", new Headers({ "cf-mitigated": "challenge" })),
      expected: { status: 403, isBrowserChallenge: true },
    },
    {
      name: "prioritizes cancellation over deferrable HTTP errors in the same batch",
      firstError: () => new HttpError(429, "throttle", "https://example.test/1", new Headers({ "retry-after": "30" })),
      secondError: () => createScrapeAbortError(),
      expected: { name: "AbortError" },
    },
  ])("$name", async ({ firstError, secondError, expected }) => {
    const called: number[] = [];
    const fetcher = vi.fn(async (item: number) => {
      called.push(item);
      if (item === 1) throw firstError();
      if (item === 2) throw secondError();
      return { id: item };
    });

    await expect(
      hydrateDetailsInBatches({
        items: [1, 2, 3, 4],
        initialBatchSize: 2,
        initialDelayMs: 0,
        fetcher,
      })
    ).rejects.toMatchObject(expected);

    expect(called.sort()).toEqual([1, 2]);
  });

  it("continues past non-deferrable errors and captures them in issues", async () => {
    const result = await hydrateDetailsInBatches({
      items: [1, 2, 3],
      initialBatchSize: 1,
      initialDelayMs: 0,
      fetcher: async (item) => {
        if (item === 2) {
          throw new Error("bad detail payload");
        }
        return { id: item };
      },
    });

    expect(result.results).toEqual([{ id: 1 }, { id: 3 }]);
    expect(result.failures).toBe(1);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain("bad detail payload");
  });

  it("reduces batch size and increases delay on truthy fallback failures without double-counting", async () => {
    vi.useFakeTimers();
    const recordedDelays: number[] = [];
    const originalSetTimeout = globalThis.setTimeout;
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(
      ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
        if (typeof timeout === "number") recordedDelays.push(timeout);
        return originalSetTimeout(handler, timeout, ...args);
      }) as typeof setTimeout
    );

    const makeJob = (id: number): ScrapedJob => ({
      externalId: `job-${id}`,
      title: `Role ${id}`,
      url: `https://example.test/jobs/${id}`,
    });

    // 10 items with initialBatchSize=3, min=1, max=3, initialDelayMs=200, min=100, max=600:
    // Batch 1 [1,2,3]: item 2 fails -> batchSize 3->2, delay 200->450
    // Batch 2 [4,5]: item 4 fails -> batchSize 2->1, delay 450->600 (clamped)
    // Batch 3 [6]: fails -> batchSize 1->1 (clamped), delay 600->600 (clamped)
    // Batch 4 [7]: succeeds -> batchSize 1->2, delay 600->500
    // Batch 5 [8,9]: succeeds -> batchSize 2->3, delay 500->400
    // Batch 6 [10]: succeeds -> done
    const failingIds = new Set([2, 4, 6]);
    const batchStarts: number[][] = [];
    let currentBatch: number[] = [];

    try {
      const promise = hydrateJobsInBatches({
        items: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
        initialBatchSize: 3,
        minBatchSize: 1,
        maxBatchSize: 3,
        initialDelayMs: 200,
        minDelayMs: 100,
        maxDelayMs: 600,
        fetcher: async (id) => {
          currentBatch.push(id);
          await Promise.resolve();
          if (currentBatch.length > 0 && currentBatch[0] === id) {
            batchStarts.push(currentBatch);
            currentBatch = [];
          }
          return {
            job: makeJob(id),
            failed: failingIds.has(id),
          };
        },
      });

      await vi.runAllTimersAsync();
      const result = await promise;

      expect(batchStarts).toEqual([[1, 2, 3], [4, 5], [6], [7], [8, 9], [10]]);
      expect(recordedDelays).toEqual([450, 600, 600, 500, 400]);
      expect(result.jobs.map((job) => job.externalId)).toEqual([
        "job-1",
        "job-2",
        "job-3",
        "job-4",
        "job-5",
        "job-6",
        "job-7",
        "job-8",
        "job-9",
        "job-10",
      ]);
      expect(result.detailFailures).toBe(3);
      expect(result.issues).toEqual([]);
    } finally {
      timeoutSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("counts both fallback failures and thrown non-deferrable errors once each", async () => {
    const result = await hydrateJobsInBatches({
      items: [1, 2, 3],
      initialBatchSize: 3,
      initialDelayMs: 0,
      fetcher: async (id) => {
        if (id === 1) {
          return {
            job: { externalId: "job-1", title: "Role 1", url: "https://example.test/1" },
            failed: true,
          };
        }
        if (id === 2) {
          throw new Error("parse boom");
        }
        return {
          job: { externalId: "job-3", title: "Role 3", url: "https://example.test/3" },
          failed: false,
        };
      },
    });

    expect(result.jobs.map((job) => job.externalId)).toEqual(["job-1", "job-3"]);
    expect(result.detailFailures).toBe(2);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain("parse boom");
  });
});
