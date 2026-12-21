import { describe, expect, it, vi } from "vitest";

import { GoogleScraper } from "@/lib/scraper/platforms/google";
import { createHttpClientStub } from "@test/helpers/scraper-clients";

describe("GoogleScraper", () => {
  it("collects openExternalIds from all list pages while early filtering reduces detail fetches", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/jobs/results") && !url.includes("/jobs/results/")) {
        const page = new URL(url).searchParams.get("page");
        if (page === "2") {
          return new Response(
            `
              <html><body>
                <a href="/about/careers/applications/jobs/results/3-role-three">Role Three</a>
              </body></html>
            `,
            { status: 200, headers: { "Content-Type": "text/html" } }
          );
        }

        return new Response(
          `
            <html><body>
              <a href="jobs/results/1-role-one">Role One</a>
              <a href="jobs/results/2-role-two">Role Two</a>
              <a href="/about/careers/applications/jobs/results?page=2">Next</a>
            </body></html>
          `,
          { status: 200, headers: { "Content-Type": "text/html" } }
        );
      }

      if (url.includes("/jobs/results/1-role-one")) {
        return new Response(
          `
            <main>
              <h2>Role One</h2>
              <h3>About the job</h3>
              <p>Build products.</p>
              <h3>Minimum qualifications</h3>
              <p>CS degree.</p>
            </main>
          `,
          { status: 200, headers: { "Content-Type": "text/html" } }
        );
      }

      return new Response("not found", { status: 404 });
    });

    const scraper = new GoogleScraper(createHttpClientStub({ fetch: fetchMock }), {
      detailDelayMs: 0,
    });
    const result = await scraper.scrape(
      "https://www.google.com/about/careers/applications/jobs/results?location=India",
      { filters: { titleKeywords: ["role one"] } }
    );

    expect(result.outcome).not.toBe("error");
    expect(result.outcome).toBe("success");
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.externalId).toBe("google-1");
    expect(result.openExternalIds).toEqual(["google-1", "google-2", "google-3"]);
    expect(result.listingCompleteness).toBe("complete");

    const detailCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes("/jobs/results/1-role-one")
    );
    expect(detailCalls).toHaveLength(1);
  });

  it("returns partial when detail fetch fails but list succeeds", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/jobs/results") && !url.includes("/jobs/results/")) {
        return new Response(
          `
            <html><body>
              <a href="/about/careers/applications/jobs/results/10-role-ten">Role Ten</a>
            </body></html>
          `,
          { status: 200, headers: { "Content-Type": "text/html" } }
        );
      }

      return new Response("upstream error", { status: 500 });
    });

    const scraper = new GoogleScraper(createHttpClientStub({ fetch: fetchMock }), {
      detailDelayMs: 0,
    });
    const result = await scraper.scrape(
      "https://www.google.com/about/careers/applications/jobs/results?location=India"
    );

    expect(result.outcome).not.toBe("error");
    expect(result.outcome).toBe("partial");
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.externalId).toBe("google-10");
    expect(result.jobs[0]?.description).toBeUndefined();
    expect(result.openExternalIds).toEqual(["google-10"]);
    expect(result.listingCompleteness).toBe("complete");
  });

  it("normalizes generic Google careers URLs to the jobs listing endpoint", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/jobs/results") && !url.includes("/jobs/results/")) {
        return new Response(
          `
            <html><body>
              <a href="/about/careers/applications/jobs/results/20-role-twenty">Role Twenty</a>
            </body></html>
          `,
          { status: 200, headers: { "Content-Type": "text/html" } }
        );
      }

      if (url.includes("/jobs/results/20-role-twenty")) {
        return new Response(
          `
            <main>
              <h2>Role Twenty</h2>
              <h3>About the job</h3>
              <p>Build systems.</p>
            </main>
          `,
          { status: 200, headers: { "Content-Type": "text/html" } }
        );
      }

      return new Response("not found", { status: 404 });
    });

    const scraper = new GoogleScraper(createHttpClientStub({ fetch: fetchMock }), {
      detailDelayMs: 0,
    });
    const result = await scraper.scrape("https://www.google.com/about/careers");

    expect(result.outcome).not.toBe("error");
    expect(result.jobs[0]?.externalId).toBe("google-20");
  });

  it("rejects a 200 challenge page instead of treating it as an empty board", async () => {
    const fetchMock = vi.fn(async () =>
      new Response("<html><body>Verify you are human</body></html>", { status: 200 })
    );
    const scraper = new GoogleScraper(createHttpClientStub({ fetch: fetchMock }));

    const result = await scraper.scrape(
      "https://www.google.com/about/careers/applications/jobs/results"
    );

    expect(result).toMatchObject({
      outcome: "error",
      listingCompleteness: "unknown",
      error: { code: "parse_error" },
    });
  });

  it("accepts an explicit empty-state page as authoritative", async () => {
    const fetchMock = vi.fn(async () =>
      new Response("<html><main>No matching jobs found</main></html>", { status: 200 })
    );
    const scraper = new GoogleScraper(createHttpClientStub({ fetch: fetchMock }));

    const result = await scraper.scrape(
      "https://www.google.com/about/careers/applications/jobs/results"
    );

    expect(result).toMatchObject({
      outcome: "success",
      totalListings: 0,
      openExternalIds: [],
      listingCompleteness: "complete",
    });
  });

  it("keeps earlier jobs but marks the listing partial when a later page is a challenge", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const page = new URL(url).searchParams.get("page");
      if (url.includes("/jobs/results") && !url.includes("/jobs/results/")) {
        if (page === "2") {
          return new Response("<html><body>Verify you are human</body></html>", {
            status: 200,
          });
        }
        return new Response(
          `<a href="/about/careers/applications/jobs/results/40-role-forty">Role Forty</a>
           <a href="/about/careers/applications/jobs/results?page=2">Next</a>`,
          { status: 200 }
        );
      }
      return new Response("<main><h3>About the job</h3><p>Build things.</p></main>", {
        status: 200,
      });
    });
    const scraper = new GoogleScraper(createHttpClientStub({ fetch: fetchMock }), { detailDelayMs: 0 });

    const result = await scraper.scrape(
      "https://www.google.com/about/careers/applications/jobs/results"
    );

    expect(result).toMatchObject({
      outcome: "partial",
      totalListings: 1,
      listingCompleteness: "partial",
    });
    expect(result.jobs).toHaveLength(1);
  });

  it("marks listings partial when pagination exceeds the configured safety cap", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/jobs/results") && !url.includes("/jobs/results/")) {
        return new Response(
          `<a href="/about/careers/applications/jobs/results/50-role-fifty">Role Fifty</a>
           <a href="/about/careers/applications/jobs/results?page=2">Next</a>`,
          { status: 200 }
        );
      }
      return new Response("<main><h3>About the job</h3><p>Build things.</p></main>", {
        status: 200,
      });
    });
    const scraper = new GoogleScraper(createHttpClientStub({ fetch: fetchMock }), {
      detailDelayMs: 0,
      maxPages: 1,
    });

    const result = await scraper.scrape(
      "https://www.google.com/about/careers/applications/jobs/results"
    );

    expect(result).toMatchObject({
      outcome: "partial",
      totalListings: 1,
      listingCompleteness: "partial",
    });
    expect(fetchMock.mock.calls.some(([calledUrl]) => new URL(calledUrl).searchParams.get("page") === "2")).toBe(false);
  });

  it("returns invalid_url before making a request for malformed source input", async () => {
    const fetchMock = vi.fn();
    const scraper = new GoogleScraper(createHttpClientStub({ fetch: fetchMock }));

    const result = await scraper.scrape("not a URL");

    expect(result).toMatchObject({ outcome: "error", error: { code: "invalid_url" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("classifies an HTTP listing failure through the shared status policy", async () => {
    const fetchMock = vi.fn(async () => new Response("not found", { status: 404 }));
    const scraper = new GoogleScraper(createHttpClientStub({ fetch: fetchMock }));

    const result = await scraper.scrape(
      "https://www.google.com/about/careers/applications/jobs/results"
    );

    expect(result).toMatchObject({
      outcome: "error",
      error: { code: "board_not_found", statusCode: 404, retryable: false },
    });
  });

  it("propagates 429 during detail hydration without continuing to remaining listings", async () => {
    let detailCalls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/jobs/results") && !url.includes("/jobs/results/")) {
        return new Response(
          `<html><body>
            <a href="/about/careers/applications/jobs/results/1-role-one">Role One</a>
            <a href="/about/careers/applications/jobs/results/2-role-two">Role Two</a>
          </body></html>`,
          { status: 200, headers: { "Content-Type": "text/html" } }
        );
      }
      detailCalls += 1;
      return new Response("Too Many Requests", {
        status: 429,
        headers: { "Retry-After": "15" },
      });
    });

    const scraper = new GoogleScraper(createHttpClientStub({ fetch: fetchMock }), {
      detailBatchSize: 1,
      detailDelayMs: 0,
    });
    const result = await scraper.scrape(
      "https://www.google.com/about/careers/applications/jobs/results"
    );

    expect(result).toMatchObject({
      outcome: "error",
      error: { code: "rate_limited", statusCode: 429, retryAfterMs: 15_000 },
    });
    expect(detailCalls).toBe(1);
  });

  it("retains diagnostic issues from non-deferrable detail hydration errors", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/jobs/results") && !url.includes("/jobs/results/")) {
        return new Response(
          `<html><body>
            <a href="/about/careers/applications/jobs/results/1-role-one">Role One</a>
          </body></html>`,
          { status: 200, headers: { "Content-Type": "text/html" } }
        );
      }
      throw new Error("socket reset on detail fetch");
    });

    const scraper = new GoogleScraper(createHttpClientStub({ fetch: fetchMock }), {
      detailBatchSize: 1,
      detailDelayMs: 0,
    });
    const result = await scraper.scrape(
      "https://www.google.com/about/careers/applications/jobs/results"
    );

    expect(result.outcome).toBe("partial");
    if (result.outcome !== "partial") return;
    expect(result.issues?.some((issue) => issue.message.includes("socket reset"))).toBe(true);
  });

  it("preserves Retry-After on first-page 429 and propagates later-page 429/challenge", async () => {
    const firstPageRateLimited = new GoogleScraper(
      createHttpClientStub({
        fetch: vi.fn(
          async () =>
            new Response("Too Many Requests", {
              status: 429,
              headers: { "Retry-After": "35" },
            })
        ),
      })
    );
    await expect(
      firstPageRateLimited.scrape(
        "https://www.google.com/about/careers/applications/jobs/results"
      )
    ).resolves.toMatchObject({
      outcome: "error",
      error: {
        code: "rate_limited",
        statusCode: 429,
        retryAfterMs: 35_000,
        retryable: true,
      },
    });

    const laterPageFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          `<a href="/about/careers/applications/jobs/results/1-role-one">Role One</a>
           <a href="/about/careers/applications/jobs/results?page=2">2</a>
           <a href="/about/careers/applications/jobs/results?page=3">3</a>`,
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response("Too Many Requests", {
          status: 429,
          headers: { "Retry-After": "20" },
        })
      );
    const laterPageScraper = new GoogleScraper(
      createHttpClientStub({ fetch: laterPageFetch }),
      { detailDelayMs: 0 }
    );

    await expect(
      laterPageScraper.scrape(
        "https://www.google.com/about/careers/applications/jobs/results"
      )
    ).resolves.toMatchObject({
      outcome: "error",
      error: {
        code: "rate_limited",
        statusCode: 429,
        retryAfterMs: 20_000,
        retryable: true,
      },
    });
    expect(laterPageFetch).toHaveBeenCalledTimes(2);
  });
});
