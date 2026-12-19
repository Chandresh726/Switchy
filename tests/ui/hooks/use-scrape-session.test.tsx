import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useScrapeSession } from "@/lib/hooks/use-scrape-session";
import { createProductionQueryClient, createQueryClientWrapper } from "@test/helpers/ui-query";

const advanceTimers = (ms: number) => act(async () => {
  await vi.advanceTimersByTimeAsync(ms);
});

function makeScrapeProgress(sessionId: string, status: string, revision: string) {
  const active = status === "queued" || status === "in_progress";
  return {
    sessionId,
    status,
    revision,
    total: 2,
    completed: active ? 1 : 2,
    hasActiveWork: active,
    nextAttemptAt: null,
  };
}

describe("useScrapeSession", () => {
  it("makes only one request and fires onPollError once on terminal 404 with production default QueryClient", async () => {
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
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.isError).toBe(true);
    expect(onPollError).toHaveBeenCalledTimes(1);

    await advanceTimers(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onPollError).toHaveBeenCalledTimes(1);
  });

  it("shares bounded 2s -> 4s retry backoff and final error stop across multiple same-key observers", async () => {
    vi.useFakeTimers();
    const onPollErrorFirst = vi.fn();
    const onPollErrorSecond = vi.fn();
    const fetchMock = vi.fn(async () =>
      Response.json({ error: "Internal server error" }, { status: 500 })
    );
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(
      () => ({
        first: useScrapeSession("scrape-shared", undefined, onPollErrorFirst),
        second: useScrapeSession("scrape-shared", undefined, onPollErrorSecond),
      }),
      { wrapper: createQueryClientWrapper(createProductionQueryClient()) }
    );

    for (const [ms, calls, checkPending] of [
      [0, 1, true], [2_000, 2, true], [4_000, 3, false], [1, 3, false],
    ] as const) {
      await advanceTimers(ms);
      expect(fetchMock).toHaveBeenCalledTimes(calls);
      if (checkPending) {
        expect(onPollErrorFirst).not.toHaveBeenCalled();
        expect(onPollErrorSecond).not.toHaveBeenCalled();
      }
    }
    expect(result.current.first.isError).toBe(true);
    expect(result.current.second.isError).toBe(true);
    expect(onPollErrorFirst).toHaveBeenCalledTimes(1);
    expect(onPollErrorSecond).toHaveBeenCalledTimes(1);

    await advanceTimers(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(onPollErrorFirst).toHaveBeenCalledTimes(1);
    expect(onPollErrorSecond).toHaveBeenCalledTimes(1);
  });

  it("resets consecutive retry budget after an intervening success and settles once on completion", async () => {
    vi.useFakeTimers();
    const onSettled = vi.fn();
    const onPollError = vi.fn();
    const blip = () => Response.json({ error: "temporary blip" }, { status: 500 });
    const responses = [
      blip, blip, () => Response.json(makeScrapeProgress("scrape-flaky", "in_progress", "rev-1")),
      blip, blip, () => Response.json(makeScrapeProgress("scrape-flaky", "completed", "rev-2")),
    ];
    let index = 0;
    const fetchMock = vi.fn(async () => responses[Math.min(index++, responses.length - 1)]!());
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(
      () => useScrapeSession("scrape-flaky", onSettled, onPollError),
      { wrapper: createQueryClientWrapper(createProductionQueryClient()) }
    );

    for (const [ms, calls] of [[0, 1], [2_000, 2], [4_000, 3], [1, 3]] as const) {
      await advanceTimers(ms);
      expect(fetchMock).toHaveBeenCalledTimes(calls);
    }
    expect(result.current.data?.status).toBe("in_progress");
    expect(onPollError).not.toHaveBeenCalled();

    for (const [ms, calls] of [[999, 4], [2_000, 5], [4_000, 6], [1, 6]] as const) {
      await advanceTimers(ms);
      expect(fetchMock).toHaveBeenCalledTimes(calls);
    }
    expect(result.current.data?.status).toBe("completed");
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onPollError).not.toHaveBeenCalled();

    await advanceTimers(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });
});
