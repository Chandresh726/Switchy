import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { APP_VERSION } from "@/lib/constants";
import { createTempDirectoryTracker } from "@test/helpers/temp-directory";

const mocks = vi.hoisted(() => ({
  registerRuntimeLock: vi.fn(),
  logRuntimeEvent: vi.fn(),
  recordRuntimeError: vi.fn(),
  setCandidateActivationState: vi.fn(),
  setSchedulerInitialization: vi.fn(),
  setScrapeQueueRecovery: vi.fn(),
  setMatcherDispatchRecovery: vi.fn(),
  setLegacyMatchImportRecovery: vi.fn(),
  reconcileAbandonedRuns: vi.fn(async () => 0),
  reconcileResumeStorage: vi.fn(async () => ({
    ready: 0,
    deleted: 0,
    missing: 0,
    orphanedDeleted: 0,
  })),
  reconcileConfiguredLocalCLIProviders: vi.fn(async () => []),
  removeDeprecatedMatchingPreferenceSettings: vi.fn(async () => undefined),
  warmLocalCLIStatuses: vi.fn(async () => undefined),
  migrateSchedulerRecoveryState: vi.fn(),
  startScheduler: vi.fn(async () => undefined),
  ensureSchedulerWatchdog: vi.fn(),
  recoverSchedulerOnBoot: vi.fn(async () => ({ status: "not_needed" as const })),
  syncSchedulerHost: vi.fn(async () => "skipped" as const),
  recoverPendingScrapeQueue: vi.fn(async () => undefined),
  importLegacyMatchWork: vi.fn(() => 0),
  dispatchPendingAIWork: vi.fn(async () => undefined),
  reconcileMatchNotifications: vi.fn(async () => undefined),
}));

vi.mock("@/lib/state/runtime-lock", () => ({
  registerRuntimeLock: mocks.registerRuntimeLock,
}));
vi.mock("@/lib/runtime/health", () => ({
  logRuntimeEvent: mocks.logRuntimeEvent,
  recordRuntimeError: mocks.recordRuntimeError,
  setCandidateActivationState: mocks.setCandidateActivationState,
  setSchedulerInitialization: mocks.setSchedulerInitialization,
  setScrapeQueueRecovery: mocks.setScrapeQueueRecovery,
  setMatcherDispatchRecovery: mocks.setMatcherDispatchRecovery,
  setLegacyMatchImportRecovery: mocks.setLegacyMatchImportRecovery,
}));
vi.mock("@/lib/ai/runtime", () => ({
  aiRunRepository: { reconcileAbandonedRuns: mocks.reconcileAbandonedRuns },
}));
vi.mock("@/lib/application/profile-resume-service", () => ({
  reconcileResumeStorage: mocks.reconcileResumeStorage,
}));
vi.mock("@/lib/ai/providers/provider-service", () => ({
  reconcileConfiguredLocalCLIProviders: mocks.reconcileConfiguredLocalCLIProviders,
}));
vi.mock("@/lib/settings/settings-service", () => ({
  removeDeprecatedMatchingPreferenceSettings: mocks.removeDeprecatedMatchingPreferenceSettings,
}));
vi.mock("@/lib/ai/local-cli/service", () => ({
  warmLocalCLIStatuses: mocks.warmLocalCLIStatuses,
}));
vi.mock("@/lib/jobs/scheduler", () => ({
  migrateSchedulerRecoveryState: mocks.migrateSchedulerRecoveryState,
  startScheduler: mocks.startScheduler,
  ensureSchedulerWatchdog: mocks.ensureSchedulerWatchdog,
  recoverSchedulerOnBoot: mocks.recoverSchedulerOnBoot,
}));
vi.mock("@/lib/jobs/scheduler-host", () => ({
  syncSchedulerHost: mocks.syncSchedulerHost,
}));
vi.mock("@/lib/scraper", () => ({
  getLocalScrapeQueueService: () => ({ recoverPending: mocks.recoverPendingScrapeQueue }),
}));
vi.mock("@/lib/ai/work-items", () => ({
  importLegacyMatchWork: mocks.importLegacyMatchWork,
  dispatchPendingAIWork: mocks.dispatchPendingAIWork,
}));
vi.mock("@/lib/notifications/service", () => ({
  reconcileMatchNotifications: mocks.reconcileMatchNotifications,
}));

const globalInstrumentation = globalThis as typeof globalThis & {
  __switchyInstrumentationState?: {
    startupPromise: Promise<void> | null;
    maintenancePoller: ReturnType<typeof setInterval> | null;
  };
};

const STARTUP_WORK_MOCKS = [
  mocks.reconcileAbandonedRuns,
  mocks.reconcileResumeStorage,
  mocks.reconcileConfiguredLocalCLIProviders,
  mocks.removeDeprecatedMatchingPreferenceSettings,
  mocks.warmLocalCLIStatuses,
  mocks.migrateSchedulerRecoveryState,
  mocks.startScheduler,
  mocks.ensureSchedulerWatchdog,
  mocks.recoverSchedulerOnBoot,
  mocks.syncSchedulerHost,
  mocks.recoverPendingScrapeQueue,
  mocks.importLegacyMatchWork,
  mocks.dispatchPendingAIWork,
  mocks.reconcileMatchNotifications,
];

const STARTUP_STATUS_MOCKS = [
  mocks.setSchedulerInitialization,
  mocks.setScrapeQueueRecovery,
  mocks.setMatcherDispatchRecovery,
  mocks.setLegacyMatchImportRecovery,
];

