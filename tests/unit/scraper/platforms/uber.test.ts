import { describe, expect, it, vi } from "vitest";

import { UberScraper } from "@/lib/scraper/platforms/uber";
import { createHttpClientStub } from "@test/helpers/scraper-clients";

interface TestListing {
  id: number;
  title: string;
  location?: string;
  category?: string;
}

function createListingPayload(
  jobs: TestListing[],
  totalJobs: number,
  offset: number,
  limit: number
) {
  return {
    count: 1,
    hasMore: false,
    items: [
      {
        Limit: limit,
        Offset: offset,
        TotalJobsCount: totalJobs,
        requisitionList: jobs.map((job) => ({
          Id: String(job.id),
          Title: job.title,
          PrimaryLocation: job.location ?? "Bengaluru, Karnataka, India",
          PrimaryLocationCountry: "IN",
          PostedDate: "2026-08-25",
          WorkplaceType: "",
          Category: job.category ?? null,
          Department: null,
          Organization: null,
          otherWorkLocations: [] as Array<{ LocationName?: string }>,
          secondaryLocations: [] as Array<{ LocationName?: string }>,
        })),
      },
    ],
  };
}

function createDetailPayload(id: number) {
  return {
    count: 1,
    items: [
      {
        Id: String(id),
        Title: `Role ${id}`,
        PrimaryLocation: "Bengaluru, Karnataka, India",
        ExternalDescriptionStr:
          "<h2>About the role</h2><p>Build dependable systems.</p>",
        ExternalResponsibilitiesStr: "",
        ExternalQualificationsStr: "",
        ShortDescriptionStr: "",
        Category: "Engineering",
        Department: null,
        Organization: null,
        WorkplaceType: "",
      },
    ],
  };
}

function getFinder(url: string): string {
  return new URL(url).searchParams.get("finder") ?? "";
}

function getOffset(url: string): number {
  return Number(getFinder(url).match(/(?:^|,)offset=(\d+)/)?.[1] ?? 0);
}

function getDetailId(url: string): number {
  return Number(getFinder(url).match(/Id="(\d+)"/)?.[1]);
}

