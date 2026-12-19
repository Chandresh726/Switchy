import { act, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useQueuedJobMatch } from "@/lib/hooks/use-queued-job-match";
import { queryKeys } from "@/lib/query-keys";
import { createProductionQueryClient, createQueryClientWrapper } from "@test/helpers/ui-query";

const advanceTimers = (ms: number) => act(async () => {
  await vi.advanceTimersByTimeAsync(ms);
});

describe("useQueuedJobMatch", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("captures the queued session and polls it before invalidating job data", async () => {
    const queryClient = createProductionQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const requests: Array<{ method: string; url: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      requests.push({ method, url });
      if (method === "POST") {
        expect(init?.body).toBe(JSON.stringify({ jobId: 42 }));
        return Response.json({ sessionId: "session-42", status: "queued", total: 1 }, { status: 202 });
      }
      const done = { total: 1, completed: 1, active: 0, queued: 0, cached: 0, failed: 0 };
      return Response.json({
        sessionId: "session-42",
        status: "completed",
        total: 1,
        completed: 1,
        succeeded: 1,
        failed: 0,
        startedAt: null,
        completedAt: new Date().toISOString(),
        analysis: { ...done },
        matching: { ...done },
        jobs: [],
        jobPagination: { total: 1, limit: 100, offset: 0, hasMore: false },
      });
    }));

    const { result } = renderHook(() => useQueuedJobMatch({ jobId: 42 }), {
      wrapper: createQueryClientWrapper(queryClient),
    });

    await act(async () => result.current.mutation.mutateAsync());
    await waitFor(() => expect(requests).toContainEqual({
      method: "GET",
      url: "/api/match/sessions/session-42?summary=true",
    }));
    await waitFor(() => expect(result.current.isMatching).toBe(false));

    expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
      queryKeys.jobs.all,
      queryKeys.stats.all,
      queryKeys.companies.overviews(),
      queryKeys.matchHistory.all,
      queryKeys.runtime.unmatchedJobs(),
      queryKeys.ai.usages(),
    ]);
  });

  it.each([
    {
      name: "clears stuck matching state immediately after one 404 request without duplicate toasts",
      jobId: 77,
      sessionId: "session-404",
      status: 404,
      error: "Match session not found",
      steps: [] as Array<{ ms: number; calls: number; matching?: boolean }>,
      finalCalls: 1,
    },
    {
      name: "clears stuck matching state after 3 consecutive 500 attempts (2s -> 4s) with a single toast",
      jobId: 78,
      sessionId: "session-500",
      status: 500,
      error: "Internal server error",
      steps: [
        { ms: 0, calls: 1, matching: true },
        { ms: 1_999, calls: 1 },
        { ms: 1, calls: 2, matching: true },
        { ms: 3_999, calls: 2 },
        { ms: 1, calls: 3 },
        { ms: 1, calls: 3 },
      ],
      finalCalls: 3,
    },
  ])("$name", async ({ jobId, sessionId, status, error, steps, finalCalls }) => {
    vi.useFakeTimers();
    const queryClient = createProductionQueryClient();
    const toastError = vi.spyOn(toast, "error").mockImplementation(() => "");
    let getCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "POST") {
        return Response.json({ sessionId, status: "queued", total: 1 }, { status: 202 });
      }
      getCalls += 1;
      return Response.json({ error }, { status });
    }));

    const { result } = renderHook(() => useQueuedJobMatch({ jobId }), {
      wrapper: createQueryClientWrapper(queryClient),
    });

    await act(async () => { await result.current.mutation.mutateAsync(); });
    if (steps.length === 0) {
      await advanceTimers(0);
    } else {
      for (const step of steps) {
        await advanceTimers(step.ms);
        expect(getCalls).toBe(step.calls);
        if (step.matching) {
          expect(result.current.isMatching).toBe(true);
          expect(toastError).not.toHaveBeenCalled();
        }
      }
    }

    expect(getCalls).toBe(finalCalls);
    expect(result.current.isMatching).toBe(false);
    expect(result.current.sessionId).toBeNull();
    expect(toastError).toHaveBeenCalledTimes(1);

    await advanceTimers(30_000);
    expect(getCalls).toBe(finalCalls);
    expect(toastError).toHaveBeenCalledTimes(1);
  });
});
