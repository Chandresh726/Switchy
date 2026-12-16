import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { runWithScrapeSignal } from "@/lib/scraper/infrastructure/cancellation";
import { AshbyScraper } from "@/lib/scraper/platforms/ashby";
import { GreenhouseScraper } from "@/lib/scraper/platforms/greenhouse";
import {
  isDetailFailuresTolerable,
  resolveListingCompleteness,
} from "@/lib/scraper/platforms/shared/completeness";
import { hydrateDetailsInBatches } from "@/lib/scraper/platforms/shared/detail-hydrator";
import { ListingCheckpoint } from "@/lib/scraper/platforms/shared/listing-checkpoint";
import { selectListingsForHydration } from "@/lib/scraper/platforms/shared/listing-selection";
import {
  readAddressCountry,
  sourceCountryHint,
} from "@/lib/scraper/platforms/shared/source-fields";
import { DefaultFilterService } from "@/lib/scraper/services/filter-service";
import { createHttpClientStub } from "@test/helpers/scraper-clients";

describe("resolveListingCompleteness", () => {
  it("marks exact and over-fetched counts complete", () => {
    expect(resolveListingCompleteness(100, 100)).toEqual({ isComplete: true, missing: 0 });
    expect(resolveListingCompleteness(105, 100)).toEqual({ isComplete: true, missing: 0 });
  });

  it("tolerates a handful of missing jobs on large boards", () => {
    expect(resolveListingCompleteness(7326, 7328)).toEqual({ isComplete: true, missing: 2 });
    expect(resolveListingCompleteness(1999, 2000)).toEqual({ isComplete: true, missing: 1 });
    expect(resolveListingCompleteness(9995, 10000)).toEqual({ isComplete: true, missing: 5 });
  });

  it("stays strict on small boards and fails boards missing more than the cap", () => {
    expect(resolveListingCompleteness(9, 10)).toEqual({ isComplete: true, missing: 1 });
    expect(resolveListingCompleteness(8, 10).isComplete).toBe(false);
    expect(resolveListingCompleteness(5, 10).isComplete).toBe(false);
    expect(resolveListingCompleteness(0, 1).isComplete).toBe(false);
    expect(resolveListingCompleteness(10, 20).isComplete).toBe(false);
    expect(resolveListingCompleteness(0, 100).isComplete).toBe(false);
    expect(resolveListingCompleteness(9800, 10000).isComplete).toBe(false);
  });
});

describe("isDetailFailuresTolerable", () => {
  it("tolerates zero or small failure counts only when hydrated", () => {
    expect(isDetailFailuresTolerable(0, 500)).toBe(true);
    expect(isDetailFailuresTolerable(1, 1)).toBe(true);
    expect(isDetailFailuresTolerable(2, 50)).toBe(false);
    expect(isDetailFailuresTolerable(3, 50)).toBe(false);
    expect(isDetailFailuresTolerable(11, 500)).toBe(false);
    expect(isDetailFailuresTolerable(1, 0)).toBe(false);
    expect(isDetailFailuresTolerable(0, 0)).toBe(true);
    expect(isDetailFailuresTolerable(2, 200)).toBe(true);
    expect(isDetailFailuresTolerable(3, 200)).toBe(false);
  });
});

