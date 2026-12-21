"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";

import { getMatchSession } from "@/lib/api/clients/runtime";
import type { MatchSessionProgress } from "@/lib/api/contracts/runtime";
import { cacheOwnership, queryKeys } from "@/lib/query-keys";

import { sessionPollingInterval, sessionPollRetryDelay, shouldRetrySessionPoll } from "./history-polling";
import { useProgressRefresh } from "./use-progress-refresh";
import { useSessionPoll } from "./use-session-poll";

const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);

export function useMatchSession(
  sessionId: string | null,
  options: { includeJobs?: boolean; onSettled?: (progress: MatchSessionProgress) => void; onPollError?: (error: unknown) => void } = {}
) {
  const queryClient = useQueryClient();
  const summaryKey = [...queryKeys.runtime.matchSession(sessionId), "summary"];
  const query = useSessionPoll({
    sessionId,
    queryKey: summaryKey,
    queryFn: (id) => getMatchSession(id, true),
    isTerminal: (progress) => TERMINAL_STATUSES.has(progress.status),
    onCacheSettle: cacheOwnership.matchCompletion,
    onSettled: options.onSettled,
    onPollError: options.onPollError,
  });

  const detailKey = [...queryKeys.runtime.matchSession(sessionId), "detail"];
  const detail = useQuery({
    queryKey: detailKey,
    queryFn: () => getMatchSession(sessionId!),
    enabled: Boolean(sessionId && options.includeJobs),
    retry: shouldRetrySessionPoll,
    retryDelay: sessionPollRetryDelay,
    refetchInterval: ({ state }) => {
      const summary = queryClient.getQueryState<MatchSessionProgress>(summaryKey);
      if (sessionPollingInterval(summary?.data, { status: summary?.status }) === false) return false;
      return sessionPollingInterval(undefined, { status: state.status }) === false ? false : 30_000;
    },
  });
  useProgressRefresh(detailKey, options.includeJobs ? query.data?.revision : undefined);

  return {
    ...query,
    data: query.data && options.includeJobs && detail.data
      ? { ...query.data, jobs: detail.data.jobs, jobPagination: detail.data.jobPagination }
      : query.data,
  };
}
