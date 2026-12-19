import { randomUUID } from "node:crypto";

import { and, eq, gte, isNull, lt, ne, or } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { z } from "zod";

import { sanitizeAIError } from "@/lib/ai/shared/errors";
import { isReasoningEffort } from "@/lib/ai/providers/types";
import type * as databaseSchema from "@/lib/db/schema";
import { aiRunAttempts, aiRuns, settings } from "@/lib/db/schema";

import type {
  AICapability,
  AIExecutionSubject,
  AIExecutionUsage,
  AIExecutionVersions,
  AIRunCacheStatus,
  AIRunQualityResult,
  ResolvedModelSnapshot,
  SafeAIMetadata,
} from "./types";
import { providerModelScope } from "./provider-scope";

const AICapabilitySchema = z.enum([
  "job_analysis",
  "match_adjudication",
  "match_evaluation",
  "writing_cover_letter",
  "writing_referral",
  "writing_recruiter_follow_up",
  "resume_parse",
]);

const RuntimeMetadataSchema = z.object({
  backendKind: z.enum(["ai_sdk", "codex_cli", "opencode_cli"]).optional(),
  cliVersion: z.string().min(1).max(80).optional(),
  upstreamProvider: z.string().min(1).max(120).optional(),
  reasoningEffort: z.union([
    z.literal("provider_default"),
    z.string().refine(isReasoningEffort),
  ]).optional(),
  structuredGenerationStrategy: z.enum(["native", "portable_json"]).optional(),
  fallbackUsed: z.boolean().optional(),
  fallbackFromRunId: z.string().max(100).optional(),
  fallbackReason: z.string().max(80).optional(),
  timeoutMode: z.enum(["hard_deadline", "completion_wait"]).optional(),
});

const CAPABILITY_METADATA_SCHEMAS: Record<
  AICapability,
  z.ZodType<SafeAIMetadata>
> = {
  job_analysis: RuntimeMetadataSchema.extend({
    batchSize: z.number().int().min(1).max(100).optional(),
    jobCount: z.number().int().min(1).max(10_000).optional(),
    fallbackUsed: z.boolean().optional(),
  }).strict(),
  match_adjudication: RuntimeMetadataSchema.extend({
    batchSize: z.number().int().min(1).max(100).optional(),
    jobCount: z.number().int().min(1).max(10_000).optional(),
    preset: z.enum(["economy", "balanced", "quality"]).optional(),
  }).strict(),
  match_evaluation: RuntimeMetadataSchema.extend({
    batchSize: z.number().int().min(1).max(100).optional(),
    jobCount: z.number().int().min(1).max(10_000).optional(),
  }).strict(),
  writing_cover_letter: RuntimeMetadataSchema.extend({
    streamed: z.boolean().optional(),
    modification: z.boolean().optional(),
  }).strict(),
  writing_referral: RuntimeMetadataSchema.extend({
    streamed: z.boolean().optional(),
    modification: z.boolean().optional(),
  }).strict(),
  writing_recruiter_follow_up: RuntimeMetadataSchema.extend({
    streamed: z.boolean().optional(),
    modification: z.boolean().optional(),
  }).strict(),
  resume_parse: RuntimeMetadataSchema.extend({
    fileType: z.enum(["pdf", "doc", "docx", "txt", "md"]).optional(),
    pageCount: z.number().int().min(1).max(10_000).optional(),
    // Failed parses never reach the resumes table, so the run itself has to
    // carry enough file identity for history to name the upload it came from.
    fileName: z.string().min(1).max(255).optional(),
    fileSizeBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    parserVersion: z.string().min(1).max(100).regex(/^[a-zA-Z0-9._:-]+$/).optional(),
  }).strict(),
};

const InputFingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/);
const VersionIdentifierSchema = z.string().min(1).max(100).regex(/^[a-zA-Z0-9._:-]+$/);
const VersionsSchema = z.object({
  prompt: VersionIdentifierSchema,
  schema: VersionIdentifierSchema,
  policy: VersionIdentifierSchema,
}).strict();
const JOB_SUBJECT_SCHEMA = z.object({
  type: z.literal("job"),
  id: z.string().regex(/^\d+$/),
}).strict();
const JOB_BATCH_SUBJECT_SCHEMA = z.object({
  type: z.literal("job_batch"),
  id: z.string().max(2_000).regex(/^\d+(,\d+)*$/),
}).strict();
const SUBJECT_SCHEMAS: Record<AICapability, z.ZodType<AIExecutionSubject>> = {
  job_analysis: z.union([JOB_SUBJECT_SCHEMA, JOB_BATCH_SUBJECT_SCHEMA]),
  match_adjudication: z.union([JOB_SUBJECT_SCHEMA, JOB_BATCH_SUBJECT_SCHEMA]),
  match_evaluation: z.union([JOB_SUBJECT_SCHEMA, JOB_BATCH_SUBJECT_SCHEMA]),
  writing_cover_letter: JOB_SUBJECT_SCHEMA,
  writing_referral: JOB_SUBJECT_SCHEMA,
  writing_recruiter_follow_up: JOB_SUBJECT_SCHEMA,
  resume_parse: z.object({
    type: z.literal("resume"),
    id: z.string().regex(/^[a-f0-9]{24}$/),
  }).strict(),
};
const ProviderRecordIdSchema = z.union([
  z.string().uuid(),
  z.enum(["builtin:codex-cli", "builtin:opencode-cli"]),
]);
const ModelIdentifierSchema = z
  .string()
  .min(1)
  .max(240)
  .regex(/^[a-zA-Z0-9._:/@+-]+$/);

