"use client";

import { CheckCircle2, Target, XCircle } from "lucide-react";

import { MatchSessionWait } from "@/components/history/shared/match-session-wait";
import { SessionCardShell, SessionProgressBar } from "@/components/history/shared/session-chrome";
import { SessionStat } from "@/components/history/shared/session-primitives";
import type { MatchHistorySession } from "@/lib/api/contracts/history";
import { formatDurationFromDates, formatTime } from "@/lib/utils/format";
import { getSessionStatusConfig } from "@/lib/utils/status-config";

interface MatchSessionCardProps {
  session: MatchHistorySession;
}

export function MatchSessionCard({ session }: MatchSessionCardProps) {
  const statusConfig = getSessionStatusConfig(session.status);
  const progress = session.jobsTotal
    ? Math.round(((session.jobsCompleted || 0) / session.jobsTotal) * 100)
    : 0;
  const isActiveSession = session.status === "in_progress" || session.status === "queued";
  const hasJobStats = (session.jobsTotal || 0) > 0;

  return (
    <SessionCardShell
      sessionId={session.id}
      href={`/history/ai/matching/${session.id}`}
      kind="match"
      statusConfig={statusConfig}
      displayTime={session.startedAt}
      triggerSource={session.triggerSource}
      metaItems={[
        session.companyName,
        session.status !== "queued" && formatDurationFromDates(session.startedAt, session.completedAt),
        session.completedAt && `Finished ${formatTime(session.completedAt)}`,
      ]}
      headerExtra={<MatchSessionWait session={session} />}
      canStop={isActiveSession}
    >
      {session.status === "in_progress" && (
        <SessionProgressBar label="Matching Jobs..." progress={progress} className="mt-3 pt-3" />
      )}

      {hasJobStats && (
        <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-border/60 pt-3">
          <SessionStat
            value={`${session.jobsCompleted || 0}/${session.jobsTotal || 0}`}
            label="jobs"
            icon={Target}
          />
          <SessionStat
            value={session.jobsSucceeded || 0}
            label="matched"
            icon={CheckCircle2}
            accent="emerald"
          />
          <SessionStat
            value={session.jobsFailed || 0}
            label="failed"
            icon={XCircle}
            accent="red"
          />
        </div>
      )}
    </SessionCardShell>
  );
}
