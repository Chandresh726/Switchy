"use client";

import { useState } from "react";
import type { MouseEvent } from "react";
import { useRouter } from "next/navigation";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import * as historyApi from "@/lib/api/clients/history";
import { getApiErrorMessage } from "@/lib/api/error-presentation";
import { cacheOwnership, queryKeys } from "@/lib/query-keys";

export type HistorySessionKind = "match" | "scrape";

interface SessionCacheRecord {
  id: string;
  status: string;
  completedAt: Date | string | null;
}

const SESSION_CONFIG = {
  match: {
    listQueryKey: () => queryKeys.matchHistory.lists(),
    detailRootQueryKey: (id: string) => queryKeys.matchHistory.detailRoot(id),
    deleteSession: (id: string) => historyApi.deleteMatchHistorySession(id),
    cancelSession: (id: string) => historyApi.cancelMatchHistorySession(id),
    clearCache: cacheOwnership.clearMatchHistory,
    updateStatusCache: cacheOwnership.updateMatchHistoryStatus,
    deleteRedirectHref: "/history/ai/matching",
    deleteSuccess: "Match session deleted successfully",
    cardDeleteError: "Failed to delete match session",
    detailDeleteError: "Failed to delete match session",
    stopSuccess: "Stopping match session",
    stopError: "Failed to stop match session",
  },
  scrape: {
    listQueryKey: () => queryKeys.scrapeHistory.lists(),
    detailRootQueryKey: (id: string) => queryKeys.scrapeHistory.detailRoot(id),
    deleteSession: (id: string) => historyApi.deleteScrapeHistorySession(id),
    cancelSession: (id: string) => historyApi.cancelScrapeHistorySession(id),
    clearCache: cacheOwnership.clearScrapeHistory,
    updateStatusCache: cacheOwnership.updateScrapeHistoryStatus,
    deleteRedirectHref: "/history/scrape",
    deleteSuccess: "Session deleted successfully",
    cardDeleteError: "Failed to delete session",
    detailDeleteError: "Failed to delete scrape session",
    stopSuccess: "Stopping scrape session",
    stopError: "Failed to stop scrape session",
  },
} as const;

export function useSessionCardActions(kind: HistorySessionKind, sessionId: string) {
  const [isDeleting, setIsDeleting] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const queryClient = useQueryClient();
  const config = SESSION_CONFIG[kind];

  const handleDelete = async () => {
    setIsDeleting(true);
    try {
      await config.deleteSession(sessionId);
      void config.clearCache(queryClient);
      toast.success(config.deleteSuccess);
    } catch (error) {
      console.error("Failed to delete session:", error);
      toast.error(getApiErrorMessage(error, config.cardDeleteError));
    } finally {
      setIsDeleting(false);
    }
  };

  const handleStop = async () => {
    setIsStopping(true);
    const now = new Date();
    queryClient.setQueriesData<{ sessions?: SessionCacheRecord[] }>(
      { queryKey: config.listQueryKey() },
      (old) =>
        old?.sessions
          ? {
              ...old,
              sessions: old.sessions.map((item) =>
                item.id === sessionId ? { ...item, status: "failed", completedAt: now } : item
              ),
            }
          : old
    );
    queryClient.setQueriesData<{ session?: { status: string; completedAt: Date | string | null } }>(
      { queryKey: config.detailRootQueryKey(sessionId) },
      (old) =>
        old?.session ? { ...old, session: { ...old.session, status: "failed", completedAt: now } } : old
    );

    try {
      await config.cancelSession(sessionId);
      toast.success(config.stopSuccess);
      void config.updateStatusCache(queryClient);
    } catch (error) {
      console.error("Failed to stop session:", error);
      toast.error(getApiErrorMessage(error, config.stopError));
      void config.updateStatusCache(queryClient);
    } finally {
      setIsStopping(false);
    }
  };

  const handleActionAreaClick = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
  };

  return { isDeleting, isStopping, handleDelete, handleStop, handleActionAreaClick };
}

export function useSessionDetailActions(kind: HistorySessionKind, sessionId: string) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const config = SESSION_CONFIG[kind];

  const stopMutation = useMutation({
    mutationFn: async () => config.cancelSession(sessionId),
    onSuccess: () => {
      toast.success(config.stopSuccess);
      void config.updateStatusCache(queryClient);
    },
    onError: (mutationError) => {
      toast.error(getApiErrorMessage(mutationError, config.stopError));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => config.deleteSession(sessionId),
    onSuccess: () => {
      void config.clearCache(queryClient);
      router.push(config.deleteRedirectHref);
    },
    onError: (mutationError) => {
      toast.error(getApiErrorMessage(mutationError, config.detailDeleteError));
    },
  });

  return { stopMutation, deleteMutation };
}