const WarningCodesSchema = z.array(z.string().min(1).max(120)).max(20);
const ProviderRequestIdSchema = z.string().min(1).max(500);
const runtimeGlobal = globalThis as typeof globalThis & {
  switchyAIRuntimeInstanceId?: string;
};
const RUNTIME_INSTANCE_ID = runtimeGlobal.switchyAIRuntimeInstanceId ?? randomUUID();
runtimeGlobal.switchyAIRuntimeInstanceId = RUNTIME_INSTANCE_ID;

type AIRunDatabase = BetterSQLite3Database<typeof databaseSchema>;

interface CreateAIRunInput {
  capability: AICapability;
  subject?: AIExecutionSubject;
  snapshot: ResolvedModelSnapshot;
  versions: AIExecutionVersions;
  inputFingerprint: string;
  cacheStatus: AIRunCacheStatus;
  metadata?: SafeAIMetadata;
}

interface CompleteAIRunSuccessInput {
  attempts: number;
  usage: AIExecutionUsage;
  durationMs: number;
  finishReason?: string;
  providerRequestId?: string;
  warningCodes: string[];
  qualityResult: AIRunQualityResult;
}

interface CompleteAIRunFailureInput {
  attempts: number;
  usage: AIExecutionUsage;
  durationMs: number;
  finishReason?: string;
  providerRequestId?: string;
  error: unknown;
  warningCodes?: string[];
  qualityResult?: AIRunQualityResult;
}

interface RecordResolutionFailureInput {
  capability: AICapability;
  inputFingerprint: string;
  error: unknown;
}

interface CompleteAIRunAttemptInput {
  status: "succeeded" | "failed" | "cancelled";
  usage: AIExecutionUsage;
  durationMs: number;
  finishReason?: string;
  providerRequestId?: string;
  warningCodes?: string[];
  error?: unknown;
  retryDelayMs?: number;
}

function serializeMetadata(
  capability: AICapability,
  metadata?: SafeAIMetadata
): string | null {
  if (!metadata) return null;
  const validated = CAPABILITY_METADATA_SCHEMAS[capability].parse(metadata);
  return JSON.stringify(validated);
}

function serializeWarningCodes(warningCodes: string[]): string | null {
  const validated = WarningCodesSchema.parse(warningCodes);
  return validated.length > 0 ? JSON.stringify(validated) : null;
}

function validatedProviderRequestId(providerRequestId?: string): string | null {
  return providerRequestId
    ? ProviderRequestIdSchema.parse(providerRequestId)
    : null;
}

function usageColumns(usage: AIExecutionUsage) {
  return {
    inputTokens: usage.inputTokens,
    inputNoCacheTokens: usage.inputNoCacheTokens,
    inputCacheReadTokens: usage.inputCacheReadTokens,
    inputCacheWriteTokens: usage.inputCacheWriteTokens,
    outputTokens: usage.outputTokens,
    outputTextTokens: usage.outputTextTokens,
    outputReasoningTokens: usage.outputReasoningTokens,
    totalTokens: usage.totalTokens,
  };
}

function attemptId(runId: string, attemptNumber: number): string {
  return `${runId}:${attemptNumber}`;
}

