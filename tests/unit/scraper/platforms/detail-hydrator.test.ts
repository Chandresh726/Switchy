import { describe, expect, it, vi } from "vitest";

import { createScrapeAbortError } from "@/lib/scraper/infrastructure/cancellation";
import { HttpError } from "@/lib/scraper/infrastructure/http-error";
import { hydrateDetailsInBatches } from "@/lib/scraper/platforms/shared/detail-hydrator";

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
});
