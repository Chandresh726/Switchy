"use client";

import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { patchSettings } from "@/lib/api/clients/settings";
import type { Settings } from "@/lib/api/contracts/settings";
import { getApiErrorMessage } from "@/lib/api/error-presentation";
import { cacheOwnership, queryKeys } from "@/lib/query-keys";

interface SettingsAutosaveOptions<T> {
  edits: T;
  setEdits: Dispatch<SetStateAction<T>>;
  updates: Record<string, unknown>;
  enabled: boolean;
  delay: number;
  errorMessage: string;
  cache?: "settings" | "scheduler" | "invalidate";
  onSaved?: (data: Settings, previous: Settings | undefined) => void;
}

interface SettingsSave<T> {
  updates: Record<string, unknown>;
  snapshot: T;
  signature: string;
}

export const SETTINGS_SAVE_SCOPE = { id: "settings-autosave" };

export const useSettingsAutosave = <T extends object>({
  edits,
  setEdits,
  updates,
  enabled,
  delay,
  errorMessage,
  cache = "settings",
  onSaved,
}: SettingsAutosaveOptions<T>) => {
  const queryClient = useQueryClient();
  const attempt = useRef<{ variables: SettingsSave<T>; result: Promise<boolean> } | null>(null);
  const failed = useRef<SettingsSave<T> | null>(null);
  const latest = useRef<SettingsSave<T> | null>(null);
  const { mutateAsync, isPending } = useMutation({
    scope: SETTINGS_SAVE_SCOPE,
    mutationFn: ({ updates }: SettingsSave<T>) => delay === 0
      ? patchSettings(updates, { keepalive: true })
      : patchSettings(updates),
    onSuccess: async (data, variables) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.settings.detail(), exact: true });
      const previous = queryClient.getQueryData<Settings>(queryKeys.settings.detail());
      queryClient.setQueryData(queryKeys.settings.detail(), data);
      if (cache === "invalidate")
        void cacheOwnership.settingsMutation(queryClient);
      if (cache === "scheduler")
        void queryClient.invalidateQueries({
          queryKey: queryKeys.runtime.scheduler(),
        });
      if (attempt.current?.variables === variables) {
        setEdits((current) => {
          const next = { ...current };
          for (const key of Object.keys(variables.snapshot) as Array<keyof T>) {
            if (Object.is(current[key], variables.snapshot[key])) delete next[key];
          }
          return next;
        });
      }
      onSaved?.(data, previous);
    },
    onError: (error, variables) => {
      if (attempt.current?.variables !== variables || latest.current?.signature !== variables.signature) return;
      failed.current = variables;
      toast.error(getApiErrorMessage(error, errorMessage), {
        action: {
          label: "Retry",
          onClick: () => {
            const draft = latest.current;
            if (failed.current === variables && draft?.signature === variables.signature) void save(draft);
          },
        },
      });
    },
  });

  const save = useCallback((variables: SettingsSave<T>) => {
    if (attempt.current?.variables.signature === variables.signature) return attempt.current.result;
    failed.current = null;
    const result = mutateAsync(variables).then(() => true, () => false);
    const current = { variables, result };
    attempt.current = current;
    void result.then(() => {
      if (attempt.current === current) attempt.current = null;
    });
    return result;
  }, [mutateAsync]);

  // Settings are JSON values. Compare their contents so unrelated renders do not
  // restart the debounce while retaining the original edit references in snapshot.
  const updatesJson = JSON.stringify(updates);
  const signature = JSON.stringify(edits);
  useEffect(() => {
    latest.current = enabled ? { updates: JSON.parse(updatesJson), snapshot: edits, signature } : null;
    if (
      !latest.current ||
      (delay > 0 && isPending) ||
      attempt.current?.variables.signature === signature ||
      failed.current?.signature === signature
    )
      return;
    const draft = latest.current;
    const run = () => void save(draft);
    if (delay === 0) {
      run();
      return;
    }
    const timer = setTimeout(run, delay);
    return () => clearTimeout(timer);
  }, [edits, enabled, isPending, delay, save, signature, updatesJson]);
  useEffect(() => () => { latest.current = null; }, []);

  const flush = () => enabled
    ? save({ updates, snapshot: edits, signature })
    : Promise.resolve(Object.values(edits).every((value) => value === undefined));
  return { flush };
};
