import { CancelledError } from "@tanstack/react-query";

import { APIClientError } from "@/lib/api/errors";

const ACTIVE_SESSION_STATUSES = new Set(["queued", "in_progress"]);
export const MAX_SESSION_POLL_ERROR_COUNT = 3;
const MAX_SESSION_POLL_BACKOFF_MS = 15_000;

export interface SessionPollingQueryState {
  status?: "pending" | "error" | "success";
}

function isTerminalSessionPollError(error: unknown): boolean {
  return (
    error instanceof APIClientError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 429
  );
}

export function isCancelledSessionPollError(error: unknown): boolean {
  if (error instanceof CancelledError) return true;
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

export function shouldRetrySessionPoll(failureCount: number, error: unknown): boolean {
  if (isCancelledSessionPollError(error) || isTerminalSessionPollError(error)) {
    return false;
  }
  return failureCount + 1 < MAX_SESSION_POLL_ERROR_COUNT;
}

export function sessionPollRetryDelay(failureCount: number): number {
  return Math.min(MAX_SESSION_POLL_BACKOFF_MS, 1_000 * 2 ** (Math.max(0, failureCount) + 1));
}

export function historyPollingInterval(
  sessions: ReadonlyArray<{ status: string }>
): 1_000 | false {
  return sessions.some((session) => ACTIVE_SESSION_STATUSES.has(session.status))
    ? 1_000
    : false;
}

export function sessionPollingInterval(
  progress?: { status: string; nextAttemptAt?: string | Date | null; hasActiveWork?: boolean },
  queryState?: SessionPollingQueryState
): number | false {
  if (queryState?.status === "error") {
    return false;
  }
  if (!progress) return 1_000;
  if (!ACTIVE_SESSION_STATUSES.has(progress.status) && !progress.hasActiveWork) return false;
  const next = progress.nextAttemptAt ? new Date(progress.nextAttemptAt).getTime() - Date.now() : 0;
  return next > 1_000 ? Math.min(MAX_SESSION_POLL_BACKOFF_MS, Math.max(1_000, next)) : 1_000;
}
