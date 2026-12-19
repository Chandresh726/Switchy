"use client";

import { Archive, Briefcase, Building2, Filter, Plus } from "lucide-react";

import { SessionCardShell, SessionProgressBar } from "@/components/history/shared/session-chrome";
import { SessionStat } from "@/components/history/shared/session-primitives";
import type { ScrapeHistorySession } from "@/lib/api/contracts/history";
import { formatDurationFromDates, formatTime } from "@/lib/utils/format";
import { getScrapeSessionStatusConfig } from "@/lib/utils/status-config";

interface SessionCardProps {
  session: ScrapeHistorySession;
}

export function SessionCard({ session }: SessionCardProps) {
  const statusConfig = getScrapeSessionStatusConfig(session.status, session.outcomeCounts);
  const displayTime = session.scheduledForAt ? new Date(session.scheduledForAt) : session.startedAt;
  const progress = session.companiesTotal
    ? Math.round(((session.companiesCompleted || 0) / session.companiesTotal) * 100)
    : 0;
  const hasJobStats = [
    session.totalJobsFound,
    session.totalJobsAdded,
    session.totalJobsFiltered,
    session.totalJobsArchived,
  ].some((value) => (value ?? 0) > 0);

  return (
    <SessionCardShell
      sessionId={session.id}
      href={`/history/scrape/${session.id}`}
      kind="scrape"
      statusConfig={statusConfig}
      displayTime={displayTime}
      triggerSource={session.triggerSource}
      metaItems={[
        formatDurationFromDates(session.startedAt, session.completedAt),
        session.completedAt && `Finished ${formatTime(session.completedAt)}`,
      ]}
      canStop={session.status === "in_progress"}
    >
      {session.skipReason && (
        <div className="mt-3 rounded-md border border-amber-500/15 bg-amber-500/5 px-3 py-2 text-xs text-amber-300">
          {session.skipReason}
        </div>
      )}

      {session.status === "in_progress" && (
        <SessionProgressBar label="Processing Companies..." progress={progress} className="mt-3 pt-3" />
      )}

      <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-border/60 pt-3">
        <SessionStat
          value={`${session.companiesCompleted || 0}/${session.companiesTotal || 0}`}
          label="companies"
          icon={Building2}
        />
        {hasJobStats && (
          <>
            <SessionStat value={session.totalJobsFound || 0} label="found" icon={Briefcase} />
            <SessionStat value={session.totalJobsAdded || 0} label="new" icon={Plus} accent="emerald" />
            <SessionStat value={session.totalJobsFiltered || 0} label="filtered" icon={Filter} />
            <SessionStat value={session.totalJobsArchived || 0} label="archived" icon={Archive} />
          </>
        )}
      </div>
      {session.outcomeCounts && (
        <div role="group" aria-label="Company outcomes" className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums">
          <span className="text-emerald-400">{session.outcomeCounts.success} succeeded</span>
          <span className="text-amber-400">{session.outcomeCounts.partial} partial</span>
          <span className="text-red-400">{session.outcomeCounts.failed} failed</span>
          {session.outcomeCounts.cancelled > 0 && <span className="text-muted-foreground">{session.outcomeCounts.cancelled} cancelled</span>}
          {session.outcomeCounts.skipped > 0 && <span className="text-muted-foreground">{session.outcomeCounts.skipped} skipped</span>}
        </div>
      )}
    </SessionCardShell>
  );
}
