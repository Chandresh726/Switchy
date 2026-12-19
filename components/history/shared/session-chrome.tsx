"use client";

import type { ReactNode } from "react";
import Link from "next/link";

import { ArrowLeft, Loader2, Square, Trash2 } from "lucide-react";

import { ApiErrorState } from "@/components/ui/api-error-state";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatDate, formatTime } from "@/lib/utils/format";
import type { StatusConfig } from "@/lib/utils/status-config";

import { TRIGGER_LABELS } from "./constants";
import { SessionDeleteDialog } from "./session-delete-dialog";
import { MetaLine, StatusPill, StatusRail, statusPillClass } from "./session-primitives";
import { useSessionCardActions } from "./use-session-actions";
import type { HistorySessionKind } from "./use-session-actions";

export function SessionProgressBar({
  label,
  progress,
  className,
}: {
  label: string;
  progress: number;
  className?: string;
}) {
  return (
    <div className={cn("border-t border-border/60", className)}>
      <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground">
        <span>{label}</span>
        <span className="tabular-nums">{progress}%</span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
        <div
          className="h-full bg-blue-500 transition-all duration-300"
          style={{ width: `${progress}%` }}
        />
      </div>
    </div>
  );
}

interface SessionCardShellProps {
  sessionId: string;
  href: string;
  kind: HistorySessionKind;
  statusConfig: StatusConfig;
  displayTime: Date | null;
  triggerSource: string;
  metaItems: Array<string | null | undefined | false>;
  headerExtra?: ReactNode;
  canStop: boolean;
  children?: ReactNode;
}

export function SessionCardShell({
  sessionId,
  href,
  kind,
  statusConfig,
  displayTime,
  triggerSource,
  metaItems,
  headerExtra,
  canStop,
  children,
}: SessionCardShellProps) {
  const StatusIcon = statusConfig.icon;
  const { isDeleting, isStopping, handleDelete, handleStop, handleActionAreaClick } =
    useSessionCardActions(kind, sessionId);

  return (
    <Link
      href={href}
      className="group relative block overflow-hidden rounded-lg border border-border bg-card transition-colors hover:border-border/60"
    >
      <StatusRail className={statusConfig.railColor} />
      <div className="py-4 pl-5 pr-4 sm:pl-6 sm:pr-5">
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-md", statusConfig.bgColor)}>
              <StatusIcon className={cn("h-5 w-5", statusConfig.color)} />
            </div>
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-2">
                <h3 className="truncate text-[15px] font-semibold text-foreground">
                  {formatDate(displayTime)}{" "}
                  <span className="font-normal text-muted-foreground">at</span>{" "}
                  {formatTime(displayTime)}
                </h3>
                <span className="shrink-0 rounded border border-border bg-muted/40 px-2 py-1 text-[11px] leading-none text-muted-foreground">
                  {TRIGGER_LABELS[triggerSource] || triggerSource}
                </span>
              </div>
              <MetaLine className="mt-1" items={metaItems} />
              {headerExtra}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <div className="flex items-center gap-1" onClick={handleActionAreaClick}>
              {canStop && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-amber-400 opacity-0 transition-opacity hover:bg-amber-500/10 hover:text-amber-300 group-hover:opacity-100"
                  onClick={handleStop}
                  disabled={isStopping}
                  title="Stop Session"
                >
                  {isStopping ? <Loader2 className="animate-spin" /> : <Square />}
                </Button>
              )}
              <SessionDeleteDialog kind={kind} onDelete={handleDelete} isDeleting={isDeleting} />
            </div>
            <StatusPill label={statusConfig.label} className={statusPillClass(statusConfig)} />
          </div>
        </div>
        {children}
      </div>
    </Link>
  );
}

export function SessionDetailLoading() {
  return (
    <div className="flex items-center justify-center py-12">
      <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
    </div>
  );
}

export function SessionDetailError({
  error,
  fallbackMessage,
  onRetry,
  backHref,
  backLabel,
}: {
  error: unknown;
  fallbackMessage: string;
  onRetry: () => void;
  backHref: string;
  backLabel: string;
}) {
  return (
    <div className="space-y-3">
      <ApiErrorState error={error} fallbackMessage={fallbackMessage} onRetry={onRetry} />
      <Link href={backHref}>
        <Button variant="ghost" className="mt-2">
          <ArrowLeft className="mr-2 h-4 w-4" />
          {backLabel}
        </Button>
      </Link>
    </div>
  );
}

export function SessionDetailHeader({
  backHref,
  backLabel,
  canStop,
  isStopping,
  onStop,
  isDeleting,
  onDelete,
  deleteDisabled,
  deleteTitle,
}: {
  backHref: string;
  backLabel: string;
  canStop: boolean;
  isStopping: boolean;
  onStop: () => void;
  isDeleting: boolean;
  onDelete: () => void;
  deleteDisabled?: boolean;
  deleteTitle?: string;
}) {
  return (
    <div className="flex items-center justify-between">
      <Link href={backHref}>
        <Button variant="ghost" className="text-muted-foreground hover:text-foreground -ml-2 pl-2">
          <ArrowLeft className="mr-2 h-4 w-4" />
          {backLabel}
        </Button>
      </Link>
      <div className="flex items-center gap-2">
        {canStop && (
          <Button
            variant="outline"
            size="sm"
            className="border-amber-500/20 text-amber-400 hover:bg-amber-500/10 hover:text-amber-300"
            onClick={onStop}
            disabled={isStopping}
          >
            <Square className="mr-2 h-4 w-4" />
            {isStopping ? "Stopping..." : "Stop Session"}
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          className="border-red-500/20 text-red-400 hover:bg-red-500/10 hover:text-red-300"
          onClick={onDelete}
          disabled={isDeleting || deleteDisabled}
          title={deleteTitle}
        >
          <Trash2 className="mr-2 h-4 w-4" />
          {isDeleting ? "Deleting..." : "Delete Session"}
        </Button>
      </div>
    </div>
  );
}

export function SessionOverviewHeader({
  title,
  statusConfig,
  metaItems,
  headerExtra,
}: {
  title: string;
  statusConfig: StatusConfig;
  metaItems: Array<string | null | undefined | false>;
  headerExtra?: ReactNode;
}) {
  const StatusIcon = statusConfig.icon;
  return (
    <div className="flex items-start justify-between gap-4 p-5">
      <div className="flex items-center gap-3">
        <div className={cn("flex h-11 w-11 shrink-0 items-center justify-center rounded-lg", statusConfig.bgColor)}>
          <StatusIcon className={cn("h-5 w-5", statusConfig.color)} />
        </div>
        <div className="min-w-0">
          <h1 className="text-lg font-semibold text-foreground">{title}</h1>
          <MetaLine className="mt-1" items={metaItems} />
          {headerExtra}
        </div>
      </div>
      <StatusPill label={statusConfig.label} className={statusPillClass(statusConfig)} />
    </div>
  );
}
