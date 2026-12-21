"use client";

import { useState, useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { Clock, AlertCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { getSchedulerStatus } from "@/lib/api/clients/runtime";
import type { SchedulerStatusResponse } from "@/lib/api/contracts/runtime";
import { queryKeys } from "@/lib/query-keys";

interface ScrapeCountdownProps {
  className?: string;
}

function formatTimeRemaining(ms: number): string {
  if (ms <= 0) return "now";

  const seconds = Math.floor((ms / 1000) % 60);
  const minutes = Math.floor((ms / (1000 * 60)) % 60);
  const hours = Math.floor(ms / (1000 * 60 * 60));

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
}

export function ScrapeCountdown({ className }: ScrapeCountdownProps) {
  const { data: status, dataUpdatedAt, isLoading, isError, refetch } = useQuery<SchedulerStatusResponse>({
    queryKey: queryKeys.runtime.scheduler(),
    queryFn: async () => {
      return getSchedulerStatus();
    },
    refetchInterval: 10000,
    staleTime: 5000,
  });

  const nextRunKey = status?.nextRun ? String(status.nextRun) : null;
  const nextRunMs = nextRunKey ? new Date(nextRunKey).getTime() : null;
  const shouldTick =
    Boolean(
      status?.isEnabled &&
      status.isActive &&
      !status.isRunning &&
      status.pendingMissedCount === 0
    ) &&
    nextRunMs !== null &&
    Number.isFinite(nextRunMs);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const refreshedNextRunRef = useRef<string | null>(null);
  const effectiveNowMs = Math.max(nowMs, dataUpdatedAt);
  const remainingMs =
    shouldTick && nextRunMs !== null ? Math.max(0, nextRunMs - effectiveNowMs) : null;

  useEffect(() => {
    if (!shouldTick || nextRunKey === null || nextRunMs === null) {
      return;
    }

    const triggerExpiryRefresh = () => {
      if (refreshedNextRunRef.current !== nextRunKey) {
        refreshedNextRunRef.current = nextRunKey;
        void refetch();
      }
    };

    if (nextRunMs <= Date.now()) {
      triggerExpiryRefresh();
      return;
    }

    const interval = setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (nextRunMs <= current) {
        clearInterval(interval);
        triggerExpiryRefresh();
      }
    }, 1000);

    return () => clearInterval(interval);
  }, [nextRunKey, nextRunMs, refetch, shouldTick]);

  if (isLoading) {
    return (
      <div className={cn("flex items-center gap-2 text-sm text-muted-foreground", className)}>
        <Clock className="h-4 w-4" />
        <span>Loading...</span>
      </div>
    );
  }

  if (isError || !status) {
    return (
      <div className={cn("flex items-center gap-2 text-sm text-yellow-500", className)}>
        <AlertCircle className="h-4 w-4" />
        <span>Scheduler status unavailable</span>
      </div>
    );
  }

  if (!status.isEnabled) {
    return (
      <div className={cn("flex items-center gap-2 text-sm text-muted-foreground", className)}>
        <Clock className="h-4 w-4" />
        <span>Auto-scrape off</span>
      </div>
    );
  }

  if (!status.isActive) {
    return (
      <div className={cn("flex items-center gap-2 text-sm text-yellow-500", className)}>
        <AlertCircle className="h-4 w-4" />
        <span>Scheduler inactive</span>
      </div>
    );
  }

  if (status.isRunning) {
    return (
      <div className={cn("flex items-center gap-2 text-sm text-emerald-400", className)}>
        <Clock className="h-4 w-4 animate-spin" />
        <span>Scraping now...</span>
      </div>
    );
  }

  if (status.pendingMissedCount > 0) {
    return (
      <div className={cn("flex items-center gap-2 text-sm text-amber-400", className)}>
        <AlertCircle className="h-4 w-4" />
        <span>
          Recovery pending for {status.pendingMissedCount} missed run{status.pendingMissedCount === 1 ? "" : "s"}
        </span>
      </div>
    );
  }

  if (remainingMs !== null && remainingMs > 0) {
    return (
      <div className={cn("flex items-center gap-2 text-sm text-muted-foreground", className)}>
        <span className="tabular-nums">Next: {formatTimeRemaining(remainingMs)}</span>
      </div>
    );
  }

  return (
    <div className={cn("flex items-center gap-2 text-sm text-muted-foreground", className)}>
      <Clock className="h-4 w-4" />
      <span>Calculating...</span>
    </div>
  );
}
