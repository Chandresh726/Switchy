import { describe, expect, it } from "vitest";

import { resolveRetryDelay } from "@/lib/runtime/retry-policy";
import { canRetryRateLimitInSession } from "@/lib/scraper/queue/rate-limit-policy";
import { countScrapeSessionOutcomes, resolveScrapeSessionOutcome } from "@/lib/scraper/session-outcome";

const firstStartedAt = new Date("2026-11-27T17:30:00Z");
const minutes = (value: number) => new Date(firstStartedAt.getTime() + value * 60_000);
const policy = { baseRetryDelayMs: 100, maxRetryDelayMs: 1_000 };

describe("in-session rate-limit retries", () => {
  it("ends a source that rate limits before returning any successful response", () => {
    expect(canRetryRateLimitInSession({ firstStartedAt, now: minutes(0), retryAfterMs: 60_000, progressed: false })).toBe(false);
  });

  it("waits briefly for a source that is making progress", () => {
    expect(canRetryRateLimitInSession({ firstStartedAt, now: minutes(2), retryAfterMs: 120_000, progressed: true })).toBe(true);
    expect(canRetryRateLimitInSession({ firstStartedAt, now: minutes(2), progressed: true })).toBe(true);
  });

  it("does not hold the session for long cooldowns or past the company budget", () => {
    expect(canRetryRateLimitInSession({ firstStartedAt, now: minutes(1), retryAfterMs: 16 * 60_000, progressed: true })).toBe(false);
    expect(canRetryRateLimitInSession({ firstStartedAt, now: minutes(13), retryAfterMs: 3 * 60_000, progressed: true })).toBe(false);
  });
});

describe("resolveRetryDelay", () => {
  it.each([
    { attemptCount: 0, expected: 100 },
    { attemptCount: 1, expected: 100 },
    { attemptCount: 2, expected: 200 },
    { attemptCount: 5, expected: 1_000 },
  ])("bounds exponential delay for attempt $attemptCount", ({ attemptCount, expected }) => {
    expect(resolveRetryDelay(attemptCount, null, policy)).toBe(expected);
  });

  it("treats retry-after as a minimum and ignores invalid values", () => {
    expect(resolveRetryDelay(1, { retryAfterMs: 750 }, policy)).toBe(750);
    expect(resolveRetryDelay(1, { retryAfterMs: 2_000 }, policy)).toBe(2_000);
    expect(resolveRetryDelay(2, { retryAfterMs: Number.NaN }, policy)).toBe(200);
    expect(resolveRetryDelay(2, { retryAfterMs: -1 }, policy)).toBe(200);
  });
});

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

  it("fails a partial attempt that produced no usable results and separates outcome counts", () => {
    expect(resolveScrapeSessionOutcome({ success: 0, partial: 1, failed: 0, cancelled: 0, skipped: 0 }, false)).toBe("failed");
    expect(countScrapeSessionOutcomes([
      { status: "success" }, { status: "success", skipped: true },
      { status: "partial" }, { status: "error" }, { status: "failed" },
      { status: "cancelled" }, { status: "queued" }, { status: "running" },
    ])).toEqual({ success: 1, partial: 1, failed: 2, cancelled: 1, skipped: 1 });
  });
});