function clearInstrumentationState(): void {
  const timer = globalInstrumentation.__switchyInstrumentationState?.maintenancePoller;
  if (timer) clearInterval(timer);
  delete globalInstrumentation.__switchyInstrumentationState;
}

function assertNoMutatingStartupCalls(): void {
  for (const mockFn of [...STARTUP_WORK_MOCKS, ...STARTUP_STATUS_MOCKS]) {
    expect(mockFn).not.toHaveBeenCalled();
  }
}

function assertAllStartupCallsRanOnce(): void {
  for (const mockFn of STARTUP_WORK_MOCKS) {
    expect(mockFn).toHaveBeenCalledTimes(1);
  }
  for (const statusMock of STARTUP_STATUS_MOCKS) {
    expect(statusMock).toHaveBeenCalledWith("ready");
  }
}

let runtimeDir: string;
const tempDirs = createTempDirectoryTracker("switchy-candidate-isolation-");

beforeEach(async () => {
  vi.clearAllMocks();
  clearInstrumentationState();
  const root = await tempDirs.create();
  runtimeDir = path.join(root, "runtime");
  await mkdir(runtimeDir, { recursive: true });
  await writeFile(
    path.join(runtimeDir, "process.json"),
    JSON.stringify({ pid: process.pid, instanceId: "candidate-inst", version: APP_VERSION })
  );
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("SWITCHY_HOME", root);
  vi.stubEnv("SWITCHY_INSTANCE_ID", "candidate-inst");
});

afterEach(() => {
  clearInstrumentationState();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("candidate-mode startup isolation", () => {
  it("defers all mutating startup work before commit and activates once after maintenance clears", async () => {
    vi.useFakeTimers();
    vi.stubEnv("SWITCHY_UPDATE_CANDIDATE", "1");
    const maintenanceFile = path.join(runtimeDir, "update-maintenance.json");
    await writeFile(maintenanceFile, JSON.stringify({ startedAt: new Date().toISOString() }));

    const { register } = await import("@/instrumentation");
    await register();

    expect(mocks.registerRuntimeLock).toHaveBeenCalledTimes(1);
    assertNoMutatingStartupCalls();

    // Repeated register() calls and ticks while maintenance remains active (including rollback before commit) never run startup work.
    await register();
    await vi.advanceTimersByTimeAsync(3_000);
    assertNoMutatingStartupCalls();

    // Removing the maintenance marker is the commit barrier: startup recovery runs once.
    await rm(maintenanceFile);
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => {
      assertAllStartupCallsRanOnce();
    });

    // Further timer ticks or duplicate register() calls remain idempotent.
    await vi.advanceTimersByTimeAsync(2_000);
    await register();
    assertAllStartupCallsRanOnce();
  });

  it("aborts post-commit initialization if the launch record no longer matches after maintenance clears", async () => {
    vi.useFakeTimers();
    vi.stubEnv("SWITCHY_UPDATE_CANDIDATE", "1");
    const maintenanceFile = path.join(runtimeDir, "update-maintenance.json");
    const processFile = path.join(runtimeDir, "process.json");
    await writeFile(maintenanceFile, JSON.stringify({ startedAt: new Date().toISOString() }));

    const { register } = await import("@/instrumentation");
    await register();
    expect(mocks.setCandidateActivationState).toHaveBeenCalledWith("deferred");
    assertNoMutatingStartupCalls();

    // Simulate rollback replacing process.json with a restored previous instance before clearing maintenance.
    await writeFile(
      processFile,
      JSON.stringify({ pid: process.pid + 1, instanceId: "restored-prev", version: "0.0.1" })
    );
    await rm(maintenanceFile);
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => {
      expect(mocks.setCandidateActivationState).toHaveBeenCalledWith("aborted");
    });

    expect(mocks.recordRuntimeError).toHaveBeenCalledWith(
      "database",
      "candidate_launch_record_invalid"
    );
    assertNoMutatingStartupCalls();

    // Even subsequent ticks or register() calls must never initialize the surviving candidate.
    await vi.advanceTimersByTimeAsync(2_000);
    await register();
    assertNoMutatingStartupCalls();
  });

  it("starts the scheduler watchdog even when initial scheduler boot fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubEnv("SWITCHY_UPDATE_CANDIDATE", "");
    mocks.migrateSchedulerRecoveryState.mockImplementationOnce(() => {
      throw new Error("transient sqlite lock");
    });

    const { register } = await import("@/instrumentation");
    await register();

    expect(mocks.setSchedulerInitialization).toHaveBeenCalledWith("failed");
    expect(mocks.recordRuntimeError).toHaveBeenCalledWith(
      "scheduler",
      "scheduler_initialization_failed"
    );
    expect(mocks.ensureSchedulerWatchdog).toHaveBeenCalledTimes(1);
    expect(mocks.startScheduler).not.toHaveBeenCalled();
  });

  it("is a no-op outside the nodejs runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");

    const { register } = await import("@/instrumentation");
    await register();

    expect(mocks.registerRuntimeLock).not.toHaveBeenCalled();
    expect(mocks.setCandidateActivationState).not.toHaveBeenCalled();
    assertNoMutatingStartupCalls();
  });

  it("runs normal boot initialization immediately and idempotently when not in maintenance", async () => {
    vi.stubEnv("SWITCHY_UPDATE_CANDIDATE", "");

    const { register } = await import("@/instrumentation");
    await register();
    await register();

    await vi.waitFor(() => {
      assertAllStartupCallsRanOnce();
    });
  });
});
