"use client";

import { useEffect, useRef } from "react";

import { useQuery, useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";

import {
  isCancelledSessionPollError,
  sessionPollingInterval,
  sessionPollRetryDelay,
  shouldRetrySessionPoll,
} from "./history-polling";

interface SessionProgressBase {
  sessionId: string;
  status: string;
  nextAttemptAt?: string | Date | null;
  hasActiveWork?: boolean;
}

interface UseSessionPollOptions<TProgress extends SessionProgressBase> {
  sessionId: string | null;
  queryKey: QueryKey;
  queryFn: (sessionId: string) => Promise<TProgress>;
  isTerminal: (progress: TProgress) => boolean;
  onCacheSettle: (queryClient: QueryClient) => Promise<void> | void;
  onSettled?: (progress: TProgress) => void;
  onPollError?: (error: unknown) => void;
}

export function useSessionPoll<TProgress extends SessionProgressBase>(options: UseSessionPollOptions<TProgress>) {
  const queryClient = useQueryClient();
  const settled = useRef(new Set<string>());
  const callbacks = useRef(options);
  useEffect(() => {
    callbacks.current = options;
  });

  const query = useQuery<TProgress>({
    queryKey: options.queryKey,
    queryFn: () => options.queryFn(options.sessionId!),
    enabled: Boolean(options.sessionId),
    retry: shouldRetrySessionPoll,
    retryDelay: sessionPollRetryDelay,
    refetchInterval: ({ state }) => sessionPollingInterval(state.data, { status: state.status }),
  });

  useEffect(() => {
    const progress = query.data;
    if (!progress || !callbacks.current.isTerminal(progress) || settled.current.has(progress.sessionId)) return;
    settled.current.add(progress.sessionId);
    void callbacks.current.onCacheSettle(queryClient);
    callbacks.current.onSettled?.(progress);
  }, [query.data, queryClient]);

  useEffect(() => {
    if (!options.sessionId || !query.isError || query.errorUpdateCount === 0 || isCancelledSessionPollError(query.error)) return;
    if (settled.current.has(options.sessionId)) return;
    settled.current.add(options.sessionId);
    callbacks.current.onPollError?.(query.error);
  }, [options.sessionId, query.error, query.errorUpdateCount, query.isError]);

  return query;
}
