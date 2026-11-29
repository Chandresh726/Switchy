import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
}));

vi.mock("sonner", () => ({
  toast: {
    error: mocks.toastError,
    success: mocks.toastSuccess,
  },
}));

import { SessionDetail } from "@/components/scrape-history/session-detail";
import { SessionCard } from "@/components/scrape-history/session-card";
import { scrapeHistoryDetailResponseSchema } from "@/lib/api/contracts/history";
import { resolveScrapeCompanyProgressStatus, type ScrapeCompanyProgressStatus } from "@/lib/scraper/progress-status";
import { queryKeys } from "@/lib/query-keys";

const SESSION_ID = "session/with spaces";

function sessionResponse(
  status: string,
  queueItems: Array<Record<string, unknown>> = [],
  logs: Array<Record<string, unknown>> = [],
  hasActiveWork = queueItems.some((item) =>
    item.status === "queued" || item.status === "running"
  )
) {
  const statuses = new Map<string, ScrapeCompanyProgressStatus>();
  for (const log of logs) statuses.set(log.companyId == null ? `log-${log.id}` : `company-${log.companyId}`,
    resolveScrapeCompanyProgressStatus(undefined, undefined, String(log.status)));
  for (const item of queueItems) statuses.set(`company-${item.companyId}`, item.progressStatus as ScrapeCompanyProgressStatus);
  const progressCounts = { queued: 0, running: 0, success: 0, partial: 0, failed: 0, cancelled: 0 };
  for (const status of statuses.values()) progressCounts[status]++;
  return {
    progressCounts,
    session: {
      id: SESSION_ID,
      triggerSource: "manual",
      status,
      companiesTotal: 2,
      companiesCompleted: status === "in_progress" ? 1 : 2,
      totalJobsFound: 8,
      totalJobsAdded: 3,
      totalJobsFiltered: 2,
      totalJobsArchived: 1,
      startedAt: "2026-07-13T10:00:00.000Z",
      completedAt:
        status === "in_progress" ? null : "2026-07-13T10:01:00.000Z",
    },
    logs,
    pagination: {
      total: new Set([
        ...queueItems.map((item) => `company-${item.companyId}`),
        ...logs.map((log) => log.companyId == null ? `log-${log.id}` : `company-${log.companyId}`),
      ]).size,
      limit: 50,
      offset: 0,
      hasMore: false,
    },
    hasActiveWork,
    queueItems,
  };
}

function sessionLog(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    companyId: 7,
    companyName: "Acme",
    companyLogoUrl: null,
    platform: "eightfold",
    status: "error",
    jobsFound: 0,
    jobsAdded: 0,
    jobsUpdated: 0,
    jobsFiltered: 0,
    jobsArchived: 0,
    errorMessage: "browser session failed",
    duration: 100,
    startedAt: "2026-07-13T10:00:00.000Z",
    completedAt: "2026-07-13T10:00:01.000Z",
    matcherStatus: null,
    matcherJobsTotal: null,
    matcherJobsCompleted: null,
    matcherDuration: null,
    matcherErrorCount: null,
    matchSessionId: null,
    attemptNumber: 1,
    attemptsTotal: 2,
    isFinalAttempt: false,
    ...overrides,
  };
}

