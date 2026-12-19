"use client";

import { CheckCircle2, History, Loader2, Sparkles, Timer } from "lucide-react";

import { OverviewCard } from "@/components/history/shared/overview-card";
import { SessionGroups } from "@/components/history/shared/session-groups";
import { ApiErrorState } from "@/components/ui/api-error-state";
import { Pagination } from "@/components/ui/pagination";
import { getMatchHistoryList } from "@/lib/api/clients/history";
import { historyPollingInterval } from "@/lib/hooks/history-polling";
import { useHistoryPagination } from "@/lib/hooks/use-history-pagination";
import { queryKeys } from "@/lib/query-keys";
import {
  formatDurationMs,
  formatRelativeTime,
} from "@/lib/utils/format";

import { AIUsageOverview } from "./ai-usage-overview";
import { MatchSessionCard } from "./match-session-card";

export function MatchHistoryTab() {
  const { data, isLoading, error, refetch, currentPage, totalCount, showPagination, paginationProps } = useHistoryPagination({
    queryKey: queryKeys.matchHistory.list,
    queryFn: getMatchHistoryList,
    refetchInterval: (history) => historyPollingInterval(history?.sessions || []),
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error) {
    return (
      <ApiErrorState
        error={error}
        fallbackMessage="Match history could not be loaded."
        onRetry={() => void refetch()}
      />
    );
  }

  const sessions = data?.sessions || [];
  const stats = data?.stats;

  if (totalCount === 0 && sessions.length === 0) {
    return (
      <div className="space-y-6">
        <AIUsageOverview group="matching" />
        <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border py-12">
          <Sparkles className="h-12 w-12 text-muted-foreground" />
          <h3 className="mt-4 text-lg font-medium text-foreground">No match history yet</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Match jobs from the Settings page to start tracking match history
          </p>
        </div>
      </div>
    );
  }

  // Sessions come back newest-first, so the first row is the latest run overall.
  const lastRunAt = sessions[0]?.startedAt ? new Date(sessions[0].startedAt) : null;

  return (
    <div className="space-y-6">
      <AIUsageOverview group="matching" />

      {/* Summary Stats */}
      {stats && stats.totalSessions > 0 && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <OverviewCard
            label="Sessions"
            value={stats.totalSessions}
            icon={History}
            detail={
              currentPage === 1 && lastRunAt
                ? `Last run ${formatRelativeTime(lastRunAt)}`
                : undefined
            }
          />
          <OverviewCard
            label="Match rate"
            value={`${stats.successRate}%`}
            icon={CheckCircle2}
            accent="text-emerald-400"
            detail="Share of attempted jobs matched"
          />
          <OverviewCard
            label="Jobs matched"
            value={stats.totalJobsMatched}
            icon={Sparkles}
            accent="text-purple-400"
          />
          <OverviewCard
            label="Avg duration"
            value={formatDurationMs(stats.avgDuration)}
            icon={Timer}
            detail="Per completed session"
          />
        </div>
      )}

      <SessionGroups
        sessions={sessions}
        renderSession={(session) => <MatchSessionCard key={session.id} session={session} />}
      />

      {showPagination ? (
        <Pagination
          {...paginationProps}
          ariaLabel="Match history pagination"
          itemLabel="sessions"
          pageSizeOptions={[10, 20, 50]}
        />
      ) : null}
    </div>
  );
}
