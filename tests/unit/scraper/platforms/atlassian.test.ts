import { describe, expect, it, vi } from "vitest";

import { AtlassianScraper } from "@/lib/scraper/platforms/atlassian";
import { createHttpClientStub } from "@test/helpers/scraper-clients";

describe("AtlassianScraper", () => {
  it("filters by source URL query and uses listing description fields without details call", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/endpoint/careers/listings")) {
        return new Response(
          JSON.stringify([
            {
              id: 101,
              title: "Software Engineer",
              category: "Engineering",
              locations: ["Bengaluru, India"],
              overview: "<p>Build cloud products.</p>",
              responsibilities: "<ul><li>Ship features</li></ul>",
            },
            {
              id: 102,
              title: "Account Executive",
              category: "Sales",
              locations: ["Sydney, Australia"],
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      return new Response("not found", { status: 404 });
    });

    const scraper = new AtlassianScraper(createHttpClientStub({ fetch: fetchMock }), {
      detailDelayMs: 0,
    });
    const result = await scraper.scrape(
      "https://www.atlassian.com/company/careers/all-jobs?team=Engineering&location=India&search=Software"
    );

    expect(result.outcome).not.toBe("error");
    expect(result.outcome).toBe("success");
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.externalId).toBe("atlassian-101");
    expect(result.jobs[0]?.url).toBe("https://www.atlassian.com/company/careers/details/101");
    expect(result.jobs[0]?.description).toBeDefined();
    expect(result.openExternalIds).toEqual(["atlassian-101"]);

    const detailCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes("/endpoint/careers/details/")
    );
    expect(detailCalls).toHaveLength(0);
  });

  it("returns partial when details fetch fails for listings missing text fields", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/endpoint/careers/listings")) {
        return new Response(
          JSON.stringify([
            {
              id: 201,
              title: "Backend Engineer",
              category: "Engineering",
              locations: ["Bengaluru, India"],
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (url.includes("/endpoint/careers/details/201")) {
        return new Response("upstream error", { status: 500 });
      }

      return new Response("not found", { status: 404 });
    });

    const scraper = new AtlassianScraper(createHttpClientStub({ fetch: fetchMock }), {
      detailDelayMs: 0,
    });
    const result = await scraper.scrape("https://www.atlassian.com/company/careers/all-jobs");

    expect(result.outcome).not.toBe("error");
    expect(result.outcome).toBe("partial");
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.externalId).toBe("atlassian-201");
    expect(result.jobs[0]?.description).toBeUndefined();
    expect(result.openExternalIds).toEqual(["atlassian-201"]);
    expect(result.listingCompleteness).toBe("complete");
  });

  it("accepts detail payloads that rely on the listing for identity fields", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/endpoint/careers/listings")) {
        return new Response(JSON.stringify([{ id: 250, title: "Platform Engineer" }]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/endpoint/careers/details/250")) {
        return new Response(JSON.stringify({ overview: "<p>Build the platform.</p>" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    });
    const scraper = new AtlassianScraper(createHttpClientStub({ fetch: fetchMock }), { detailDelayMs: 0 });

    const result = await scraper.scrape("https://www.atlassian.com/company/careers/all-jobs");

    expect(result).toMatchObject({ outcome: "success", totalListings: 1 });
    expect(result.jobs[0]?.description).toContain("Build the platform.");
  });

  it("supports generic Atlassian careers URLs", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/endpoint/careers/listings")) {
        return new Response(
          JSON.stringify([
            {
              id: 301,
              title: "Security Engineer",
              category: "Engineering",
              locations: ["Bengaluru, India"],
              overview: "<p>Protect products.</p>",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      return new Response("not found", { status: 404 });
    });

    const scraper = new AtlassianScraper(createHttpClientStub({ fetch: fetchMock }), {
      detailDelayMs: 0,
    });
    const result = await scraper.scrape("https://www.atlassian.com/company/careers");

    expect(result.outcome).not.toBe("error");
    expect(result.jobs[0]?.externalId).toBe("atlassian-301");
  });

  it("rejects records without a supported identifier and title", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ jobs: [{ unexpected: "shape" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    const scraper = new AtlassianScraper(createHttpClientStub({ fetch: fetchMock }));

    const result = await scraper.scrape(
      "https://www.atlassian.com/company/careers/all-jobs"
    );

    expect(result).toMatchObject({
      outcome: "error",
      listingCompleteness: "unknown",
      error: { code: "parse_error" },
    });
  });

  it("returns invalid_url without fetching for malformed source input", async () => {
    const fetchMock = vi.fn();
    const scraper = new AtlassianScraper(createHttpClientStub({ fetch: fetchMock }));

    const result = await scraper.scrape("not a URL");

    expect(result).toMatchObject({ outcome: "error", error: { code: "invalid_url" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("propagates 429 during detail hydration without continuing to remaining listings", async () => {
    let detailCalls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/endpoint/careers/listings")) {
        return new Response(
          JSON.stringify([
            { id: 1, title: "Role 1" },
            { id: 2, title: "Role 2" },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      detailCalls += 1;
      return new Response("Too Many Requests", {
        status: 429,
        headers: { "Retry-After": "12" },
      });
    });

    const scraper = new AtlassianScraper(createHttpClientStub({ fetch: fetchMock }), {
      detailBatchSize: 1,
      detailDelayMs: 0,
    });
    const result = await scraper.scrape("https://www.atlassian.com/company/careers/all-jobs");

    expect(result).toMatchObject({
      outcome: "error",
      error: { code: "rate_limited", statusCode: 429, retryAfterMs: 12_000 },
    });
    expect(detailCalls).toBe(1);
  });

  it("retains diagnostic issues from non-deferrable detail hydration errors", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/endpoint/careers/listings")) {
        return new Response(
          JSON.stringify([{ id: 1, title: "Role 1" }]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("not-json", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const scraper = new AtlassianScraper(createHttpClientStub({ fetch: fetchMock }), {
      detailBatchSize: 1,
      detailDelayMs: 0,
    });
    const result = await scraper.scrape("https://www.atlassian.com/company/careers/all-jobs");

    expect(result.outcome).toBe("partial");
    if (result.outcome !== "partial") return;
    expect(result.issues?.length).toBeGreaterThan(0);
  });

  it("treats an uncorroborated empty Atlassian feed as incomplete/non-authoritative for archival", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    const scraper = new AtlassianScraper(createHttpClientStub({ fetch: fetchMock }));

    const result = await scraper.scrape("https://www.atlassian.com/company/careers/all-jobs");

    expect(result).toMatchObject({
      outcome: "partial",
      jobs: [],
      totalListings: 0,
      openExternalIds: [],
      listingCompleteness: "unknown",
    });
    if (result.outcome !== "partial") return;
    expect(result.issues?.[0]?.message).toContain("uncorroborated empty feed");
  });

  it("treats a zero-match source URL filter on a non-empty feed as complete", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify([
          {
            id: 101,
            title: "Software Engineer",
            category: "Engineering",
            locations: ["Bengaluru, India"],
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    const scraper = new AtlassianScraper(createHttpClientStub({ fetch: fetchMock }));

    const result = await scraper.scrape(
      "https://www.atlassian.com/company/careers/all-jobs?team=Legal"
    );

    expect(result).toMatchObject({
      outcome: "success",
      jobs: [],
      totalListings: 0,
      openExternalIds: [],
      listingCompleteness: "complete",
    });
  });
});