function queueItem(overrides: Record<string, unknown> = {}) {
  return {
    id: "queue-1",
    companyId: 7,
    companyName: "Acme",
    companyLogoUrl: null,
    platform: "eightfold",
    status: "running",
    progressStatus: resolveScrapeCompanyProgressStatus(String(overrides.status ?? "running")),
    attemptCount: 2,
    maxAttempts: 3,
    availableAt: "2026-07-13T10:00:00.000Z",
    workerId: "worker-1",
    lockedAt: "2026-07-13T10:00:01.000Z",
    leaseExpiresAt: "2026-07-13T10:01:00.000Z",
    cancelRequested: false,
    lastError: "previous attempt failed",
    startedAt: "2026-07-13T10:00:01.000Z",
    completedAt: null,
    createdAt: "2026-07-13T10:00:00.000Z",
    updatedAt: "2026-07-13T10:00:01.000Z",
    ...overrides,
  };
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

function renderWithQueryClient(children: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  return { ...render(
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  ), queryClient };
}

describe("SessionDetail", () => {
  beforeEach(() => {
    mocks.push.mockReset();
  });

  it("shows success with warnings and exact company outcomes on a completed session card", () => {
    const response = sessionResponse("completed");
    const { session } = scrapeHistoryDetailResponseSchema.parse({
      ...response,
      session: { ...response.session, outcomeCounts: { success: 149, partial: 1, failed: 1, cancelled: 0, skipped: 0 } },
    });
    renderWithQueryClient(<SessionCard session={session} />);
    expect(screen.getByText("Success with warnings")).toBeTruthy();
    const summary = screen.getByRole("group", { name: "Company outcomes" });
    expect(within(summary).getByText("149 succeeded")).toBeTruthy();
    expect(within(summary).getByText("1 partial")).toBeTruthy();
    expect(within(summary).getByText("1 failed")).toBeTruthy();
  });

  it("keeps session-wide counts in the overview and preserves the selected page through completion", async () => {
    let completed = false;
    const counts = { success: 140, partial: 3, failed: 2, cancelled: 1, running: 1, queued: 4 };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/progress")) return jsonResponse({
        sessionId: SESSION_ID, status: completed ? "partial" : "in_progress", revision: "1",
        total: 151, completed: completed ? 151 : 146, hasActiveWork: !completed, nextAttemptAt: null,
      });
      const offset = Number(new URL(String(input), "http://localhost").searchParams.get("offset"));
      const response = sessionResponse(completed ? "partial" : "in_progress", [queueItem({
        companyName: offset ? "Page two company" : "Active company", status: offset || completed ? "completed" : "running",
      })], [], !completed);
      response.session.companiesTotal = 151;
      response.pagination = { total: 151, limit: 50, offset, hasMore: true };
      response.progressCounts = completed ? { ...counts, success: 145, running: 0, queued: 0 } : counts;
      return jsonResponse(response);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    const { queryClient } = renderWithQueryClient(<SessionDetail sessionId={SESSION_ID} />);
    const overview = await screen.findByRole("group", { name: "Session company progress" });
    expect(within(overview).getByText("146 of 151 finished")).toBeTruthy();
    expect(within(overview).getByText("140 successful")).toBeTruthy();
    expect(within(overview).getByText("4 waiting")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Company progress" })).queryByText("4 waiting")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Page 2" }));
    expect(await screen.findByText("Page two company")).toBeTruthy();
    expect(within(overview).getByText("1 running")).toBeTruthy();
    expect(within(overview).getByText("3 partial")).toBeTruthy();
    expect(within(overview).getByText("2 failed")).toBeTruthy();
    completed = true;
    await act(async () => { await queryClient.invalidateQueries({
      queryKey: queryKeys.scrapeHistory.detail(SESSION_ID, { limit: 50, offset: 50 }),
    }); });
    expect(await screen.findByText("151 of 151 finished")).toBeTruthy();
    expect(screen.getByText("51-100 of 151 session records")).toBeTruthy();
    expect(screen.getByText("Page two company")).toBeTruthy();
    expect(within(screen.getByRole("group", { name: "Session company progress" })).getByText("0 running")).toBeTruthy();
  });

  it("shows deferred retry timing even when rate limits preserve the attempt budget", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(sessionResponse("in_progress", [queueItem({
      status: "queued", attemptCount: 0, workerId: null,
      lastError: "Host rate limit cooldown is active", availableAt: "2026-07-13T10:16:00.000Z",
    }), queueItem({ id: "queue-2", companyId: 8, companyName: "Other", status: "failed",
      attemptCount: 0, lastError: "Browser challenge", workerId: null })]))));
    renderWithQueryClient(<SessionDetail sessionId={SESSION_ID} />);
    expect(await screen.findByText("Waiting for retry")).toBeTruthy();
    expect(screen.getByText("Cooling down")).toBeTruthy();
    expect(screen.getByText("Previous attempt:")).toBeTruthy();
    expect(screen.getByText(/Retry at/)).toBeTruthy();
    expect(screen.queryByText("Not started")).toBeNull();
  });

  it("shows durable retry, lease, and error metadata and blocks deletion while work is active", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          sessionResponse("completed", [queueItem()], [sessionLog()])
        )
      )
    );

    renderWithQueryClient(<SessionDetail sessionId={SESSION_ID} />);

    expect(await screen.findByText("Company progress")).toBeTruthy();
    expect(screen.queryByText("Durable Work Queue")).toBeNull();
    expect(screen.queryByText("Company Logs")).toBeNull();
    expect(screen.getAllByText("Acme")).toHaveLength(1);
    expect(screen.getByText("Attempt 2 of 3")).toBeTruthy();
    expect(screen.getByText(/Lease until/)).toBeTruthy();
    expect(screen.getByText("previous attempt failed")).toBeTruthy();
    expect(screen.getByText("browser session failed")).toBeTruthy();
    const deleteButton = screen.getByRole("button", { name: "Delete Session" });
    expect((deleteButton as HTMLButtonElement).disabled).toBe(true);
    expect(deleteButton.getAttribute("title")).toBe(
      "Wait for running queue work to stop"
    );
  });

  it("distinguishes superseded retries from final partial warnings", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          sessionResponse("partial", [], [
            sessionLog(),
            sessionLog({
              id: 2,
              status: "partial",
              errorMessage: "one detail request failed",
              attemptNumber: 2,
              isFinalAttempt: true,
            }),
          ])
        )
      )
    );

    renderWithQueryClient(<SessionDetail sessionId={SESSION_ID} />);

    expect(await screen.findByText("Attempt 1 · superseded")).toBeTruthy();
    expect(screen.getByText("Attempt 2 · final")).toBeTruthy();
    expect(screen.getByText("one detail request failed")).toBeTruthy();
  });

  it("deep-links the matching summary to its own match session", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          sessionResponse("completed", [], [
            sessionLog({
              status: "success",
              errorMessage: null,
              matcherStatus: "completed",
              matcherJobsTotal: 3,
              matcherJobsCompleted: 3,
              matchSessionId: "match-session-1",
            }),
          ])
        )
      )
    );

    renderWithQueryClient(<SessionDetail sessionId={SESSION_ID} />);

    const link = await screen.findByRole("link", { name: /Open match session/ });
    expect(link.getAttribute("href")).toBe("/history/ai/matching/match-session-1");
  });

  it("uses the shared numbered pagination for session records", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      const offset = Number(url.searchParams.get("offset"));
      const response = sessionResponse(
        "completed",
        [
          queueItem({
            id: `queue-${offset}`,
            companyId: offset + 1,
            companyName: `Company ${offset + 1}`,
            status: "completed",
            completedAt: "2026-07-13T10:01:00.000Z",
          }),
        ],
        [sessionLog({ id: offset + 1, companyId: offset + 1 })],
        false
      );
      response.pagination.total = 120;
      response.pagination.offset = offset;
      response.pagination.hasMore = offset + 50 < 120;
      return jsonResponse(response);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    renderWithQueryClient(<SessionDetail sessionId={SESSION_ID} />);

    const pagination = await screen.findByRole("navigation", {
      name: "Session records pagination",
    });
    expect(screen.getByText("1-50 of 120 session records")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Next companies" })).toBeNull();

    await user.click(
      screen.getByRole("button", { name: "Page 2" })
    );

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining(
          "limit=50&offset=50"
        ),
        expect.objectContaining({ method: "GET" })
      );
    });
    expect(pagination).toBeTruthy();
    expect(await screen.findByText("51-100 of 120 session records")).toBeTruthy();
  });

  it("stops an active session through the local command contract", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        return jsonResponse({ success: true, stopped: true });
      }
      return jsonResponse(sessionResponse("in_progress", [queueItem()]));
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    renderWithQueryClient(<SessionDetail sessionId={SESSION_ID} />);
    const stopButton = await screen.findByRole("button", { name: "Stop Session" });
    expect(
      (screen.getByRole("button", { name: "Delete Session" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);

    await user.click(stopButton);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/scrape-history/${encodeURIComponent(SESSION_ID)}/cancel`,
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({ "x-switchy-request": "true" }),
        })
      )
    );
    expect(mocks.toastSuccess).toHaveBeenCalledWith("Stopping scrape session");
  });

  it("keeps deletion disabled when active work exists outside the current page", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(sessionResponse(
      "failed",
      [queueItem({ status: "completed", completedAt: "2026-07-13T10:01:00.000Z" })],
      [],
      true
    ))));

    renderWithQueryClient(<SessionDetail sessionId={SESSION_ID} />);

    const deleteButton = await screen.findByRole("button", { name: "Delete Session" });
    expect((deleteButton as HTMLButtonElement).disabled).toBe(true);
  });

  it("deletes a terminal idle session and navigates back to scrape history", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        return jsonResponse({ success: true, deleted: 1 });
      }
      return jsonResponse(sessionResponse("completed"));
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    renderWithQueryClient(<SessionDetail sessionId={SESSION_ID} />);
    const deleteButton = await screen.findByRole("button", {
      name: "Delete Session",
    });
    expect((deleteButton as HTMLButtonElement).disabled).toBe(false);

    await user.click(deleteButton);

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/history/scrape"));
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/scrape-history/${encodeURIComponent(SESSION_ID)}`,
      expect.objectContaining({
        method: "DELETE",
        headers: expect.objectContaining({ "x-switchy-request": "true" }),
      })
    );
  });

  it("polls active sessions and stops polling after the session and queue become terminal", async () => {
    vi.useFakeTimers();
    let progressReads = 0;
    let detailReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/progress")) {
        progressReads += 1;
        const active = progressReads === 1;
        return jsonResponse({ sessionId: SESSION_ID, status: active ? "in_progress" : "completed", revision: String(progressReads), total: 2, completed: active ? 1 : 2, hasActiveWork: active, nextAttemptAt: null });
      }
      detailReads += 1;
      return jsonResponse(sessionResponse(detailReads === 1 ? "in_progress" : "completed", [queueItem({ status: detailReads === 1 ? "running" : "completed" })]));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQueryClient(<SessionDetail sessionId={SESSION_ID} />);
    await vi.waitFor(() => {
      expect(screen.getByText("Processing Companies...")).toBeTruthy();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    await vi.waitFor(() => expect(progressReads).toBe(2));
    await vi.waitFor(() => expect(detailReads).toBeGreaterThanOrEqual(2));
    const callsAfterCompletion = fetchMock.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });

    expect(fetchMock).toHaveBeenCalledTimes(callsAfterCompletion);
  });

  it("renders a stable error state when session loading fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ error: "boom" }, 500)));

    renderWithQueryClient(<SessionDetail sessionId={SESSION_ID} />);

    expect(await screen.findByText("Failed to fetch scrape history")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(
      screen.getByRole("link", { name: /Back to History/ }).getAttribute("href")
    ).toBe("/history");
  });
});
