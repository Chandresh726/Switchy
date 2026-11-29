import { describe, expect, it } from "vitest";

import { countScrapeSessionOutcomes, resolveScrapeSessionOutcome } from "@/lib/scraper/session-outcome";

describe("scrape session health", () => {
  it.each([
    [149, 1, 1, 0, 0, "completed"],
    [19, 0, 1, 0, 80, "completed"],
    [18, 1, 1, 0, 80, "partial"],
    [1, 0, 1, 0, 0, "partial"],
    [0, 2, 0, 0, 0, "partial"],
    [0, 0, 2, 0, 0, "failed"],
    [99, 0, 0, 1, 0, "partial"],
    [0, 0, 0, 2, 0, "failed"],
    [0, 0, 1, 0, 50, "failed"],
    [0, 0, 0, 0, 50, "completed"],
    [0, 0, 0, 0, 0, "completed"],
  ] as const)("classifies %i successes, %i partials, %i failures, %i cancellations, %i skips as %s", (success, partial, failed, cancelled, skipped, expected) => {
    expect(resolveScrapeSessionOutcome({ success, partial, failed, cancelled, skipped })).toBe(expected);
  });

  it("fails a partial attempt that produced no usable results", () => {
    expect(resolveScrapeSessionOutcome({ success: 0, partial: 1, failed: 0, cancelled: 0, skipped: 0 }, false)).toBe("failed");
  });

  it("keeps intentional skips, partials, errors, and active work separate", () => {
    expect(countScrapeSessionOutcomes([
      { status: "success" }, { status: "success", skipped: true },
      { status: "partial" }, { status: "error" }, { status: "failed" },
      { status: "cancelled" }, { status: "queued" }, { status: "running" },
    ])).toEqual({ success: 1, partial: 1, failed: 2, cancelled: 1, skipped: 1 });
  });
});
