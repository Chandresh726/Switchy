"use client";

import type { FormEvent, ReactNode } from "react";

import { Loader2, Pencil, Plus, Save, Trash2, X } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export function ProfileEntryFormShell({
  onSubmit,
  onCancel,
  isEdit,
  isPending,
  editTitle,
  addTitle,
  children,
}: {
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
  isEdit: boolean;
  isPending: boolean;
  editTitle: string;
  addTitle: string;
  children: ReactNode;
}) {
  return (
    <form onSubmit={onSubmit} className="space-y-4 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h4 className="text-sm font-medium text-foreground">{isEdit ? editTitle : addTitle}</h4>
        <div className="flex justify-end gap-2">
          <Button type="submit" size="sm" disabled={isPending}>
            {isPending ? (
              <Loader2 data-icon="inline-start" className="animate-spin" />
            ) : isEdit ? (
              <Save data-icon="inline-start" />
            ) : (
              <Plus data-icon="inline-start" />
            )}
            {isEdit ? "Save Changes" : addTitle}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
      {children}
    </form>
  );
}

export function ResumeReviewChangeRow({
  kind,
  changedFields,
  ignoreLabel,
  onIgnore,
  children,
}: {
  kind: "add" | "update";
  changedFields: string[];
  ignoreLabel: string;
  onIgnore: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between rounded border border-emerald-500/30 bg-emerald-500/15 p-2">
      <div className="flex items-center gap-2 text-sm">
        <Badge variant="outline">{kind === "add" ? "New" : "Update"}</Badge>
        <div>
          {children}
          {changedFields.length > 0 ? (
            <p className="text-xs text-emerald-600/80 dark:text-emerald-400/90">
              Changes: {changedFields.join(", ")}
            </p>
          ) : null}
        </div>
      </div>
      <button
        type="button"
        aria-label={ignoreLabel}
        onClick={onIgnore}
        className="rounded p-1 text-emerald-600 hover:bg-emerald-500/20 hover:text-emerald-700 dark:text-emerald-400 dark:hover:text-emerald-300"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

export function ProfileEntryCard({
  isEditing,
  onEdit,
  onDelete,
  children,
}: {
  isEditing: boolean;
  onEdit: () => void;
  onDelete: () => void;
  children: ReactNode;
}) {
  return (
    <div className={`group rounded-lg border border-border bg-card p-4 ${isEditing ? "opacity-50" : ""}`}>
      <div className="flex items-start justify-between">
        <div className="space-y-1">{children}</div>
        <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
          <Button variant="ghost" size="icon-sm" onClick={onEdit} disabled={isEditing}>
            <Pencil className="h-4 w-4 text-muted-foreground hover:text-foreground" />
          </Button>
          <Button variant="ghost" size="icon-sm" onClick={onDelete}>
            <Trash2 className="h-4 w-4 text-muted-foreground hover:text-red-400" />
          </Button>
        </div>
      </div>
    </div>
  );
}
