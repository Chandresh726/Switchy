import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useScrapeSession } from "@/lib/hooks/use-scrape-session";
import { queryKeys } from "@/lib/query-keys";
import { createProductionQueryClient, createQueryClientWrapper } from "@test/helpers/ui-query";

const advanceTimers = (ms: number) => act(async () => {
  await vi.advanceTimersByTimeAsync(ms);
});

function makeScrapeProgress(
  sessionId: string,
  status: string,
  revision: string,
  hasActiveWork = status === "queued" || status === "in_progress"
) {
  return {
    sessionId,
    status,
    revision,
    total: 2,
    completed: hasActiveWork ? 1 : 2,
    hasActiveWork,
    nextAttemptAt: null,
  };
}

describe("useScrapeSession", () => {
  it("polls the scrape progress endpoint until terminal with no active work, then settles and invalidates caches once", async () => {
    vi.useFakeTimers();
    const queryClient = createProductionQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const onSettled = vi.fn();
    const onPollError = vi.fn();
    const responses = [
      makeScrapeProgress("scrape-1", "in_progress", "rev-1", true),
      makeScrapeProgress("scrape-1", "completed", "rev-2", true),
      makeScrapeProgress("scrape-1", "completed", "rev-3", false),
    ];
    let index = 0;
    const fetchMock = vi.fn(async () => Response.json(responses[Math.min(index++, responses.length - 1)]));
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(
      () => useScrapeSession("scrape-1", onSettled, onPollError),
      { wrapper: createQueryClientWrapper(queryClient) }
    );

    await advanceTimers(0);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/scrape-history/scrape-1/progress",
      expect.anything()
    );
    expect(result.current.data?.status).toBe("in_progress");
    expect(onSettled).not.toHaveBeenCalled();

    await advanceTimers(1_000);
    await advanceTimers(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.data?.hasActiveWork).toBe(true);
    expect(onSettled).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();

    await advanceTimers(999);
    await advanceTimers(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.current.data?.hasActiveWork).toBe(false);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledWith(responses[2]);
    expect(onPollError).not.toHaveBeenCalled();
    expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
      queryKeys.jobs.all,
      queryKeys.scrapeHistory.all,
      queryKeys.matchHistory.all,
      queryKeys.companies.overviews(),
      queryKeys.stats.all,
    ]);

    await advanceTimers(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it("stops without retrying and fires onPollError once on terminal 404", async () => {
    vi.useFakeTimers();
    const onPollError = vi.fn();
    const fetchMock = vi.fn(async () =>
      Response.json({ error: "Scrape session not found" }, { status: 404 })
    );
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(
      () => useScrapeSession("scrape-missing", undefined, onPollError),
      { wrapper: createQueryClientWrapper(createProductionQueryClient()) }
    );

    await advanceTimers(0);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/scrape-history/scrape-missing/progress",
      expect.anything()
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.isError).toBe(true);
    expect(onPollError).toHaveBeenCalledTimes(1);

    await advanceTimers(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onPollError).toHaveBeenCalledTimes(1);
  });
});