describe("UberScraper", () => {
  it("paginates the official Oracle careers API and hydrates details", async () => {
    const listings = [
      { id: 1, title: "Role 1" },
      { id: 2, title: "Role 2" },
      { id: 3, title: "Role 3" },
    ];
    const fetchMock = vi.fn(async (url: string) => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith("recruitingCEJobRequisitionDetails")) {
        return Response.json(createDetailPayload(getDetailId(url)));
      }
      const offset = getOffset(url);
      return Response.json(
        createListingPayload(listings.slice(offset, offset + 2), 3, offset, 2)
      );
    });
    const scraper = new UberScraper(createHttpClientStub({ fetch: fetchMock }), {
      listingPageSize: 2,
      detailDelayMs: 0,
    });

    const result = await scraper.scrape(
      "https://www.uber.com/in/en/careers/list/"
    );

    expect(result).toMatchObject({
      outcome: "success",
      totalListings: 3,
      listingCompleteness: "complete",
      openExternalIds: ["uber-1", "uber-2", "uber-3"],
    });
    expect(result.jobs).toHaveLength(3);
    expect(result.jobs[0]).toMatchObject({
      externalId: "uber-1",
      title: "Role 1",
      location: "Bengaluru, Karnataka, India",
      department: "Engineering",
      descriptionFormat: "markdown",
      url: "https://jobs.uber.com/en/jobs/1/",
    });
    expect(result.jobs[0]?.postedDate?.toISOString()).toBe(
      "2026-08-25T00:00:00.000Z"
    );

    const listingCalls = fetchMock.mock.calls
      .map(([url]) => new URL(String(url)))
      .filter((url) => url.pathname.endsWith("recruitingCEJobRequisitions"));
    expect(listingCalls).toHaveLength(2);
    expect(listingCalls.map((url) => getOffset(url.toString())).sort()).toEqual([
      0, 2,
    ]);
    expect(
      listingCalls.every(
        (url) =>
          url.hostname === "iaziqy.fa.ocs.oraclecloud.com" &&
          getFinder(url.toString()).includes("siteNumber=CX_1") &&
          getFinder(url.toString()).includes("limit=2")
      )
    ).toBe(true);
  });

  it("hydrates only new jobs while retaining every authoritative open ID", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith("recruitingCEJobRequisitionDetails")) {
        return Response.json(createDetailPayload(getDetailId(url)));
      }
      return Response.json(
        createListingPayload(
          [
            { id: 1, title: "Existing" },
            { id: 2, title: "New" },
          ],
          2,
          0,
          200
        )
      );
    });
    const scraper = new UberScraper(createHttpClientStub({ fetch: fetchMock }), {
      detailDelayMs: 0,
    });

    const result = await scraper.scrape("https://jobs.uber.com/en/jobs/", {
      existingExternalIds: new Set(["uber-1"]),
    });

    expect(result.openExternalIds).toEqual(["uber-1", "uber-2"]);
    expect(result.jobs.map((job) => job.externalId)).toEqual(["uber-2"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retains successful pages and reports the exact failed offset", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const offset = getOffset(url);
      if (offset === 2) return new Response("unavailable", { status: 503 });
      return Response.json(
        createListingPayload(
          [
            { id: 1, title: "Role 1" },
            { id: 2, title: "Role 2" },
          ],
          3,
          0,
          2
        )
      );
    });
    const scraper = new UberScraper(createHttpClientStub({ fetch: fetchMock }), {
      listingPageSize: 2,
    });

    const result = await scraper.scrape("https://jobs.uber.com/en/jobs/", {
      existingExternalIds: new Set(["uber-1", "uber-2"]),
    });

    expect(result).toMatchObject({
      outcome: "partial",
      totalListings: 2,
      listingCompleteness: "partial",
      openExternalIds: ["uber-1", "uber-2"],
    });
    if (result.outcome !== "partial") throw new Error("Expected a partial result");
    expect(result.issues?.[0]?.message).toContain("2 (HTTP 503)");
    expect(result.issues?.[0]?.message).toContain("received 2 of 3");
  });

  it("returns a parse error for an unrecognized API payload", async () => {
    const scraper = new UberScraper(
      createHttpClientStub({
        fetch: vi.fn(async () => Response.json({ jobs: [] })),
      })
    );

    const result = await scraper.scrape("https://jobs.uber.com/en/jobs/");

    expect(result).toMatchObject({
      outcome: "error",
      error: { code: "parse_error", retryable: false },
    });
  });

  it("retains listing data and reports partial when a detail call is blocked", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith("recruitingCEJobRequisitionDetails")) {
        return new Response("blocked", { status: 403 });
      }
      return Response.json(
        createListingPayload(
          [{ id: 1, title: "Engineer", category: "Engineering" }],
          1,
          0,
          200
        )
      );
    });
    const scraper = new UberScraper(createHttpClientStub({ fetch: fetchMock }), {
      detailDelayMs: 0,
    });

    const result = await scraper.scrape("https://jobs.uber.com/en/jobs/");

    expect(result).toMatchObject({
      outcome: "success",
      listingCompleteness: "complete",
    });
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]).toMatchObject({
      externalId: "uber-1",
      department: "Engineering",
    });
    // A single failed detail degrades to a warning instead of failing the board.
    const detailWarning = "issues" in result ? result.issues?.[0]?.message : undefined;
    expect(detailWarning).toContain("listing data was retained");
  });

  it("retries empty Uber detail descriptions once and retains listing fallback if still empty", async () => {
    let detailAttempts = 0;
    const emptyDetail = {
      count: 1,
      items: [
        {
          Id: "1",
          Title: "Role 1",
          PrimaryLocation: "Bengaluru, Karnataka, India",
          ExternalDescriptionStr: "",
          ExternalResponsibilitiesStr: "",
          ExternalQualificationsStr: "",
          ShortDescriptionStr: "",
          Category: "Engineering",
        },
      ],
    };
    const fetchMock = vi.fn(async (url: string) => {
      if (new URL(url).pathname.endsWith("recruitingCEJobRequisitionDetails")) {
        detailAttempts += 1;
        return detailAttempts === 1
          ? Response.json(emptyDetail)
          : Response.json(createDetailPayload(1));
      }
      return Response.json(
        createListingPayload([{ id: 1, title: "Role 1", category: "Engineering" }], 1, 0, 200)
      );
    });
    const scraper = new UberScraper(createHttpClientStub({ fetch: fetchMock }), {
      detailDelayMs: 0,
    });

    const recovered = await scraper.scrape("https://jobs.uber.com/en/jobs/");
    expect(detailAttempts).toBe(2);
    expect(recovered).toMatchObject({ outcome: "success", listingCompleteness: "complete" });
    expect(recovered.jobs[0]?.description).toContain("Build dependable systems.");

    let persistentEmptyAttempts = 0;
    const stillEmptyScraper = new UberScraper(
      createHttpClientStub({
        fetch: vi.fn(async (url: string) => {
          if (new URL(url).pathname.endsWith("recruitingCEJobRequisitionDetails")) {
            persistentEmptyAttempts += 1;
            return Response.json(emptyDetail);
          }
          return Response.json(
            createListingPayload(
              [
                { id: 1, title: "Role 1", category: "Engineering" },
                { id: 2, title: "Role 2", category: "Engineering" },
              ],
              2,
              0,
              200
            )
          );
        }),
      }),
      { detailDelayMs: 0 }
    );
    const failed = await stillEmptyScraper.scrape("https://jobs.uber.com/en/jobs/");
    expect(persistentEmptyAttempts).toBe(4);
    expect(failed.outcome).toBe("partial");
    expect(failed.jobs).toHaveLength(2);
    expect(failed.jobs[0]?.description).toBeUndefined();
    expect(failed.jobs[0]?.department).toBe("Engineering");
  });

  it("preserves and dedupes primary, secondary, and other work locations across listing and detail", async () => {
    const listingPayload = createListingPayload(
      [{ id: 1, title: "Staff Engineer", location: "Bengaluru, Karnataka, India" }],
      1,
      0,
      200
    );
    listingPayload.items[0]!.requisitionList[0]!.secondaryLocations = [
      { LocationName: "Hyderabad, Telangana, India" },
      { LocationName: "bengaluru, karnataka, india" },
    ];
    listingPayload.items[0]!.requisitionList[0]!.otherWorkLocations = [
      { LocationName: "San Francisco, CA, United States" },
    ];
    const detailPayload = {
      ...createDetailPayload(1),
      items: [
        {
          ...createDetailPayload(1).items[0],
          PrimaryLocation: "Bengaluru, Karnataka, India",
          secondaryLocations: [{ LocationName: "New York, NY, United States" }],
          otherWorkLocations: [{ LocationName: "Hyderabad, Telangana, India" }],
        },
      ],
    };

    const scraper = new UberScraper(
      createHttpClientStub({
        fetch: vi.fn(async (url: string) =>
          new URL(url).pathname.endsWith("recruitingCEJobRequisitionDetails")
            ? Response.json(detailPayload)
            : Response.json(listingPayload)
        ),
      }),
      { detailDelayMs: 0 }
    );

    const result = await scraper.scrape("https://jobs.uber.com/en/jobs/");
    expect(result.outcome).toBe("success");
    expect(result.jobs[0]?.locations).toEqual([
      "Bengaluru, Karnataka, India",
      "Hyderabad, Telangana, India",
      "New York, NY, United States",
      "San Francisco, CA, United States",
    ]);
    expect(result.jobs[0]?.location).toBe(
      "Bengaluru, Karnataka, India | Hyderabad, Telangana, India | New York, NY, United States | San Francisco, CA, United States"
    );
    expect(result.jobs[0]?.country).toContain("India");
    expect(result.jobs[0]?.country).toContain("New York, NY, United States");
    expect(result.jobs[0]?.country).toContain("San Francisco, CA, United States");
  });

  it("preserves Retry-After on initial listing 429", async () => {
    const scraper = new UberScraper(
      createHttpClientStub({
        fetch: vi.fn(
          async () =>
            new Response("Too Many Requests", {
              status: 429,
              headers: { "Retry-After": "18" },
            })
        ),
      })
    );
    await expect(scraper.scrape("https://jobs.uber.com/en/jobs/")).resolves.toMatchObject({
      outcome: "error",
      error: {
        code: "rate_limited",
        statusCode: 429,
        retryAfterMs: 18_000,
        retryable: true,
      },
    });
  });
});
