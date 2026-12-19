import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { withMatchFallback } from "@/lib/ai/matcher/fallback";
import { AISDKGenerationBackend } from "@/lib/ai/runtime/ai-sdk-backend";
import type { BackendResult } from "@/lib/ai/runtime/backend";
import { adaptiveProviderLimiter, resetAdaptiveProviderLimiter } from "@/lib/ai/runtime/adaptive-provider-limiter";
import { createAICapabilityRuntime } from "@/lib/ai/runtime/capability-runtime";
import { acquireMatchingProviderPermit } from "@/lib/ai/runtime/matching-provider-permit";
import { providerModelScope, providerQuotaScope } from "@/lib/ai/runtime/provider-scope";
import { createAIRunRepository } from "@/lib/ai/runtime/run-repository";
import type { ResolvedModelSnapshot } from "@/lib/ai/runtime/types";
import { AIRateLimitError } from "@/lib/ai/shared/errors";
import { AIWorkDispatcher } from "@/lib/ai/work-items/dispatcher";
import { enqueueMatchWork } from "@/lib/ai/work-items/repository";
import { aiRunAttempts, aiRuns, aiWorkItems, settings } from "@/lib/db/schema";
import { createSqliteTestHarness } from "@test/helpers/sqlite-test-database";

const state = vi.hoisted(() => ({
  repository: undefined as unknown as ReturnType<typeof createAIRunRepository>,
  resolve: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/ai/runtime/default-run-repository", () => ({
  get aiRunRepository() { return state.repository; },
}));
vi.mock("@/lib/ai/runtime-context", () => ({ resolveAIContextForCapability: state.resolve }));

const harness = createSqliteTestHarness("switchy-model-cooldowns-");
const primary: ResolvedModelSnapshot = {
  providerRecordId: "builtin:opencode-cli", provider: "opencode_cli",
  backendKind: "opencode_cli", upstreamProvider: "opencode", modelId: "opencode/primary-free",
};
const fallback = { ...primary, modelId: "opencode/fallback-free" };
const account = providerQuotaScope(primary);
const acquire = (snapshot = primary, signal = new AbortController().signal) =>
  acquireMatchingProviderPermit(snapshot, 5, state.repository, signal);

