"use client";

import { useState } from "react";

import { useQuery } from "@tanstack/react-query";
import { Archive, Briefcase, Building2, Filter, Plus } from "lucide-react";

import { TRIGGER_LABELS } from "@/components/history/shared/constants";
import {
  SessionDetailError,
  SessionDetailHeader,
  SessionDetailLoading,
  SessionOverviewHeader,
  SessionProgressBar,
} from "@/components/history/shared/session-chrome";
import { SessionStat } from "@/components/history/shared/session-primitives";
import { useSessionDetailActions } from "@/components/history/shared/use-session-actions";
import { Pagination } from "@/components/ui/pagination";
import { getScrapeHistoryDetail } from "@/lib/api/clients/history";
import { useProgressRefresh } from "@/lib/hooks/use-progress-refresh";
import { useScrapeSession } from "@/lib/hooks/use-scrape-session";
import { queryKeys } from "@/lib/query-keys";
import { formatDateTime } from "@/lib/utils/format";
import { getScrapeSessionStatusConfig } from "@/lib/utils/status-config";

import { CompanyProgressList } from "./company-progress-list";

interface SessionDetailProps {
  sessionId: string;
}

export function SessionDetail({ sessionId }: SessionDetailProps) {
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const offset = (currentPage - 1) * pageSize;
  const detailParams = { offset, limit: pageSize };
  const sessionProgress = useScrapeSession(sessionId);
  useProgressRefresh(queryKeys.scrapeHistory.detail(sessionId, detailParams), sessionProgress.data?.revision);
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: queryKeys.scrapeHistory.detail(sessionId, detailParams),
    queryFn: async () => getScrapeHistoryDetail(sessionId, detailParams),
    // Periodic fallback catches metadata edits with unchanged progress counts.
    refetchInterval: () => sessionProgress.data && (sessionProgress.data.status === "in_progress" || sessionProgress.data.status === "queued") ? 30_000 : false,
  });

  const { stopMutation, deleteMutation } = useSessionDetailActions("scrape", sessionId);

  if (isLoading) return <SessionDetailLoading />;

  if (error || !data) {
    return (
      <SessionDetailError
        error={error}
        fallbackMessage="Scrape session details could not be loaded."
        onRetry={() => void refetch()}
        backHref="/history"
        backLabel="Back to History"
      />
    );
  }

  const { session, logs, pagination, hasActiveWork, queueItems, progressCounts } = data;
  const sessionStatusConfig = getScrapeSessionStatusConfig(session.status, session.outcomeCounts ?? progressCounts);
  const outcomeCounts = session.outcomeCounts ?? { ...progressCounts, skipped: 0 };
  const sessionDisplayTime = session.scheduledForAt ? new Date(session.scheduledForAt) : session.startedAt;
  const finished = progressCounts.success + progressCounts.partial + progressCounts.failed + progressCounts.cancelled;
  const totalCompanies = Math.max(session.companiesTotal ?? 0, pagination.total);
  const progress = totalCompanies ? Math.round((finished / totalCompanies) * 100) : 0;
  const hasActiveQueueWork = hasActiveWork;
  const hasJobStats = [
    session.totalJobsFound,
    session.totalJobsAdded,
    session.totalJobsFiltered,
    session.totalJobsArchived,
  ].some((value) => (value ?? 0) > 0);
  const totalPages = Math.max(1, Math.ceil(pagination.total / pageSize));

  return (
    <div className="space-y-6">
      <SessionDetailHeader
        backHref="/history/scrape"
        backLabel="Back to History"
        canStop={session.status === "in_progress"}
        isStopping={stopMutation.isPending}
        onStop={() => stopMutation.mutate()}
        isDeleting={deleteMutation.isPending}
        onDelete={() => deleteMutation.mutate()}
        deleteDisabled={session.status === "in_progress" || hasActiveQueueWork}
        deleteTitle={hasActiveQueueWork ? "Wait for running queue work to stop" : undefined}
      />

      {/* Session Overview Card */}
      <div className="rounded-lg border border-border bg-card">
        <SessionOverviewHeader
          title="Scrape Session"
          statusConfig={sessionStatusConfig}
          metaItems={[
            formatDateTime(sessionDisplayTime),
            TRIGGER_LABELS[session.triggerSource] || session.triggerSource,
          ]}
        />

        {session.skipReason && (
          <div className="mx-5 mb-5 rounded-md border border-amber-500/20 bg-amber-500/10 px-4 py-3 text-sm text-amber-300">
            {session.skipReason}
          </div>
        )}

        {session.status === "in_progress" && (
          <SessionProgressBar label="Processing Companies..." progress={progress} className="px-5 py-3" />
        )}

        {/* Summary Stats */}
        <div className="flex flex-wrap items-center gap-x-7 gap-y-2.5 border-t border-border/60 px-5 py-3.5">
          <SessionStat size="md" value={`${finished}/${totalCompanies}`} label="companies" icon={Building2} />
          {hasJobStats && (
            <>
              <SessionStat size="md" value={session.totalJobsFound || 0} label="jobs found" icon={Briefcase} />
              <SessionStat size="md" value={session.totalJobsAdded || 0} label="new" icon={Plus} accent="emerald" />
              <SessionStat size="md" value={session.totalJobsFiltered || 0} label="filtered" icon={Filter} />
              <SessionStat size="md" value={session.totalJobsArchived || 0} label="archived" icon={Archive} />
            </>
          )}
        </div>
        <div
          role="group"
          aria-label="Session company progress"
          className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1.5 border-t border-border/60 px-5 py-3 text-xs tabular-nums"
        >
          <span className="mr-auto text-muted-foreground">{finished} of {totalCompanies} finished</span>
          <span className="text-emerald-400">{outcomeCounts.success} successful</span>
          <span className="text-amber-400">{outcomeCounts.partial} partial</span>
          <span className="text-red-400">{outcomeCounts.failed} failed</span>
          {outcomeCounts.skipped > 0 && <span className="text-muted-foreground">{outcomeCounts.skipped} skipped</span>}
          <span className="text-blue-400">{progressCounts.running} running</span>
          <span className="text-muted-foreground">{progressCounts.queued} waiting</span>
          {progressCounts.cancelled > 0 && (
            <span className="text-muted-foreground">{progressCounts.cancelled} cancelled</span>
          )}
        </div>
      </div>

      <CompanyProgressList queueItems={queueItems} logs={logs} prioritizeActive={hasActiveWork} />
      {totalPages > 1 && (
        <Pagination
          ariaLabel="Session records pagination"
          itemLabel="session records"
          currentPage={currentPage}
          totalPages={totalPages}
          totalCount={pagination.total}
          pageSize={pageSize}
          isFetching={isFetching}
          onPageChange={setCurrentPage}
          onPageSizeChange={(size) => {
            setPageSize(size);
            setCurrentPage(1);
          }}
          pageSizeOptions={[25, 50, 100]}
        />
      )}
    </div>
  );
}
