import type { Page } from "playwright";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { IBrowserClient } from "@/lib/scraper/infrastructure/browser-client";
import {
  FetchHttpClient,
  HttpError,
  type HttpRequestOptions,
  type IHttpClient,
} from "@/lib/scraper/infrastructure/http-client";
import { WorkdayScraper } from "@/lib/scraper/platforms/workday";
import { createHttpClientStub } from "@test/helpers/scraper-clients";

function listing(id: number) {
  return {
    title: `Engineer ${id}`,
    externalPath: `/job/REQ-${id}`,
    locationsText: "India",
    postedOn: "2026-08-20",
    remoteType: "Hybrid",
    bulletFields: [],
  };
}

function detail(id: string) {
  return {
    jobPostingInfo: {
      jobDescription: "<p>Build reliable systems.</p>",
      timeType: "Full time",
      externalUrl: `https://acme.wd5.myworkdayjobs.com/Acme/job/${id}`,
    },
  };
}

function browserClient(bootstrap: (
  url: string
) => Promise<{
  baseUrl: string;
  cookies: string;
  csrfToken?: string;
} | null> = vi.fn(async () => ({
  baseUrl: "https://acme.wd5.myworkdayjobs.com",
  cookies: "session=fresh",
  csrfToken: "csrf-fresh",
}))): IBrowserClient {
  return {
    bootstrap,
    withBrowser: vi.fn(async () => {
      throw new Error("not used");
    }),
    close: vi.fn(async () => undefined),
  };
}

function directHttpClient(): IHttpClient {
  return createHttpClientStub({
    post: vi.fn(async () => ({ total: 2, jobPostings: [listing(1), listing(2)] })) as IHttpClient["post"],
    get: vi.fn(async (url: string) => detail(url.split("/").pop() ?? "")) as IHttpClient["get"],
  });
}

