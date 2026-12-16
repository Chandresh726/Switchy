"use client";

import { useEffect } from "react";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Power } from "lucide-react";
import { toast } from "sonner";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { getLifecycleStatus, patchLifecyclePreferences } from "@/lib/api/clients/lifecycle";
import { queryKeys } from "@/lib/query-keys";

interface ApplicationSettingsProps {
  keepDeviceAwake: boolean;
  onKeepDeviceAwakeChange: (value: boolean) => void;
}

export const ApplicationSettings = ({ keepDeviceAwake, onKeepDeviceAwakeChange }: ApplicationSettingsProps) => {
  const client = useQueryClient();
  const { data, error } = useQuery({
    queryKey: queryKeys.runtime.lifecycle(),
    queryFn: getLifecycleStatus,
    refetchInterval: (query) => query.state.data?.supported === false ? false : 5000,
  });
  const save = useMutation({
    mutationFn: patchLifecyclePreferences,
    onSuccess: () => { void client.invalidateQueries({ queryKey: queryKeys.runtime.lifecycle() }); },
    onError: (error: Error) => toast.error(error.message),
  });
  useEffect(() => {
    if (error) toast.error("Could not load app settings.", { id: "app-settings-error" });
  }, [error]);

  const disabled = !data?.supported || save.isPending;
  const preferences = data?.preferences;
  const rows = [
    {
      id: "keep-device-awake", label: "Keep awake while scraping or matching",
      checked: data?.keepAwakeSupported === true && keepDeviceAwake,
      disabled: data?.keepAwakeSupported !== true,
      onChange: onKeepDeviceAwakeChange,
      description: "Prevents idle sleep during work. Display and lid settings still apply.",
    },
    {
      id: "start-at-login", label: "Start Switchy at sign-in",
      description: "Start when you sign in on the computer running Switchy.",
      checked: preferences?.startAtLogin ?? false, disabled: disabled || !data?.startupSupported,
      onChange: (startAtLogin: boolean) => save.mutate({ startAtLogin }),
    },
    {
      id: "open-at-login", label: "Open Switchy at sign-in",
      description: "Open a browser on the host when Switchy starts automatically.",
      checked: preferences?.openAtLogin ?? false, disabled: disabled || !preferences?.startAtLogin,
      onChange: (openAtLogin: boolean) => save.mutate({ openAtLogin }),
    },
    {
      id: "automatic-updates", label: "Install updates automatically",
      description: "Check every 30 minutes. Install and restart when Switchy has no active work.",
      checked: preferences?.automaticUpdates ?? false, disabled,
      onChange: (automaticUpdates: boolean) => save.mutate({ automaticUpdates }),
    },
  ];

  return (
    <Card className="rounded-xl border-border bg-card/70">
      <CardHeader className="pb-3">
        <div className="flex items-center gap-2">
          <Power className="h-4 w-4 text-amber-500" />
          <CardTitle className="text-base">Startup, power &amp; updates</CardTitle>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {rows.map((row) => {
          const disabledReason = !row.disabled ? undefined
            : !data ? "Loading settings…"
              : row.id === "keep-device-awake" ? "Sleep protection is unavailable on this host."
                : !data.supported ? "Requires an installed Switchy package."
                  : row.id === "start-at-login" && !data.startupSupported ? "Start at sign-in is unavailable on this host."
                    : row.id === "open-at-login" && !preferences?.startAtLogin
                      ? "Enable Start Switchy at sign-in first." : undefined;
          return (
            <div key={row.id} className="flex items-center justify-between gap-6">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Label htmlFor={row.id} className="text-sm leading-5">{row.label}</Label>
                </div>
                <p id={`${row.id}-description`} className="text-xs text-muted-foreground">
                  {disabledReason ?? row.description}
                </p>
              </div>
              <Switch
                id={row.id}
                checked={row.checked}
                disabled={row.disabled}
                onCheckedChange={row.onChange}
                aria-describedby={`${row.id}-description`}
              />
            </div>
          );
        })}
        {data?.supported && data.managerRunning === false && (
          <p className="text-xs text-muted-foreground">
            The background manager is not running. Start Switchy normally to enable automatic updates.
          </p>
        )}
      </CardContent>
    </Card>
  );
};