describe("hydrateDetailsInBatches", () => {
  it("rethrows abort failures instead of counting them as detail failures", async () => {
    const controller = new AbortController();
    const operation = runWithScrapeSignal(controller.signal, () =>
      hydrateDetailsInBatches({
        items: [1],
        initialBatchSize: 1,
        initialDelayMs: 0,
        fetcher: async () => {
          throw new DOMException("Scrape cancelled", "AbortError");
        },
      })
    );

    await expect(operation).rejects.toMatchObject({ name: "AbortError" });
  });

  it("cancels adaptive pacing delays before the next batch starts", async () => {
    const controller = new AbortController();
    const fetcher = vi.fn(async (item: number) => item);
    const operation = runWithScrapeSignal(controller.signal, () =>
      hydrateDetailsInBatches({
        items: [1, 2],
        initialBatchSize: 1,
        maxBatchSize: 1,
        initialDelayMs: 10_000,
        fetcher,
      })
    );
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));

    controller.abort(new DOMException("Scrape cancelled", "AbortError"));

    await expect(operation).rejects.toMatchObject({ name: "AbortError" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("listing checkpoint safety", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(["total", "first-page", "expiry", "query"])("rejects stale pages after %s changes", (change) => {
    const values = new Map<string, unknown>();
    const state = {
      get: (key: string) => values.get(key),
      set: (key: string, value: unknown) => { values.set(key, value); },
      delete: (key: string) => { values.delete(key); },
    };
    const page = [{ id: 1 }, { id: 2 }];
    const schema = z.object({ id: z.number() });
    const checkpoint = new ListingCheckpoint(state, "source-a", 4, page, schema, (row) => String(row.id), 2);
    checkpoint.save(2, [{ id: 3 }, { id: 4 }]);
    expect(new ListingCheckpoint(state, "source-a", 4, page, schema, (row) => String(row.id), 2).resumed).toBe(true);
    if (change === "expiry") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60_000);
    const changed = new ListingCheckpoint(
      state,
      change === "query" ? "source-b" : "source-a",
      change === "total" ? 5 : 4,
      change === "first-page" ? [{ id: 9 }, { id: 10 }] : page,
      schema,
      (row) => String(row.id),
      2
    );
    expect(changed.resumed).toBe(false);
    expect(changed.pages.has(2)).toBe(false);
  });
});

describe("selectListingsForHydration", () => {
  it("preserves listing identity while applying early, ID, and missing-ID filters", () => {
    const remote = { id: "1", title: "Engineer", location: "Remote, India" };
    const local = { id: "2", title: "Engineer", location: "Pune, India" };
    const manager = { id: "3", title: "Manager", location: "Remote, India" };

    const result = selectListingsForHydration({
      listings: [remote, local, manager],
      filters: { country: "India", city: "Remote", titleKeywords: ["Engineer"] },
      existingExternalIds: new Set(["job-2"]),
      toFilterable: (listing) => listing,
      getExternalId: (listing) => `job-${listing.id}`,
    });

    expect(result.listings).toEqual([remote]);
    expect(result.listings[0]).toBe(remote);
    expect(result.earlyFiltered).toEqual({ total: 2, city: 1, title: 1 });

    const stable = { id: "1" };
    const missing = { id: "" };
    expect(selectListingsForHydration({
      listings: [stable, missing],
      existingExternalIds: new Set(["other-id"]),
      toFilterable: () => ({}),
      getExternalId: (listing) => listing.id || null,
    }).listings).toEqual([stable]);
  });
});

describe("country metadata from bulk responses", () => {
  const filters = new DefaultFilterService();

  it("uses Ashby structured primary and secondary countries without requiring city-name guesses", async () => {
    const scraper = new AshbyScraper(createHttpClientStub({
      fetch: async () => Response.json({
        jobs: [{
          id: "one",
          title: "Engineer",
          jobUrl: "https://jobs.ashbyhq.com/acme/one",
          location: "Head office",
          address: { postalAddress: { addressCountry: "USA" } },
          secondaryLocations: [{ location: "New office", address: { addressCountry: "IND" } }],
        }],
      }),
    }));
    const result = await scraper.scrape("https://jobs.ashbyhq.com/acme");
    expect(result.outcome).toBe("success");
    expect(filters.matchesFilters(result.jobs[0], { country: "India" })).toBe(true);
    expect(filters.matchesFilters(result.jobs[0], { country: "United States" })).toBe(true);
  });

  it("retains advertised Greenhouse office locations while preserving the original display location", async () => {
    const scraper = new GreenhouseScraper(createHttpClientStub({
      fetch: async () => Response.json({
        jobs: [{
          id: 1,
          title: "Engineer",
          absolute_url: "https://example.com/job",
          location: { name: "Multiple Locations" },
          offices: [{ name: "Headquarters", location: "United States" }, { name: "New office", location: "India" }],
        }],
      }),
    }));
    const result = await scraper.scrape("https://boards.greenhouse.io/acme");
    expect(result.jobs[0].location).toBe("Multiple Locations");
    expect(result.jobs[0].locations).toContain("India");
    expect(filters.matchesFilters(result.jobs[0], { country: "India" })).toBe(true);
  });

  it("keeps globally eligible remote descriptions eligible when a primary country is also provided", () => {
    const country = sourceCountryHint(["USA"], ["Remote"]);
    expect(filters.matchesFilters({
      externalId: "one",
      title: "Engineer",
      url: "https://example.com/one",
      location: "Remote",
      country,
    }, { country: "India" })).toBe(true);
    expect(readAddressCountry(null)).toBeUndefined();
    expect(readAddressCountry({ postalAddress: { addressCountry: 123 } })).toBeUndefined();
  });
});
