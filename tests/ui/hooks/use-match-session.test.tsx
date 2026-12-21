import { CancelledError } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { APIClientError } from "@/lib/api/errors";
import {
  MAX_SESSION_POLL_ERROR_COUNT,
  sessionPollingInterval,
  sessionPollRetryDelay,
  shouldRetrySessionPoll,
} from "@/lib/hooks/history-polling";
import { useMatchSession } from "@/lib/hooks/use-match-session";
import { queryKeys } from "@/lib/query-keys";
import { createProductionQueryClient, createQueryClientWrapper } from "@test/helpers/ui-query";

const advanceTimers = (ms: number) => act(async () => {
  await vi.advanceTimersByTimeAsync(ms);
});

function makeProgress(sessionId: string, status: string) {
  const isTerminal = status === "completed" || status === "failed" || status === "cancelled";
  const stage = {
    total: 1,
    completed: isTerminal ? 1 : 0,
    active: isTerminal ? 0 : 1,
    queued: 0,
    cached: 0,
    failed: 0,
  };
  return {
    sessionId,
    status,
    total: 1,
    completed: isTerminal ? 1 : 0,
    succeeded: status === "completed" ? 1 : 0,
    failed: status === "failed" ? 1 : 0,
    startedAt: null,
    completedAt: isTerminal ? new Date().toISOString() : null,
    analysis: { ...stage },
    matching: { ...stage },
    jobs: [],
    jobPagination: { total: 1, limit: 100, offset: 0, hasMore: false },
  };
}

describe("useMatchSession", () => {
  it("polls to a terminal result and invalidates consumers once", async () => {
    const queryClient = createProductionQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const onSettled = vi.fn();
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      calls += 1;
      return Response.json(makeProgress("session-1", calls === 1 ? "in_progress" : "completed"));
    }));

    const { result } = renderHook(() => useMatchSession("session-1", { onSettled }), {
      wrapper: createQueryClientWrapper(queryClient),
    });
    await waitFor(() => expect(result.current.data?.status).toBe("in_progress"));
    await result.current.refetch();
    await waitFor(() => expect(result.current.data?.status).toBe("completed"));
    await waitFor(() => expect(onSettled).toHaveBeenCalledTimes(1));

    expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
      queryKeys.jobs.all,
      queryKeys.stats.all,
      queryKeys.companies.overviews(),
      queryKeys.matchHistory.all,
      queryKeys.runtime.unmatchedJobs(),
      queryKeys.ai.usages(),
    ]);
    await result.current.refetch();
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it("retries bounded transient errors with exponential backoff, skips terminal 4xx/cancellations, and preserves nextAttemptAt", () => {
    const retryCases: Array<[number, unknown, boolean]> = [
      [0, new Error("temporary failure"), true],
      [1, new Error("temporary failure"), true],
      [MAX_SESSION_POLL_ERROR_COUNT - 1, new Error("temporary failure"), false],
      [0, new APIClientError("Match session not found", 404), false],
      [0, new APIClientError("Too many requests", 429), true],
      [0, new APIClientError("Request timeout", 408), true],
      [0, new CancelledError(), false],
      [0, new DOMException("Aborted", "AbortError"), false],
    ];
    for (const [count, error, expected] of retryCases) {
      expect(shouldRetrySessionPoll(count, error)).toBe(expected);
    }

    expect([0, 1, 2, 3].map(sessionPollRetryDelay)).toEqual([2_000, 4_000, 8_000, 15_000]);

    expect(sessionPollingInterval(undefined, { status: "error" })).toBe(false);
    expect(sessionPollingInterval({ status: "in_progress" }, { status: "error" })).toBe(false);
    expect(sessionPollingInterval({ status: "in_progress" }, { status: "success" })).toBe(1_000);
    expect(
      sessionPollingInterval(
        { status: "queued", nextAttemptAt: new Date(Date.now() + 60_000) },
        { status: "success" }
      )
    ).toBe(15_000);
  });

  it("makes only one request and fires onPollError once on terminal 404 with production default QueryClient", async () => {
    vi.useFakeTimers();
    const onPollError = vi.fn();
    const fetchMock = vi.fn(async () =>
      Response.json({ error: "Match session not found" }, { status: 404 })
    );
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(
      () => useMatchSession("session-missing", { onPollError }),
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
        first: useMatchSession("session-shared", { onPollError: onPollErrorFirst }),
        second: useMatchSession("session-shared", { onPollError: onPollErrorSecond }),
      }),
      { wrapper: createQueryClientWrapper(createProductionQueryClient()) }
    );

    for (const [ms, calls, checkPending] of [
      [0, 1, true], [1_999, 1, false], [1, 2, true], [3_999, 2, false], [1, 3, false], [1, 3, false],
    ] as const) {
      await advanceTimers(ms);
      expect(fetchMock).toHaveBeenCalledTimes(calls);
      if (checkPending) {
        expect(result.current.first.isError).toBe(false);
        expect(result.current.second.isError).toBe(false);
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

  it("resets consecutive retry budget after an intervening success and completes normally", async () => {
    vi.useFakeTimers();
    const onSettled = vi.fn();
    const onPollError = vi.fn();
    const blip = () => Response.json({ error: "temporary blip" }, { status: 500 });
    const responses = [
      blip, blip, () => Response.json(makeProgress("session-flaky", "in_progress")),
      blip, blip, () => Response.json(makeProgress("session-flaky", "completed")),
    ];
    let index = 0;
    const fetchMock = vi.fn(async () => responses[Math.min(index++, responses.length - 1)]!());
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(
      () => useMatchSession("session-flaky", { onSettled, onPollError }),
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
