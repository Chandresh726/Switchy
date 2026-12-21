"use client";

import { useQuery } from "@tanstack/react-query";

import { getLifecycleStatus } from "@/lib/api/clients/lifecycle";
import { queryKeys } from "@/lib/query-keys";

const ACTIVE_UPDATE_PHASES = new Set(["checking", "downloading", "installing"]);

export function useLifecycleStatus({ poll = false, enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.runtime.lifecycle(),
    queryFn: getLifecycleStatus,
    enabled,
    refetchInterval: poll
      ? ({ state }) =>
          state.data?.supported === false
            ? false
            : ACTIVE_UPDATE_PHASES.has(state.data?.update.phase ?? "")
              ? 1_000
              : 5_000
      : false,
  });
}
