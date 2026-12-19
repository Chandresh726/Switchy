interface InstrumentationState {
  startupPromise: Promise<void> | null;
  maintenancePoller: ReturnType<typeof setInterval> | null;
  activationAborted: boolean;
}

const globalInstrumentation = globalThis as typeof globalThis & {
  __switchyInstrumentationState?: InstrumentationState;
};

function getInstrumentationState(): InstrumentationState {
  return globalInstrumentation.__switchyInstrumentationState ??= {
    startupPromise: null,
    maintenancePoller: null,
    activationAborted: false,
  };
}

function runRuntimeInitializationOnce(): Promise<void> {
  const state = getInstrumentationState();
  if (state.activationAborted) return Promise.resolve();
  if (state.startupPromise) return state.startupPromise;

  state.startupPromise = (async () => {
    const {
      logRuntimeEvent,
      recordRuntimeError,
      setLegacyMatchImportRecovery,
      setMatcherDispatchRecovery,
      setScrapeQueueRecovery,
      setSchedulerInitialization,
    } = await import("@/lib/runtime/health");

    try {
      const { aiRunRepository } = await import("@/lib/ai/runtime");
      const abandoned = await aiRunRepository.reconcileAbandonedRuns();
      if (abandoned > 0) {
        console.log(`[Instrumentation] Reconciled ${abandoned} interrupted AI run(s)`);
      }
    } catch (error) {
      console.error("[Instrumentation] Failed to reconcile interrupted AI runs:", error);
    }

    try {
      const { reconcileResumeStorage } = await import(
        "@/lib/application/profile-resume-service"
      );
      const result = await reconcileResumeStorage();
      if (result.ready + result.deleted + result.missing + result.orphanedDeleted > 0) {
        console.log("[Instrumentation] Reconciled interrupted resume storage operations");
      }
    } catch (error) {
      console.error("[Instrumentation] Failed to reconcile resume storage:", error);
    }

    try {
      const { reconcileConfiguredLocalCLIProviders } = await import(
        "@/lib/ai/providers/provider-service"
      );
      const configuredLocalCLIProviders = await reconcileConfiguredLocalCLIProviders();
      const { removeDeprecatedMatchingPreferenceSettings } = await import(
        "@/lib/settings/settings-service"
      );
      await removeDeprecatedMatchingPreferenceSettings();
      const { warmLocalCLIStatuses } = await import("@/lib/ai/local-cli/service");
      void warmLocalCLIStatuses(configuredLocalCLIProviders).catch((error) => {
        console.error("[Instrumentation] Failed to check local CLI providers:", error);
      });
    } catch (error) {
      console.error("[Instrumentation] Failed to initialize local CLI providers:", error);
    }

    const {
      migrateSchedulerRecoveryState,
      startScheduler,
      ensureSchedulerWatchdog,
      recoverSchedulerOnBoot,
    } = await import("@/lib/jobs/scheduler");
    try {
      migrateSchedulerRecoveryState();
      await startScheduler();
      setSchedulerInitialization("ready");
      logRuntimeEvent("scheduler", "scheduler_initialized");
      // Next.js serves no requests until register() resolves, and a catch-up
      // batch scrapes every company, so neither task below may be awaited.
      // Backend-owned catch-up: reconcile ticks missed while the process was
      // down and run one coalesced batch. Never depends on an open UI.
      void (async () => {
        try {
          const bootRecovery = await recoverSchedulerOnBoot(new Date(), "boot");
          if (bootRecovery.status === "started") {
            logRuntimeEvent("scheduler", "scheduler_boot_recovery_completed");
          }
        } catch (error) {
          console.error("[Instrumentation] Scheduler boot recovery failed:", error);
        }
      })();
      // Backend-owned persistence: install/heal the macOS host agents on
      // every boot so fresh installs get them without a settings save.
      // Best-effort and never fails startup.
      void (async () => {
        try {
          const { syncSchedulerHost } = await import("@/lib/jobs/scheduler-host");
          const hostResult = await syncSchedulerHost();
          logRuntimeEvent("scheduler", "scheduler_host_synced", { code: hostResult });
        } catch (error) {
          console.error("[Instrumentation] Scheduler host sync failed:", error);
        }
      })();
    } catch (error) {
      setSchedulerInitialization("failed");
      recordRuntimeError("scheduler", "scheduler_initialization_failed");
      console.error("[Instrumentation] Failed to start scheduler:", error);
    } finally {
      ensureSchedulerWatchdog();
    }

    setScrapeQueueRecovery("pending");
    setMatcherDispatchRecovery("pending");
    setLegacyMatchImportRecovery("pending");
    const recoverySessionId = crypto.randomUUID();
    void (async () => {
      const scrapeRecovery = (async () => {
        const { getLocalScrapeQueueService } = await import("@/lib/scraper");
        try {
          await getLocalScrapeQueueService().recoverPending();
          setScrapeQueueRecovery("ready");
        } catch (error) {
          setScrapeQueueRecovery("failed");
          logRuntimeEvent("queue", "scrape_queue_recovery_failed", {
            sessionId: recoverySessionId,
            code: "scrape_queue_recovery_failed",
          });
          console.error("[Instrumentation] Failed to recover local scrape queue:", error);
          throw error;
        }
      })();
      const matcherRecovery = (async () => {
        const { dispatchPendingAIWork, importLegacyMatchWork } = await import(
          "@/lib/ai/work-items"
        );
        let legacyImportError: unknown;
        try {
          const imported = importLegacyMatchWork();
          if (imported > 0) {
            console.log(`[Instrumentation] Imported ${imported} legacy matcher work items`);
          }
          setLegacyMatchImportRecovery("ready");
        } catch (error) {
          legacyImportError = error;
          setLegacyMatchImportRecovery("failed");
          logRuntimeEvent("matcher", "legacy_match_import_failed", {
            sessionId: recoverySessionId,
            code: "legacy_match_import_failed",
          });
          console.error("[Instrumentation] Failed to import legacy matcher outbox:", error);
        }
        try {
          await dispatchPendingAIWork();
          setMatcherDispatchRecovery("ready");
        } catch (error) {
          setMatcherDispatchRecovery("failed");
          logRuntimeEvent("matcher", "matcher_recovery_failed", {
            sessionId: recoverySessionId,
            code: "matcher_recovery_failed",
          });
          console.error("[Instrumentation] Failed to recover matcher outbox:", error);
          throw error;
        }
        if (legacyImportError) throw legacyImportError;
      })();
      const results = await Promise.allSettled([scrapeRecovery, matcherRecovery]);
      if (results.every((result) => result.status === "fulfilled")) {
        logRuntimeEvent("queue", "queue_recovery_completed", { sessionId: recoverySessionId });
      } else {
        recordRuntimeError("queue", "queue_recovery_failed");
        logRuntimeEvent("queue", "queue_recovery_failed", {
          sessionId: recoverySessionId,
          code: "queue_recovery_failed",
        });
      }
      const { reconcileMatchNotifications } = await import("@/lib/notifications/service");
      try {
        await reconcileMatchNotifications();
      } catch (error) {
        recordRuntimeError("queue", "notification_recovery_failed");
        console.error("[Instrumentation] Notification reconciliation failed:", error);
      }
    })();
  })();

  return state.startupPromise;
}