export function createAIRunRepository(database: AIRunDatabase) {
  return {
    async getProviderCooldown(scope: string): Promise<number> {
      const row = await database.select({ value: settings.value }).from(settings)
        .where(eq(settings.key, `ai_cooldown:${scope}`)).get();
      return Number(row?.value) || 0;
    },
    async setProviderCooldown(scope: string, until: number): Promise<void> {
      database.transaction((tx) => {
        const key = `ai_cooldown:${scope}`;
        const row = tx.select({ value: settings.value }).from(settings).where(eq(settings.key, key)).get();
        const value = String(Math.max(Number(row?.value) || 0, until));
        tx.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } }).run();
      }, { behavior: "immediate" });
    },
    async recordModelCooldown(accountScope: string, modelId: string, until: number, accountWide = false): Promise<number> {
      return database.transaction((tx) => {
        const prefix = `ai_cooldown:${accountScope}:model:`;
        const key = `ai_cooldown:${providerModelScope(accountScope, modelId)}`;
        const existing = tx.select({ value: settings.value }).from(settings).where(eq(settings.key, key)).get();
        const modelUntil = Math.max(Number(existing?.value) || 0, until);
        const value = String(modelUntil);
        tx.insert(settings).values({ key, value }).onConflictDoUpdate({
          target: settings.key, set: { value, updatedAt: new Date() },
        }).run();
        const active = tx.select({ value: settings.value }).from(settings)
          .where(and(gte(settings.key, prefix), lt(settings.key, `${prefix}\uffff`)))
          .all().map((row) => Number(row.value)).filter((deadline) => deadline > Date.now());
        const accountKey = `ai_cooldown:${accountScope}:account`;
        const account = tx.select({ value: settings.value }).from(settings).where(eq(settings.key, accountKey)).get();
        const sharedUntil = Math.max(Number(account?.value) || 0,
          accountWide || active.length >= 2 ? Math.max(modelUntil, ...active) : 0);
        if (sharedUntil > Date.now()) {
          const sharedValue = String(sharedUntil);
          tx.insert(settings).values({ key: accountKey, value: sharedValue }).onConflictDoUpdate({
            target: settings.key, set: { value: sharedValue, updatedAt: new Date() },
          }).run();
        }
        return sharedUntil;
      }, { behavior: "immediate" });
    },
    async create(input: CreateAIRunInput): Promise<string> {
      const id = randomUUID();
      const inputFingerprint = InputFingerprintSchema.parse(input.inputFingerprint);
      const versions = VersionsSchema.parse(input.versions);
      const subject = input.subject
        ? SUBJECT_SCHEMAS[input.capability].parse(input.subject)
        : undefined;
      const providerRecordId = ProviderRecordIdSchema.parse(
        input.snapshot.providerRecordId
      );
      const modelId = ModelIdentifierSchema.parse(input.snapshot.modelId);
      await database.insert(aiRuns).values({
        id,
        capability: input.capability,
        subjectType: subject?.type,
        subjectId: subject?.id,
        providerRecordId,
        provider: input.snapshot.provider,
        modelId,
        providerConfigFingerprint: input.snapshot.providerConfigFingerprint
          ? InputFingerprintSchema.parse(input.snapshot.providerConfigFingerprint)
          : undefined,
        promptVersion: versions.prompt,
        schemaVersion: versions.schema,
        policyVersion: versions.policy,
        inputFingerprint,
        cacheStatus: input.cacheStatus,
        metadataJson: serializeMetadata(input.capability, input.metadata),
        status: "running",
        runtimeInstanceId: RUNTIME_INSTANCE_ID,
        startedAt: new Date(),
        createdAt: new Date(),
      });
      return id;
    },

    async recordResolutionFailure(input: RecordResolutionFailureInput): Promise<string> {
      const id = randomUUID();
      const now = new Date();
      const sanitized = sanitizeAIError(input.error);
      await database.insert(aiRuns).values({
        id,
        capability: input.capability,
        providerRecordId: "unresolved",
        provider: "unresolved",
        modelId: "unresolved",
        promptVersion: "runtime-resolution-v1",
        schemaVersion: "runtime-resolution-v1",
        policyVersion: "runtime-resolution-v1",
        inputFingerprint: InputFingerprintSchema.parse(input.inputFingerprint),
        status: ["aborted", "system_suspended", "lease_lost", "maintenance_cancelled"].includes(sanitized.code) ? "cancelled" : "failed",
        attemptCount: 0,
        durationMs: 0,
        cacheStatus: "bypass",
        qualityResult: "not_checked",
        runtimeInstanceId: RUNTIME_INSTANCE_ID,
        errorCode: sanitized.code,
        errorMessage: sanitized.message,
        startedAt: now,
        completedAt: now,
        createdAt: now,
      });
      return id;
    },

    async startAttempt(runId: string, attemptNumber: number): Promise<void> {
      await database.insert(aiRunAttempts).values({
        id: attemptId(runId, attemptNumber),
        runId,
        attemptNumber,
        status: "running",
        startedAt: new Date(),
      });
    },

    async completeAttempt(
      runId: string,
      attemptNumber: number,
      input: CompleteAIRunAttemptInput
    ): Promise<void> {
      const sanitized = input.error === undefined
        ? null
        : sanitizeAIError(input.error);
      const result = await database.update(aiRunAttempts).set({
        status: input.status,
        ...usageColumns(input.usage),
        durationMs: input.durationMs,
        finishReason: input.finishReason,
        providerRequestId: validatedProviderRequestId(input.providerRequestId),
        warningCodesJson: serializeWarningCodes(input.warningCodes ?? []),
        errorCode: sanitized?.code ?? null,
        errorMessage: sanitized?.message ?? null,
        retryDelayMs: input.retryDelayMs,
        completedAt: new Date(),
      }).where(and(
        eq(aiRunAttempts.id, attemptId(runId, attemptNumber)),
        eq(aiRunAttempts.status, "running")
      ));
      if (result.changes === 0) {
        throw new Error("AI run attempt was not in a running state");
      }
    },

    async completeSuccess(id: string, input: CompleteAIRunSuccessInput): Promise<void> {
      const result = await database
        .update(aiRuns)
        .set({
          status: "succeeded",
          attemptCount: input.attempts,
          ...usageColumns(input.usage),
          durationMs: input.durationMs,
          finishReason: input.finishReason,
          providerRequestId: validatedProviderRequestId(input.providerRequestId),
          warningsJson: serializeWarningCodes(input.warningCodes),
          qualityResult: input.qualityResult,
          errorCode: null,
          errorMessage: null,
          completedAt: new Date(),
        })
        .where(and(eq(aiRuns.id, id), eq(aiRuns.status, "running")));
      if (result.changes === 0) {
        throw new Error("AI run was not in a running state");
      }
    },

    async completeFailure(id: string, input: CompleteAIRunFailureInput): Promise<void> {
      const sanitized = sanitizeAIError(input.error);
      const result = await database
        .update(aiRuns)
        .set({
          status: ["aborted", "system_suspended", "lease_lost", "maintenance_cancelled"].includes(sanitized.code) ? "cancelled" : "failed",
          attemptCount: input.attempts,
          ...usageColumns(input.usage),
          durationMs: input.durationMs,
          finishReason: input.finishReason,
          providerRequestId: validatedProviderRequestId(input.providerRequestId),
          warningsJson: serializeWarningCodes(input.warningCodes ?? []),
          qualityResult: input.qualityResult ?? "not_checked",
          errorCode: sanitized.code,
          errorMessage: sanitized.message,
          completedAt: new Date(),
        })
        .where(and(eq(aiRuns.id, id), eq(aiRuns.status, "running")));
      if (result.changes === 0) {
        throw new Error("AI run was not in a running state");
      }
    },

    async reconcileAbandonedRuns(
      now = new Date(),
      runtimeInstanceId = RUNTIME_INSTANCE_ID
    ): Promise<number> {
      const abandoned = await database.select({
        id: aiRuns.id,
        startedAt: aiRuns.startedAt,
      }).from(aiRuns).where(and(
        eq(aiRuns.status, "running"),
        or(
          isNull(aiRuns.runtimeInstanceId),
          ne(aiRuns.runtimeInstanceId, runtimeInstanceId)
        )
      ));
      if (abandoned.length === 0) return 0;

      database.transaction((tx) => {
        for (const run of abandoned) {
          tx.update(aiRuns).set({
            status: "abandoned",
            durationMs: Math.max(0, now.getTime() - run.startedAt.getTime()),
            errorCode: "interrupted",
            errorMessage: "The AI execution was interrupted by an application restart.",
            completedAt: now,
          }).where(and(eq(aiRuns.id, run.id), eq(aiRuns.status, "running"))).run();
          tx.update(aiRunAttempts).set({
            status: "abandoned",
            errorCode: "interrupted",
            errorMessage: "The AI attempt was interrupted by an application restart.",
            completedAt: now,
          }).where(and(
            eq(aiRunAttempts.runId, run.id),
            eq(aiRunAttempts.status, "running")
          )).run();
        }
      });
      return abandoned.length;
    },

    async findById(id: string) {
      const [rows, attempts] = await Promise.all([
        database.select().from(aiRuns).where(eq(aiRuns.id, id)).limit(1),
        database.select().from(aiRunAttempts)
          .where(eq(aiRunAttempts.runId, id))
          .orderBy(aiRunAttempts.attemptNumber),
      ]);
      const row = rows[0];
      if (!row) return null;

      return {
        ...row,
        warnings: row.warningsJson
          ? WarningCodesSchema.parse(JSON.parse(row.warningsJson))
          : [],
        metadata: row.metadataJson
          ? CAPABILITY_METADATA_SCHEMAS[
              AICapabilitySchema.parse(row.capability)
            ].parse(JSON.parse(row.metadataJson))
          : {},
        attemptHistory: attempts.map((attempt) => ({
          ...attempt,
          warningCodes: attempt.warningCodesJson
            ? WarningCodesSchema.parse(JSON.parse(attempt.warningCodesJson))
            : [],
        })),
      };
    },
  };
}
