import { apiRoute } from "@/lib/api";
import { getSchedulerStatus } from "@/lib/jobs/scheduler";
import { NO_STORE_HEADERS } from "@/lib/utils/api-headers";

export const GET = apiRoute<[], Request>(async () => {
  const status = await getSchedulerStatus();
  return {
    isActive: status.isActive,
    isRunning: status.isRunning,
    isEnabled: status.isEnabled,
    lastRun: status.lastRun?.toISOString() || null,
    nextRun: status.nextRun?.toISOString() || null,
    cronExpression: status.cronExpression,
    pendingMissedCount: status.pendingMissedCount,
    oldestMissedRun: status.oldestMissedRun?.toISOString() || null,
    latestMissedRun: status.latestMissedRun?.toISOString() || null,
    backendOwned: status.backendOwned ?? true,
    watchdogActive: status.watchdogActive ?? false,
  };
}, {
  fallbackMessage: "Failed to get scheduler status",
  fallbackCode: "scheduler_status_failed",
  headers: NO_STORE_HEADERS,
});