function schedulePostCommitInitialization(
  isUpdateMaintenance: () => boolean,
  requireCandidateIdentity: boolean
): void {
  const state = getInstrumentationState();
  if (state.startupPromise || state.maintenancePoller || state.activationAborted) return;

  let checking = false;
  const timer = setInterval(() => {
    if (checking || isUpdateMaintenance()) return;
    checking = true;
    void (async () => {
      try {
        const [
          { hasValidLaunchRecord },
          { logRuntimeEvent, recordRuntimeError, setCandidateActivationState },
        ] = await Promise.all([
          import("@/lib/runtime/launch-record"),
          import("@/lib/runtime/health"),
        ]);
        const launchValid = await hasValidLaunchRecord({
          requireInstanceId: requireCandidateIdentity,
        });
        if (!launchValid) {
          clearInterval(timer);
          if (state.maintenancePoller === timer) {
            state.maintenancePoller = null;
          }
          state.activationAborted = true;
          setCandidateActivationState("aborted");
          recordRuntimeError("database", "candidate_launch_record_invalid");
          logRuntimeEvent("database", "candidate_activation_aborted", {
            code: "launch_record_invalid",
          });
          return;
        }
        if (isUpdateMaintenance()) return;
        clearInterval(timer);
        if (state.maintenancePoller === timer) {
          state.maintenancePoller = null;
        }
        setCandidateActivationState("active");
        await runRuntimeInitializationOnce();
      } catch (error) {
        console.error("Post-update initialization failed:", error);
      } finally {
        checking = false;
      }
    })();
  }, 500);
  timer.unref();
  state.maintenancePoller = timer;
}

export async function registerNodeInstrumentation(): Promise<void> {
  if (getInstrumentationState().activationAborted) return;

  const { registerRuntimeLock } = await import("@/lib/state/runtime-lock");
  registerRuntimeLock();
  const { verifyLaunchRecord } = await import("@/lib/runtime/launch-record");
  await verifyLaunchRecord();

  const { isUpdateInstalling, isUpdateMaintenance } = await import(
    "@/lib/runtime/update-maintenance"
  );
  if (isUpdateMaintenance()) {
    const isCandidate = process.env.SWITCHY_UPDATE_CANDIDATE === "1" && isUpdateInstalling();
    const { setCandidateActivationState } = await import("@/lib/runtime/health");
    setCandidateActivationState("deferred");
    // The updater probes the candidate build and migrated database before
    // committing. Keep all mutating DB, upload, CLI, provider, scheduler,
    // queue, and native-notification startup work behind the maintenance barrier.
    schedulePostCommitInitialization(isUpdateMaintenance, isCandidate);
    return;
  }

  const { setCandidateActivationState } = await import("@/lib/runtime/health");
  setCandidateActivationState("active");
  await runRuntimeInitializationOnce();
}
