"use client";

import { useEffect, useRef } from "react";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { resolveFeatureModel } from "@/components/settings/feature-model-settings";
import { SETTINGS_SAVE_SCOPE } from "@/components/settings/use-settings-autosave";
import { patchSettings } from "@/lib/api/clients/settings";
import type { Settings } from "@/lib/api/contracts/settings";
import { getApiErrorMessage } from "@/lib/api/error-presentation";
import { cacheOwnership, queryKeys } from "@/lib/query-keys";
import { AI_MODEL_FEATURES } from "@/lib/settings/ai-features";
import type { ProviderModelsState } from "@/lib/settings/types";

interface ModelReconciliationOptions {
  settings: Settings | undefined;
  providerCount: number;
  featureModels: Record<keyof typeof AI_MODEL_FEATURES, ReturnType<typeof resolveFeatureModel>>;
  providerModelsById: Record<string, ProviderModelsState>;
}

interface ModelRepair {
  feature: keyof typeof AI_MODEL_FEATURES;
  expected: Partial<Settings>;
  updates: Record<string, string>;
}

export function useModelReconciliation({ settings, providerCount, featureModels, providerModelsById }: ModelReconciliationOptions) {
  const queryClient = useQueryClient();
  const lastModelReconciliationRef = useRef<string | null>(null);
  const failedModelReconciliationRef = useRef<string | null>(null);

  const reconcileModelsMutation = useMutation({
    scope: SETTINGS_SAVE_SCOPE,
    mutationFn: async ({ repairs }: { repairs: ModelRepair[]; signature: string }) => {
      const current = queryClient.getQueryData<Settings>(queryKeys.settings.detail());
      if (!current) return null;
      const applicable = repairs.filter(({ expected }) =>
        (Object.keys(expected) as (keyof Settings)[]).every((key) => current[key] === expected[key])
      );
      if (applicable.length === 0) return null;
      const updates = Object.assign({}, ...applicable.map((repair) => repair.updates));
      const data = await patchSettings(updates);
      return { data, features: applicable.map(({ feature }) => AI_MODEL_FEATURES[feature].label) };
    },
    onSuccess: async (result) => {
      lastModelReconciliationRef.current = null;
      failedModelReconciliationRef.current = null;
      if (!result) return;
      await queryClient.cancelQueries({ queryKey: queryKeys.settings.detail(), exact: true });
      queryClient.setQueryData(queryKeys.settings.detail(), result.data);
      toast.warning(`Updated invalid AI model settings for ${result.features.join(", ")}.`);
      void cacheOwnership.settingsMutation(queryClient);
    },
    onError: (error, variables) => {
      lastModelReconciliationRef.current = null;
      failedModelReconciliationRef.current = variables.signature;
      toast.error(getApiErrorMessage(error, "Failed to auto-fix invalid model settings"), {
        action: {
          label: "Retry",
          onClick: () => {
            if (failedModelReconciliationRef.current !== variables.signature || lastModelReconciliationRef.current) return;
            failedModelReconciliationRef.current = null;
            lastModelReconciliationRef.current = variables.signature;
            reconcileModelsMutation.mutate(variables);
          },
        },
      });
    },
  });

  useEffect(() => {
    if (!settings || providerCount === 0 || reconcileModelsMutation.isPending) {
      return;
    }

    const repairs: ModelRepair[] = [];

    for (const feature of Object.keys(AI_MODEL_FEATURES) as Array<keyof typeof AI_MODEL_FEATURES>) {
      const keys = AI_MODEL_FEATURES[feature];
      const resolved = featureModels[feature];
      const catalog = providerModelsById[resolved.providerId];
      if (!catalog || catalog.loading || catalog.models.length === 0 || resolved.localProviderEdited || resolved.localModelEdited || !resolved.providerId || !resolved.modelId) continue;
      const updates: Record<string, string> = {};
      if ((settings[keys.provider] || "") !== resolved.providerId) updates[keys.provider] = resolved.providerId;
      if ((settings[keys.model] || "") !== resolved.modelId) updates[keys.model] = resolved.modelId;
      if (Object.keys(updates).length === 0) continue;
      const expected = {
        [keys.provider]: settings[keys.provider],
        [keys.model]: settings[keys.model],
        [keys.reasoning]: settings[keys.reasoning],
        ...(feature === "job_analysis" && !settings[keys.provider] && { matcher_provider_id: settings.matcher_provider_id }),
        ...(feature === "job_analysis" && !settings[keys.model] && { matcher_model: settings.matcher_model }),
      };
      repairs.push({ feature, expected, updates });
    }

    if (repairs.length === 0) {
      lastModelReconciliationRef.current = null;
      failedModelReconciliationRef.current = null;
      return;
    }

    const signature = JSON.stringify(repairs);
    if (
      lastModelReconciliationRef.current === signature ||
      failedModelReconciliationRef.current === signature
    ) {
      return;
    }

    lastModelReconciliationRef.current = signature;
    reconcileModelsMutation.mutate({ repairs, signature });
  }, [settings, providerCount, featureModels, providerModelsById, reconcileModelsMutation]);

}
