import { getRateLimitDelayMs, sanitizeAIError } from "@/lib/ai/shared/errors";
import { db } from "@/lib/db";
import { reconcileMatchNotifications } from "@/lib/notifications/service";
import type { AIWorkItem } from "@/lib/db/schema";
import {
  LocalLeasedWorkRunner,
  type LocalLeasedWorkRunOptions,
  type LocalLeasedWorkRunSummary,
  type LocalLeasedWorkRunnerConfig,
} from "@/lib/runtime/leased-work-runner";
import { ScheduledSingleFlightDispatcher } from "@/lib/runtime/single-flight-dispatcher";
import {
  recordDispatchSuccess,
  recordRuntimeError,
  setMatcherDispatchRecovery,
} from "@/lib/runtime/health";
import { processSingleton } from "@/lib/runtime/process-singleton";
import { getActivitySleepInhibitor, withSleepProtection } from "@/lib/runtime/activity-sleep-inhibitor";
import type { DeviceSleepInhibitor } from "@/lib/runtime/device-sleep-inhibitor";

import type { MatchWorkResult } from "./contracts";
import { AIMatchWorkHandler, type MatchWorkExecutor } from "./match-handler";
import { DrizzleAIWorkStore } from "./repository";

export type AIWorkRunSummary = LocalLeasedWorkRunSummary<number>;

const MAX_DURABLE_MATCH_WORKERS = 10;

const DEFAULT_CONFIG = {
  // Durable sessions may progress concurrently. The provider limiter remains
  // the authority for the user-selected per-provider request ceiling.
  concurrency: MAX_DURABLE_MATCH_WORKERS,
  leaseDurationMs: 2 * 60 * 1000,
  heartbeatIntervalMs: 15 * 1000,
  attemptTimeoutMs: 30 * 60 * 1000,
  baseRetryDelayMs: 5 * 1000,
  maxRetryDelayMs: 5 * 60 * 1000,
  rateLimitMaxAgeMs: 15 * 60 * 1000,
  rateLimitDeadlineMessage: "The AI provider rate limit persisted past the retry window.",
};

export class AIWorkDispatcher {
  private readonly runner: LocalLeasedWorkRunner<AIWorkItem, MatchWorkResult, number>;

  constructor(
    database: typeof db = db,
    executeMatch?: MatchWorkExecutor,
    config: Partial<LocalLeasedWorkRunnerConfig> = {},
    sleepInhibitor: DeviceSleepInhibitor = getActivitySleepInhibitor()
  ) {
    const merged = { ...DEFAULT_CONFIG, ...config };
    const store = new DrizzleAIWorkStore(database);
    const handler = new AIMatchWorkHandler(store, executeMatch);
    this.runner = new LocalLeasedWorkRunner(
      store,
      (item, { signal, workerId }) => withSleepProtection(
        sleepInhibitor, () => handler.handle(item, signal, workerId)
      ),
      { ...merged, workerIdPrefix: "ai-work", getRateLimitDelayMs }
    );
  }

  runAvailable(options?: LocalLeasedWorkRunOptions): Promise<AIWorkRunSummary> {
    return this.runner.runAvailable(options);
  }

  stop(): void {
    this.runner.stop();
  }
}

function createScheduledAIWorkDispatcher() {
  const dispatcher = new AIWorkDispatcher();
  return new ScheduledSingleFlightDispatcher({
    run: async () => {
      const summary = await dispatcher.runAvailable({
        onRecovered: () => setMatcherDispatchRecovery("ready"),
      });
      await reconcileMatchNotifications();
      recordDispatchSuccess();
      setMatcherDispatchRecovery("ready");
      return summary;
    },
    getNextRunAt: (summary) => summary.nextAvailableAt,
    reconcileIntervalMs: 60_000,
    failureRetryMs: DEFAULT_CONFIG.baseRetryDelayMs,
    onError: (error) => {
      setMatcherDispatchRecovery("failed");
      recordRuntimeError("matcher", "matcher_dispatch_failed");
      const sanitized = sanitizeAIError(error);
      console.error(`[AI Work] Dispatch failed: [${sanitized.code}] ${sanitized.message}`);
    },
  });
}

export function dispatchPendingAIWork(): Promise<AIWorkRunSummary> {
  return processSingleton("aiWorkDispatcher", createScheduledAIWorkDispatcher).request();
}
