import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  MatchHistoryResponse,
  MatchHistorySession,
} from "@/lib/api/contracts/history";
import { renderWithQueryClient } from "@test/helpers/ui-query";

const mocks = vi.hoisted(() => ({
  getMatchHistoryList: vi.fn(),
}));

vi.mock("@/lib/api/clients/history", () => ({
  cancelMatchHistorySession: vi.fn(),
  deleteMatchHistorySession: vi.fn(),
  getMatchHistoryList: mocks.getMatchHistoryList,
}));

vi.mock("@/components/history/ai-usage-overview", () => ({
  AIUsageOverview: () => <div>Usage overview</div>,
}));

import { MatchHistoryTab } from "@/components/history/match-history-tab";

const stats: MatchHistoryResponse["stats"] = {
  totalSessions: 21,
  successRate: 95,
  avgDuration: 1_500,
  totalJobsMatched: 42,
};

function session(id: string, companyName: string): MatchHistorySession {
  return {
    id,
    triggerSource: "manual",
    companyId: 1,
    companyName,
    status: "completed",
    jobsTotal: 2,
    jobsCompleted: 2,
    jobsSucceeded: 2,
    jobsFailed: 0,
    errorCount: 0,
    startedAt: new Date("2026-07-20T10:00:00.000Z"),
    completedAt: new Date("2026-07-20T10:01:00.000Z"),
  };
}

describe("MatchHistoryTab", () => {
  afterEach(() => {
    mocks.getMatchHistoryList.mockReset();
  });

  it("renders summary stats with first-page-only last-run detail", async () => {
    mocks.getMatchHistoryList.mockImplementation(
      async ({ offset = 0 }: { limit?: number; offset?: number } = {}) => ({
        sessions: offset === 20
          ? [session("match-21", "Older Co")]
          : [session("match-1", "Latest Co")],
        pagination: {
          total: 21,
          limit: 20,
          offset,
          hasMore: offset !== 20,
        },
        stats,
      })
    );

    renderWithQueryClient(<MatchHistoryTab />);

    expect(await screen.findByText("Latest Co")).toBeTruthy();
    expect(screen.getByText("21")).toBeTruthy();
    expect(screen.getByText(/Last run /)).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Page 2" }));

    expect(await screen.findByText("Older Co")).toBeTruthy();
    expect(screen.queryByText(/Last run /)).toBeNull();
  });
});