describe("WorkdayScraper", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([false, true])("bounds browser challenge recovery, persistent=%s", async (persistent) => {
    const values = new Map<string, unknown>();
    const state = { get: (key: string) => values.get(key),
      set: (key: string, value: unknown) => { values.set(key, value); },
      delete: (key: string) => { values.delete(key); } };
    const challenge = () => new Response("challenge", { status: 429, headers: { "cf-mitigated": "challenge" } });
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(challenge());
    if (persistent) fetchMock.mockImplementation(async () => challenge());
    else fetchMock.mockResolvedValueOnce(Response.json({ total: 1, jobPostings: [listing(1)] }))
      .mockResolvedValueOnce(Response.json(detail("REQ-1")));
    vi.stubGlobal("fetch", fetchMock);
    const evaluate = vi.fn(async (fn, args) => fn(args));
    const page = {
      goto: vi.fn(async () => null),
      url: () => "https://acme.wd5.myworkdayjobs.com/Acme",
      waitForTimeout: vi.fn(async () => undefined),
      evaluate,
    } as unknown as Page;
    const browser = browserClient();
    vi.mocked(browser.withBrowser).mockImplementation(async (callback) => callback(page));
    const result = await new WorkdayScraper(new FetchHttpClient({}, state), browser,
      { listDelayMs: 0 }, state).scrape("https://acme.wd5.myworkdayjobs.com/Acme");
    expect(browser.withBrowser).toHaveBeenCalledTimes(1);
    expect(browser.bootstrap).not.toHaveBeenCalled();
    expect([...values.keys()].filter((key) => key.startsWith("cooldown:"))).toEqual([]);
    if (persistent) {
      expect(result).toMatchObject({ outcome: "error", error: { code: "browser_challenge", retryable: false } });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } else {
      expect(result).toMatchObject({ outcome: "success", listingCompleteness: "complete" });
      expect(result.jobs).toHaveLength(1);
      // Page inspection evaluates without arguments; API traffic passes args.
      expect(evaluate.mock.calls.filter(([, args]) => args !== undefined)).toHaveLength(2);
    }
  });

  it("reports an off-host Workday redirect without attempting in-page requests", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("challenge", {
        status: 429, headers: { "cf-mitigated": "challenge" },
      }));
    vi.stubGlobal("fetch", fetchMock);
    const evaluate = vi.fn();
    const page = {
      goto: vi.fn(async () => null),
      url: () => "https://community.workday.com/maintenance-page?d=3&s=1&e=1&o=",
      waitForTimeout: vi.fn(async () => undefined),
      evaluate,
    } as unknown as Page;
    const browser = browserClient();
    vi.mocked(browser.withBrowser).mockImplementation(async (callback) => callback(page));

    const result = await new WorkdayScraper(new FetchHttpClient(), browser, { listDelayMs: 0 })
      .scrape("https://browserstack.wd3.myworkdayjobs.com/External");

    expect(result).toMatchObject({
      outcome: "error",
      error: { code: "board_not_found", retryable: false },
    });
    if (result.outcome !== "error") throw new Error("Expected an error result");
    expect(result.error.message).toContain("community.workday.com");
    expect(result.error.message).toContain("retired or temporarily unavailable");
    expect(browser.withBrowser).toHaveBeenCalledTimes(1);
    expect(evaluate).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps scraping when a challenged page still serves the API", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("challenge", {
        status: 429, headers: { "cf-mitigated": "challenge" },
      }))
      .mockResolvedValueOnce(Response.json({ total: 1, jobPostings: [listing(1)] }))
      .mockResolvedValueOnce(Response.json(detail("REQ-1")));
    vi.stubGlobal("fetch", fetchMock);
    const evaluate = vi.fn(async (fn, args) => args === undefined
      ? { challenge: true, maintenance: false }
      : fn(args));
    const page = {
      goto: vi.fn(async () => null),
      url: () => "https://acme.wd5.myworkdayjobs.com/Acme",
      waitForTimeout: vi.fn(async () => undefined),
      evaluate,
    } as unknown as Page;
    const browser = browserClient();
    vi.mocked(browser.withBrowser).mockImplementation(async (callback) => callback(page));

    const result = await new WorkdayScraper(new FetchHttpClient(), browser, { listDelayMs: 0 })
      .scrape("https://acme.wd5.myworkdayjobs.com/Acme");

    expect(result).toMatchObject({ outcome: "success", listingCompleteness: "complete" });
    expect(result.jobs).toHaveLength(1);
    // The challenge page waited before the successful API request ran.
    expect(page.waitForTimeout).toHaveBeenCalled();
    expect(evaluate.mock.calls.filter(([, args]) => args !== undefined)).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("classifies an in-page transport failure as a browser challenge", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("challenge", {
        status: 429, headers: { "cf-mitigated": "challenge" },
      }));
    vi.stubGlobal("fetch", fetchMock);
    const evaluate = vi.fn(async (_fn, args) => {
      if (args === undefined) return { challenge: false, maintenance: false };
      throw new Error("page.evaluate: TypeError: Failed to fetch");
    });
    const page = {
      goto: vi.fn(async () => null),
      url: () => "https://acme.wd5.myworkdayjobs.com/Acme",
      waitForTimeout: vi.fn(async () => undefined),
      evaluate,
    } as unknown as Page;
    const browser = browserClient();
    vi.mocked(browser.withBrowser).mockImplementation(async (callback) => callback(page));

    const result = await new WorkdayScraper(new FetchHttpClient(), browser, { listDelayMs: 0 })
      .scrape("https://acme.wd5.myworkdayjobs.com/Acme");

    expect(result).toMatchObject({
      outcome: "error",
      error: { code: "browser_challenge", retryable: false },
    });
    if (result.outcome !== "error") throw new Error("Expected an error result");
    expect(result.error.message).toContain("blocked before reaching the API");
    expect(result.error.message).toContain("Failed to fetch");
  });

  it("treats an HTML maintenance response as a non-retryable source error", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      "<!DOCTYPE html><html><head><title>Workday is currently unavailable.</title></head></html>",
      { status: 200, headers: { "content-type": "text/html" } }
    ));
    vi.stubGlobal("fetch", fetchMock);
    const browser = browserClient();

    const result = await new WorkdayScraper(new FetchHttpClient(), browser, { listDelayMs: 0 })
      .scrape("https://acme.wd5.myworkdayjobs.com/Acme");

    expect(result).toMatchObject({
      outcome: "error",
      error: { code: "parse_error", retryable: false },
    });
    if (result.outcome !== "error") throw new Error("Expected an error result");
    expect(result.error.message).toContain("returned an HTML page");
    expect(browser.withBrowser).not.toHaveBeenCalled();
    // One request, no HTTP-client or browser-recovery retries.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("defers actual detail throttling instead of accepting empty descriptions", async () => {
    const http = directHttpClient();
    vi.mocked(http.get).mockRejectedValue(new HttpError(429, "Too Many Requests", "https://acme.wd5.myworkdayjobs.com/job/1",
      new Headers({ "retry-after": "90" })));
    const browser = browserClient();
    const result = await new WorkdayScraper(http, browser).scrape("https://acme.wd5.myworkdayjobs.com/Acme");
    expect(result).toMatchObject({ outcome: "error", error: { code: "rate_limited", retryAfterMs: 90_000 } });
    expect(http.get).toHaveBeenCalledTimes(1);
    expect(browser.withBrowser).not.toHaveBeenCalled();
  });

  it("serializes Workday companies across scraper instances", async () => {
    let finishFirst!: () => void;
    const pending = new Promise<void>((resolve) => { finishFirst = resolve; });
    const http = directHttpClient();
    vi.mocked(http.post).mockImplementationOnce(async () => {
      await pending;
      return { total: 0, jobPostings: [] };
    }).mockResolvedValue({ total: 0, jobPostings: [] });
    const first = new WorkdayScraper(http, browserClient()).scrape("https://acme.wd5.myworkdayjobs.com/Acme");
    await vi.waitFor(() => expect(http.post).toHaveBeenCalledTimes(1));
    const second = new WorkdayScraper(http, browserClient()).scrape("https://other.wd5.myworkdayjobs.com/Other");
    await Promise.resolve();
    expect(http.post).toHaveBeenCalledTimes(1);
    finishFirst();
    expect((await first).outcome).toBe("success");
    expect((await second).outcome).toBe("success");
    expect(http.post).toHaveBeenCalledTimes(2);
  });

  it("recovers a later-page challenge while keeping mixed listing snapshots unsafe for archival", async () => {
    const values = new Map<string, unknown>();
    const state = { get: (key: string) => values.get(key),
      set: (key: string, value: unknown) => { values.set(key, value); },
      delete: (key: string) => { values.delete(key); } };
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const offset = JSON.parse(String(init?.body)).offset as number;
      if (fetchMock.mock.calls.length === 2) return new Response("challenge", {
        status: 403, headers: { "cf-mitigated": "challenge" },
      });
      return Response.json({ total: 40, jobPostings: Array.from({ length: 20 }, (_, i) => listing(offset + i + 1)) });
    });
    vi.stubGlobal("fetch", fetchMock);
    const page = {
      goto: vi.fn(async () => null),
      url: () => "https://acme.wd5.myworkdayjobs.com/Acme",
      waitForTimeout: vi.fn(async () => undefined),
      evaluate: vi.fn(async (fn, args) => fn(args)),
    } as unknown as Page;
    const browser = browserClient();
    vi.mocked(browser.withBrowser).mockImplementation(async (callback) => callback(page));
    const result = await new WorkdayScraper(new FetchHttpClient({}, state), browser,
      { listDelayMs: 0 }, state).scrape("https://acme.wd5.myworkdayjobs.com/Acme", {
        existingExternalIds: new Set(Array.from({ length: 40 }, (_, i) => `workday-Acme-REQ-${i + 1}`)),
      });
    expect(result).toMatchObject({ outcome: "partial", listingCompleteness: "partial", totalListings: 40 });
    expect(browser.withBrowser).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("resumes saved pages after throttling and keeps mixed snapshots unsafe for archival", async () => {
    const values = new Map<string, unknown>();
    const state = { get: (key: string) => values.get(key),
      set: (key: string, value: unknown) => { values.set(key, value); },
      delete: (key: string) => { values.delete(key); } };
    let limited = true;
    const http = directHttpClient();
    const offsets: number[] = [];
    vi.mocked(http.post).mockImplementation(async (_url, body) => {
      const offset = (body as { offset: number }).offset;
      offsets.push(offset);
      if (offset === 40 && limited) throw new HttpError(429, "Too Many Requests", "https://acme.wd5.myworkdayjobs.com/jobs", new Headers({ "Retry-After": "120" }));
      return { total: 60, jobPostings: Array.from({ length: 20 }, (_, i) => listing(offset + i + 1)) };
    });
    const url = "https://acme.wd5.myworkdayjobs.com/Acme";
    const config = { listDelayMs: 0 };
    const first = await new WorkdayScraper(http, browserClient(), config, state).scrape(url);
    expect(first).toMatchObject({ outcome: "error", error: { code: "rate_limited", retryAfterMs: 120_000 } });
    expect(offsets).toEqual([0, 20, 40]);
    limited = false;
    offsets.length = 0;
    const resumed = await new WorkdayScraper(http, browserClient(), config, state).scrape(url);
    expect(offsets).toEqual([0, 40]);
    expect(resumed).toMatchObject({ outcome: "partial", totalListings: 60, listingCompleteness: "partial" });
    expect(values.size).toBe(0);
    offsets.length = 0;
    const fresh = await new WorkdayScraper(http, browserClient(), config, state).scrape(url);
    expect(offsets).toEqual([0, 20, 40]);
    expect(fresh).toMatchObject({ outcome: "success", listingCompleteness: "complete" });
  });

  it("retains listings with null optional metadata without weakening identity validation", async () => {
    const httpClient = directHttpClient();
    vi.mocked(httpClient.post).mockResolvedValue({
      total: 2,
      jobPostings: [
        { ...listing(1), locationsText: null, postedOn: null, remoteType: null, bulletFields: null },
        listing(2),
      ],
    });
    const result = await new WorkdayScraper(httpClient, browserClient()).scrape(
      "https://acme.wd5.myworkdayjobs.com/Acme"
    );
    expect(result).toMatchObject({ outcome: "success", listingCompleteness: "complete", totalListings: 2 });
    expect(result.openExternalIds).toHaveLength(2);
  });

  it("reports the page offset and rejected field types while retaining valid listings", async () => {
    const httpClient = directHttpClient();
    vi.mocked(httpClient.post).mockImplementation(async (_url, body) => {
      const { offset } = body as { offset: number };
      return {
        total: 22,
        jobPostings: offset === 0 ? Array.from({ length: 20 }, (_, index) => listing(index + 1))
          : [listing(21), { externalPath: null }],
      };
    });
    const result = await new WorkdayScraper(httpClient, browserClient()).scrape(
      "https://acme.wd5.myworkdayjobs.com/Acme"
    );
    expect(result).toMatchObject({ outcome: "partial", listingCompleteness: "partial" });
    if (result.outcome === "error") throw new Error("Expected partial result");
    expect(result.issues?.map((issue) => issue.message).join(" ")).toContain("offset 20 (title (missing), externalPath (null))");
    expect(result.openExternalIds).toHaveLength(21);
  });
  it("uses direct HTTP without bootstrapping a browser on normal responses", async () => {
    const bootstrap = vi.fn(async () => {
      throw new Error("browser must remain unused");
    });
    const httpClient = directHttpClient();
    const scraper = new WorkdayScraper(httpClient, browserClient(bootstrap));

    const result = await scraper.scrape(
      "https://acme.wd5.myworkdayjobs.com/en-US/Acme"
    );

    expect(result).toMatchObject({
      outcome: "success",
      detectedBoardToken: "acme/Acme",
      listingCompleteness: "complete",
    });
    expect(result.jobs).toHaveLength(2);
    expect(bootstrap).not.toHaveBeenCalled();
    const listOptions = vi.mocked(httpClient.post).mock.calls[0]?.[2] as
      | HttpRequestOptions
      | undefined;
    const detailOptions = vi.mocked(httpClient.get).mock.calls[0]?.[1] as
      | HttpRequestOptions
      | undefined;
    expect(listOptions?.headers).not.toHaveProperty("Cookie");
    expect(listOptions?.headers).not.toHaveProperty("x-calypso-csrf-token");
    expect(detailOptions?.headers).not.toHaveProperty("Cookie");
  });

  it("maps search text and repeated source filters into the CXS payload", async () => {
    const httpClient = directHttpClient();
    const scraper = new WorkdayScraper(httpClient, browserClient());

    await scraper.scrape(
      "https://acme.wd5.myworkdayjobs.com/Acme?q=platform&locationCountry=IN&locationCountry=US&jobFamily=Engineering&page=4&utm_source=test"
    );

    expect(vi.mocked(httpClient.post).mock.calls[0]?.[1]).toEqual({
      appliedFacets: {
        locationCountry: ["IN", "US"],
        jobFamily: ["Engineering"],
      },
      limit: 20,
      offset: 0,
      searchText: "platform",
    });
  });

  it("bootstraps once on 403 and retries with session headers", async () => {
    const bootstrap = vi.fn(async () => ({
      baseUrl: "https://acme.wd5.myworkdayjobs.com",
      cookies: "session=fresh",
      csrfToken: "csrf-fresh",
    }));
    const post = vi.fn(async (
      _url: string,
      _body: unknown,
      options?: HttpRequestOptions
    ) => {
      const headers = options?.headers as Record<string, string> | undefined;
      if (!headers?.Cookie) throw new HttpError(403, "forbidden", "list");
      return { total: 1, jobPostings: [listing(1)] };
    });
    const get = vi.fn(async (
      url: string,
      options?: HttpRequestOptions
    ) => {
      const headers = options?.headers as Record<string, string> | undefined;
      expect(headers).toMatchObject({
        Cookie: "session=fresh",
        "x-calypso-csrf-token": "csrf-fresh",
      });
      return detail(url.split("/").pop() ?? "");
    });
    const scraper = new WorkdayScraper(
      createHttpClientStub({
        post: post as IHttpClient["post"],
        get: get as IHttpClient["get"],
      }),
      browserClient(bootstrap)
    );

    const result = await scraper.scrape("https://acme.wd5.myworkdayjobs.com/Acme");

    expect(result.outcome).toBe("success");
    expect(bootstrap).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("shares a single browser fallback across concurrent 401 detail responses", async () => {
    const bootstrap = vi.fn(async () => ({
      baseUrl: "https://acme.wd5.myworkdayjobs.com",
      cookies: "session=fresh",
      csrfToken: "csrf-fresh",
    }));
    const httpClient = createHttpClientStub({
      post: vi.fn(async () => ({ total: 2, jobPostings: [listing(1), listing(2)] })) as IHttpClient["post"],
      get: vi.fn(async (url: string, options?: HttpRequestOptions) => {
        const headers = options?.headers as Record<string, string> | undefined;
        if (!headers?.Cookie) throw new HttpError(401, "unauthorized", url);
        return detail(url.split("/").pop() ?? "");
      }) as IHttpClient["get"],
    });
    const scraper = new WorkdayScraper(httpClient, browserClient(bootstrap));

    const result = await scraper.scrape("https://acme.wd5.myworkdayjobs.com/Acme");

    expect(result.outcome).toBe("success");
    expect(bootstrap).toHaveBeenCalledTimes(1);
  });

  it("retains listing fallbacks when detail-session bootstrap fails", async () => {
    const bootstrap = vi.fn(async () => ({
      baseUrl: "https://acme.wd5.myworkdayjobs.com",
      cookies: "",
      csrfToken: "",
    }));
    const httpClient = createHttpClientStub({
      post: vi.fn(async () => ({ total: 1, jobPostings: [listing(1)] })) as IHttpClient["post"],
      get: vi.fn(async (url: string) => {
        throw new HttpError(403, "forbidden", url);
      }) as IHttpClient["get"],
    });
    const scraper = new WorkdayScraper(httpClient, browserClient(bootstrap));

    const result = await scraper.scrape("https://acme.wd5.myworkdayjobs.com/Acme");

    expect(result).toMatchObject({
      outcome: "success",
      totalListings: 1,
      listingCompleteness: "complete",
    });
    // A single failed detail degrades to a warning instead of failing the board.
    const detailWarning = "issues" in result ? result.issues?.[0]?.message : undefined;
    expect(detailWarning).toContain("detail request");
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]).toMatchObject({
      externalId: "workday-Acme-REQ-1",
      title: "Engineer 1",
    });
    expect(bootstrap).toHaveBeenCalledTimes(1);
  });

  it("fetches no more than six listing pages concurrently", async () => {
    const pageSize = 20;
    const total = 140;
    let active = 0;
    let maxActive = 0;
    const post = vi.fn(async (_url: string, body: unknown) => {
      const offset = (body as { offset: number }).offset;
      if (offset > 0) {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 2));
        active--;
      }
      return {
        total,
        jobPostings: Array.from(
          { length: Math.min(pageSize, total - offset) },
          (_, index) => listing(offset + index + 1)
        ),
      };
    });
    const scraper = new WorkdayScraper(
      createHttpClientStub({
        post: post as IHttpClient["post"],
        get: vi.fn() as IHttpClient["get"],
      }),
      browserClient(),
      { parallelListFetches: 6 }
    );

    const result = await scraper.scrape(
      "https://acme.wd5.myworkdayjobs.com/Acme",
      { filters: { titleKeywords: ["does-not-match"] } }
    );

    expect(result).toMatchObject({
      outcome: "success",
      totalListings: 140,
      listingCompleteness: "complete",
    });
    expect(maxActive).toBe(6);
  });

  it("reports the stage and HTTP status when the first list page fails", async () => {
    const bootstrap = vi.fn(async () => {
      throw new Error("browser must remain unused");
    });
    const httpClient = createHttpClientStub({
      post: vi.fn(async () => {
        throw new HttpError(503, "service unavailable", "list");
      }) as IHttpClient["post"],
      get: vi.fn() as IHttpClient["get"],
    });
    const scraper = new WorkdayScraper(httpClient, browserClient(bootstrap));

    const result = await scraper.scrape("https://acme.wd5.myworkdayjobs.com/Acme");

    expect(result.outcome).toBe("error");
    if (result.outcome !== "error") throw new Error("Expected an error result");
    expect(result.error.message).toContain("stage=list-page");
    expect(result.error.message).toContain("offset=0");
    expect(result.error.message).toContain("HTTP 503");
    expect(result.error.retryable).toBe(true);
    expect(bootstrap).not.toHaveBeenCalled();
  });

  it("reports the bootstrap stage when session bootstrap fails", async () => {
    const bootstrap = vi.fn(async () => null);
    const httpClient = createHttpClientStub({
      post: vi.fn(async () => {
        throw new HttpError(403, "forbidden", "list");
      }) as IHttpClient["post"],
      get: vi.fn() as IHttpClient["get"],
    });
    const scraper = new WorkdayScraper(httpClient, browserClient(bootstrap));

    const result = await scraper.scrape("https://acme.wd5.myworkdayjobs.com/Acme");

    expect(result.outcome).toBe("error");
    if (result.outcome !== "error") throw new Error("Expected an error result");
    expect(result.error.message).toContain("stage=bootstrap");
    expect(result.error.message).toContain("offset=0");
  });

  it("retries a missing offset without browser and protects completeness", async () => {
    const bootstrap = vi.fn(async () => {
      throw new Error("generic failures must not start a browser");
    });
    const post = vi.fn(async (_url: string, body: unknown) => {
      const offset = (body as { offset: number }).offset;
      if (offset === 20) throw new Error("page unavailable");
      return {
        total: 21,
        jobPostings: Array.from({ length: 20 }, (_, index) => listing(index + 1)),
      };
    });
    const scraper = new WorkdayScraper(
      createHttpClientStub({
        post: post as IHttpClient["post"],
        get: vi.fn(async (url: string) => detail(url.split("/").pop() ?? "")) as IHttpClient["get"],
      }),
      browserClient(bootstrap)
    );

    const result = await scraper.scrape("https://acme.wd5.myworkdayjobs.com/Acme");

    expect(result).toMatchObject({
      outcome: "partial",
      totalListings: 20,
      listingCompleteness: "partial",
    });
    expect(result.openExternalIds).toHaveLength(20);
    expect(post.mock.calls.filter(([, body]) => (body as { offset: number }).offset === 20)).toHaveLength(2);
    expect(bootstrap).not.toHaveBeenCalled();
  });
});