describe("matching model cooldown routing", () => {
  let testDatabase: ReturnType<typeof harness.createDatabase>["database"];

  beforeEach(() => {
    resetAdaptiveProviderLimiter();
    state.resolve.mockReset();
    testDatabase = harness.createDatabase().database;
    state.repository = createAIRunRepository(testDatabase);
  });
  afterEach(() => { resetAdaptiveProviderLimiter(); vi.useRealTimers(); });

  it("routes concurrent matches to the fallback and records only actual provider attempts", async () => {
    const primaryCall = vi.fn().mockRejectedValue(new AIRateLimitError("limited", undefined, 120_000));
    const response = { output: '{"ok":true}', usage: {}, warningCodes: [] };
    let completeFallback: ((value: BackendResult<string>) => void) | undefined;
    const fallbackCall = vi.fn().mockImplementationOnce(() => new Promise((resolve) => {
      completeFallback = resolve;
    })).mockResolvedValue(response);
    const context = (snapshot: ResolvedModelSnapshot, generateText: typeof primaryCall) => ({
      ...snapshot, providerId: snapshot.providerRecordId,
      backend: { generateText, validateConfiguration: vi.fn() },
    });
    state.resolve.mockImplementation((_capability, model) => context(
      model?.modelId === fallback.modelId ? fallback : primary,
      model?.modelId === fallback.modelId ? fallbackCall : primaryCall,
    ));
    const runtime = withMatchFallback(await createAICapabilityRuntime({
      capability: "job_analysis", providerConcurrencyLimit: 5,
    }), { providerId: fallback.providerRecordId, modelId: fallback.modelId });
    const input = {
      instructions: "Analyze", prompt: "Job", schema: z.object({ ok: z.boolean() }),
      policy: { maxAttempts: 2, timeoutMs: 5_000 },
      versions: { prompt: "p1", schema: "s1", policy: "e1" }, inputFingerprint: "a".repeat(64),
    };
    const executions = [runtime.executeStructured(input), runtime.executeStructured(input), runtime.executeStructured(input)];
    await vi.waitFor(() => expect(fallbackCall).toHaveBeenCalledTimes(1));
    expect(primaryCall).toHaveBeenCalledTimes(1);
    expect(adaptiveProviderLimiter.getSnapshot(account)?.active).toBe(1);
    completeFallback!(response);
    const results = await Promise.all(executions);
    expect(results.every((result) => result.output.ok && result.resolvedModel?.modelId === fallback.modelId)).toBe(true);
    expect(fallbackCall).toHaveBeenCalledTimes(3);
    expect(await testDatabase.select().from(aiRunAttempts)).toHaveLength(4);
    const runs = await testDatabase.select().from(aiRuns);
    expect(runs.filter((run) => run.modelId === primary.modelId).map((run) => run.attemptCount).sort()).toEqual([0, 0, 1]);
    expect(runs.filter((run) => run.modelId === fallback.modelId).every((run) => run.status === "succeeded")).toBe(true);
    await expect(acquire()).rejects.toMatchObject({ type: "rate_limit" });
  });

  it("escalates two actual model limits to an account cooldown and restores it after restart", async () => {
    const first = await acquire();
    await first.failure(new AIRateLimitError("limited", undefined, 120_000));
    const second = await acquire(fallback);
    const waiting = acquire(fallback);
    const rejected = expect(waiting).rejects.toMatchObject({ type: "rate_limit" });
    await second.failure(new AIRateLimitError("also limited", undefined, 180_000));
    await rejected;
    const until = await state.repository.getProviderCooldown(`${account}:account`);
    expect(until).toBeGreaterThanOrEqual(Date.now() + 179_000);
    resetAdaptiveProviderLimiter();
    await expect(acquire({ ...fallback, modelId: "opencode/third-free" })).rejects.toMatchObject({ type: "rate_limit" });
    expect(await state.repository.getProviderCooldown(`${account}:account`)).toBe(until);
    (await acquire({ ...fallback, upstreamProvider: "other", modelId: "other/free" })).success();
  });

  it("preserves a model cooldown across restart without blocking a healthy fallback", async () => {
    await state.repository.setProviderCooldown(account, Date.now() + 3_600_000);
    await (await acquire()).failure(new AIRateLimitError("limited", undefined, 120_000));
    resetAdaptiveProviderLimiter();
    await expect(acquire()).rejects.toMatchObject({ type: "rate_limit" });
    (await acquire(fallback)).success();
  });

  it("blocks every model immediately for an explicit account limit", async () => {
    await (await acquire()).failure(new AIRateLimitError("account quota exhausted", undefined, 240_000, "account"));
    await expect(acquire(fallback)).rejects.toMatchObject({ type: "rate_limit" });
  });

  it("does not extend cooldowns for locally blocked requests and admits one recovery probe", async () => {
    vi.useFakeTimers();
    await (await acquire()).failure(new AIRateLimitError("limited", undefined, 120_000));
    await (await acquire(fallback)).failure(new AIRateLimitError("limited", undefined, 180_000));
    const until = await state.repository.getProviderCooldown(`${account}:account`);
    for (let index = 0; index < 5; index++) {
      await expect(acquire(fallback)).rejects.toMatchObject({ type: "rate_limit" });
    }
    expect(await state.repository.getProviderCooldown(`${account}:account`)).toBe(until);
    await vi.advanceTimersByTimeAsync(Math.ceil(until - Date.now()));
    const probe = await acquire(fallback);
    const waiting = acquire(fallback);
    await Promise.resolve();
    expect(adaptiveProviderLimiter.getSnapshot(account)?.active).toBe(1);
    probe.success();
    (await waiting).success();
  });

  it("does not penalize a model when its queued account permit is cancelled", async () => {
    const active = await acquireMatchingProviderPermit(primary, 1, state.repository, new AbortController().signal);
    const controller = new AbortController();
    const waiting = acquireMatchingProviderPermit(fallback, 1, state.repository, controller.signal);
    const rejected = expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(adaptiveProviderLimiter.getSnapshot(account)?.waiting).toBe(1));
    controller.abort();
    await rejected;
    expect(adaptiveProviderLimiter.getSnapshot(providerModelScope(account, fallback.modelId))).toMatchObject({ active: 0, cooldownUntil: 0 });
    active.success();
    (await acquireMatchingProviderPermit(fallback, 1, state.repository, new AbortController().signal)).success();
  });

  it("isolates free-model concurrency ceiling from shared paid account permits while preserving account limits", async () => {
    const paid: ResolvedModelSnapshot = { ...primary, modelId: "opencode/paid-pro" };
    const freePermit = await acquire(primary);
    expect(adaptiveProviderLimiter.getSnapshot(providerModelScope(account, primary.modelId))).toMatchObject({
      ceiling: 1,
      active: 1,
    });
    expect(adaptiveProviderLimiter.getSnapshot(account)).toMatchObject({
      ceiling: 5,
      currentLimit: 5,
      active: 1,
    });

    const paidPermits = await Promise.all([
      acquire(paid),
      acquire(paid),
      acquire(paid),
      acquire(paid),
    ]);
    expect(adaptiveProviderLimiter.getSnapshot(account)).toMatchObject({
      ceiling: 5,
      currentLimit: 5,
      active: 5,
    });

    const overAccountLimit = new AbortController();
    const waitingPaid = acquire(paid, overAccountLimit.signal);
    await vi.waitFor(() => expect(adaptiveProviderLimiter.getSnapshot(account)?.waiting).toBe(1));
    overAccountLimit.abort();
    await expect(waitingPaid).rejects.toMatchObject({ name: "AbortError" });

    freePermit.success();
    paidPermits.forEach((permit) => permit.success());
    expect(adaptiveProviderLimiter.getSnapshot(account)?.active).toBe(0);
  });

  it("releases the free-model permit and persists an account cooldown on non-OpenCode ai_sdk 429", async () => {
    const sdkFree: ResolvedModelSnapshot = {
      providerRecordId: "custom:openrouter",
      provider: "openrouter",
      backendKind: "ai_sdk",
      modelId: "openrouter/model-free",
    };
    const sdkPaid: ResolvedModelSnapshot = { ...sdkFree, modelId: "openrouter/model-pro" };
    const sdkAccount = providerQuotaScope(sdkFree);
    const sdkModelScope = providerModelScope(sdkAccount, sdkFree.modelId);

    const permit = await acquire(sdkFree);
    expect(adaptiveProviderLimiter.getSnapshot(sdkModelScope)).toMatchObject({ ceiling: 1, active: 1 });
    expect(adaptiveProviderLimiter.getSnapshot(sdkAccount)).toMatchObject({ ceiling: 5, active: 1 });

    await permit.failure(new AIRateLimitError("limited", undefined, 120_000));

    expect(adaptiveProviderLimiter.getSnapshot(sdkModelScope)).toMatchObject({ active: 0, cooldownUntil: 0 });
    expect(adaptiveProviderLimiter.getSnapshot(sdkAccount)?.active).toBe(0);
    expect(adaptiveProviderLimiter.getSnapshot(sdkAccount)?.cooldownUntil).toBeGreaterThan(Date.now());
    expect(await state.repository.getProviderCooldown(sdkAccount)).toBeGreaterThan(Date.now());
    await expect(acquire(sdkFree)).rejects.toMatchObject({ type: "rate_limit" });
    await expect(acquire(sdkPaid)).rejects.toMatchObject({ type: "rate_limit" });
  });

  it("shares adaptive provider limiting across concurrent durable sessions", async () => {
    testDatabase.insert(settings).values({ key: "matcher_concurrency_limit", value: "2" }).run();
    const settingsBefore = testDatabase.select().from(settings).all();
    const initialStarted = Promise.withResolvers<void>();
    const releaseInitial = Promise.withResolvers<void>();
    let mode: "initial" | "rate_limit" | "success" = "initial";
    let initialActive = 0;
    let maxInitialActive = 0;
    let rateLimited = false;
    let rateFailureAt = 0;
    let rateRetryAt = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        if (mode === "initial") {
          initialActive += 1;
          maxInitialActive = Math.max(maxInitialActive, initialActive);
          if (initialActive === 2) initialStarted.resolve();
          await releaseInitial.promise;
          initialActive -= 1;
          return {
            content: [{ type: "text", text: "Synthetic analysis" }],
            finishReason: { unified: "stop", raw: "stop" },
            usage: {
              inputTokens: { total: 4, noCache: 4, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 2, text: 2, reasoning: 0 },
            },
            warnings: [],
          };
        }
        if (mode === "rate_limit" && !rateLimited) {
          rateLimited = true;
          rateFailureAt = Date.now();
          throw new APICallError({
            message: "Synthetic provider rate limit",
            url: "https://provider.invalid/generate",
            requestBodyValues: {},
            statusCode: 429,
            responseHeaders: { "retry-after-ms": "20" },
            responseBody: "rate limited",
            isRetryable: true,
          });
        }
        if (mode === "rate_limit") rateRetryAt = Date.now();
        return {
          content: [{ type: "text", text: "Synthetic analysis" }],
          finishReason: { unified: "stop", raw: "stop" },
          usage: {
            inputTokens: { total: 4, noCache: 4, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 2, text: 2, reasoning: 0 },
          },
          warnings: [],
        };
      },
    });
    const sharedProviderId = "11111111-1111-4111-8111-111111111111";
    const executeMatch = vi.fn(async (jobIds: number[]) => {
      const runtime = await createAICapabilityRuntime({
        capability: "job_analysis",
        resolved: {
          snapshot: {
            providerRecordId: sharedProviderId,
            provider: "openai",
            modelId: "synthetic-model",
            backendKind: "ai_sdk",
          },
          backend: new AISDKGenerationBackend(model),
          reasoningEffort: "medium",
        },
        providerConcurrencyLimit: 2,
      });
      await runtime.executeText({
        instructions: "Extract synthetic evidence",
        prompt: "Untrusted synthetic job text",
        policy: { maxAttempts: 2, timeoutMs: 1_000, reasoningEffort: "medium" },
        versions: { prompt: "p1", schema: "s1", policy: "e1" },
        inputFingerprint: String(jobIds[0]).padStart(64, "0"),
        retry: { baseDelayMs: 0, maxDelayMs: 0 },
      });
      return new Map(jobIds.map((jobId) => [jobId, {
        score: 90,
        reasons: [],
        matchedSkills: [],
      }]));
    });
    const dispatcher = new AIWorkDispatcher(testDatabase, executeMatch);
    for (const id of [1, 2]) {
      enqueueMatchWork(testDatabase, {
        id: `adaptive-initial-${id}`,
        jobIds: [id],
        triggerSource: "manual",
        now: new Date(id),
      });
    }

    const initialDispatch = dispatcher.runAvailable();
    await initialStarted.promise;
    expect(maxInitialActive).toBe(2);
    releaseInitial.resolve();
    await initialDispatch;

    mode = "rate_limit";
    enqueueMatchWork(testDatabase, {
      id: "adaptive-rate-limit",
      jobIds: [3],
      triggerSource: "manual",
      now: new Date(3),
    });
    await dispatcher.runAvailable();
    expect(rateRetryAt).toBe(0);
    expect(testDatabase.select().from(aiWorkItems).where(eq(aiWorkItems.id, "adaptive-rate-limit")).get())
      .toMatchObject({ status: "queued", attemptCount: 0 });
    expect(adaptiveProviderLimiter.getSnapshot(sharedProviderId)).toMatchObject({
      ceiling: 2,
      currentLimit: 1,
      consecutiveSuccesses: 0,
    });

    mode = "success";
    const clock = vi.spyOn(Date, "now").mockReturnValue(rateFailureAt + 40_000);
    try {
      for (let id = 4; id < 24; id += 1) {
        enqueueMatchWork(testDatabase, {
          id: `adaptive-recovery-${id}`,
          jobIds: [id],
          triggerSource: "manual",
          now: new Date(id),
        });
      }
      await dispatcher.runAvailable();
      expect(adaptiveProviderLimiter.getSnapshot(sharedProviderId)).toMatchObject({
        ceiling: 2,
        currentLimit: 2,
        consecutiveSuccesses: 0,
      });
      expect(testDatabase.select().from(settings).all().filter((row) => !row.key.startsWith("ai_cooldown:")))
        .toEqual(settingsBefore);
    } finally {
      clock.mockRestore();
    }
  });
});
