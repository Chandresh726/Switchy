import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ScrapeCountdown } from "@/components/settings/scrape-countdown";
import type { SchedulerStatusResponse } from "@/lib/api/contracts/runtime";
import { renderWithQueryClient } from "@test/helpers/ui-query";

const getSchedulerStatusMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/clients/runtime", () => ({
  getSchedulerStatus: getSchedulerStatusMock,
}));

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

function makeStatus(overrides: Partial<SchedulerStatusResponse> = {}): SchedulerStatusResponse {
  return {
    isEnabled: true,
    isActive: true,
    isRunning: false,
    cronExpression: "0 */6 * * *",
    nextRun: new Date(Date.now() + 2_000).toISOString(),
    lastRun: null,
    pendingMissedCount: 0,
    oldestMissedRun: null,
    latestMissedRun: null,
    ...overrides,
  };
}

describe("ScrapeCountdown", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getSchedulerStatusMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not run an idle interval when auto-scrape is disabled", async () => {
    getSchedulerStatusMock.mockResolvedValue(makeStatus({ isEnabled: false, nextRun: null }));

    renderWithQueryClient(<ScrapeCountdown />);
    await advance(0);

    expect(screen.getByText("Auto-scrape off")).toBeTruthy();
    expect(getSchedulerStatusMock).toHaveBeenCalledTimes(1);

    await advance(5_000);
    expect(getSchedulerStatusMock).toHaveBeenCalledTimes(1);
  });

  it("refreshes only once per elapsed nextRun and stops ticking afterwards", async () => {
    getSchedulerStatusMock.mockResolvedValue(
      makeStatus({ nextRun: new Date(Date.now() - 1_000).toISOString() })
    );

    renderWithQueryClient(<ScrapeCountdown />);
    await advance(0);
    expect(getSchedulerStatusMock).toHaveBeenCalledTimes(2);

    await advance(5_000);
    expect(getSchedulerStatusMock).toHaveBeenCalledTimes(2);
  });

  it("renders future countdown immediately without flashing and refreshes once upon expiry", async () => {
    getSchedulerStatusMock.mockResolvedValue(
      makeStatus({ nextRun: new Date(Date.now() + 2_000).toISOString() })
    );

    renderWithQueryClient(<ScrapeCountdown />);
    await advance(0);
    expect(screen.getByText("Next: 2s")).toBeTruthy();
    expect(getSchedulerStatusMock).toHaveBeenCalledTimes(1);

    await advance(1_000);
    expect(screen.getByText("Next: 1s")).toBeTruthy();
    expect(getSchedulerStatusMock).toHaveBeenCalledTimes(1);

    await advance(1_000);
    expect(screen.getByText("Calculating...")).toBeTruthy();
    expect(getSchedulerStatusMock).toHaveBeenCalledTimes(2);

    await advance(5_000);
    expect(getSchedulerStatusMock).toHaveBeenCalledTimes(2);
  });
});
