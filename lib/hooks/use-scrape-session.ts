"use client";

import { getScrapeSessionProgress } from "@/lib/api/clients/runtime";
import type { ScrapeSessionProgress } from "@/lib/api/contracts/runtime";
import { cacheOwnership } from "@/lib/query-keys";

import { sessionPollingInterval } from "./history-polling";
import { useSessionPoll } from "./use-session-poll";

export function useScrapeSession(
  sessionId: string | null,
  onSettled?: (progress: ScrapeSessionProgress) => void,
  onPollError?: (error: unknown) => void
) {
  return useSessionPoll({
    sessionId,
    queryKey: ["runtime", "scrape-session", sessionId],
    queryFn: getScrapeSessionProgress,
    isTerminal: (progress) => sessionPollingInterval(progress) === false,
    onCacheSettle: cacheOwnership.updateScrapeHistoryStatus,
    onSettled,
    onPollError,
  });
}
