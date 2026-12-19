import { eq, inArray } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import cron from "node-cron";

import { isReasoningEffort } from "@/lib/ai/providers/types";
import { db } from "@/lib/db";
import type * as databaseSchema from "@/lib/db/schema";
import { settings } from "@/lib/db/schema";
import { ValidationError } from "@/lib/errors";
import { SCRAPER_SETTINGS } from "@/lib/scraper/settings/definitions";
import { safeJsonParse } from "@/lib/utils/safe-json";

export const DEFAULT_SETTINGS = {
  job_analysis_fallback_enabled: "false",
  job_analysis_fallback_provider_id: "",
  job_analysis_fallback_model: "",
  job_analysis_fallback_reasoning_effort: "",
  matcher_fallback_enabled: "false",
  matcher_fallback_provider_id: "",
  matcher_fallback_model: "",
  matcher_fallback_reasoning_effort: "",

  job_analysis_model: "",
  job_analysis_provider_id: "",
  job_analysis_reasoning_effort: "",
  matcher_model: "",
  matcher_provider_id: "",
  matcher_reasoning_effort: "",
  resume_parser_model: "",
  resume_parser_provider_id: "",
  resume_parser_reasoning_effort: "",
  matcher_batch_size: "2",
  matcher_max_retries: "3",
  matcher_concurrency_limit: "3",
  matcher_timeout_ms: "120000",
  matcher_backoff_base_delay: "2000",
  matcher_backoff_max_delay: "32000",
  matcher_auto_match_after_scrape: "true",
  scheduler_enabled: "true",
  scheduler_cron: "0 */6 * * *",
  notifications_enabled: "false",
  notifications_enabled_at: "",
  notifications_match_score_threshold: "75",
  scraper_max_parallel_scrapes: String(
    SCRAPER_SETTINGS.maxParallelScrapes.defaultValue
  ),
  scraper_keep_device_awake: String(
    SCRAPER_SETTINGS.keepDeviceAwake.defaultValue
  ),
  scraper_history_retention_days: String(
    SCRAPER_SETTINGS.historyRetentionDays.defaultValue
  ),
  scraper_stale_job_archive_days: String(
    SCRAPER_SETTINGS.staleJobArchiveDays.defaultValue
  ),
  scraper_filter_country: "India",
  scraper_filter_city: "",
  scraper_filter_title_keywords: "[]",
  referral_tone: "professional",
  referral_length: "medium",
  follow_up_tone: "professional",
  follow_up_length: "medium",
  cover_letter_tone: "professional",
  cover_letter_length: "medium",
  cover_letter_focus: "[\"skills\",\"experience\",\"cultural_fit\"]",
  ai_writing_model: "",
  ai_writing_provider_id: "",
  ai_writing_reasoning_effort: "",
  codex_cli_executable: "",
  opencode_cli_executable: "",
} as const;

export type SettingKey = keyof typeof DEFAULT_SETTINGS;

export interface ParsedSettingUpdate {
  key: SettingKey;
  value: string;
}

export interface ParsedSettingsUpdateResult {
  updates: ParsedSettingUpdate[];
  cronUpdated: boolean;
  enabledChanged: boolean;
  newEnabledValue: boolean | null;
  keepAwakeChanged: boolean;
}

function isSettingKey(value: string): value is SettingKey {
  return value in DEFAULT_SETTINGS;
}

/** Written by the server on state transitions; never accepted from a request. */
const SERVER_MANAGED_SETTING_KEYS = new Set<SettingKey>(["notifications_enabled_at"]);

function parseBooleanValue(value: unknown): string {
  return value === true || value === "true" ? "true" : "false";
}

function parseNumberInRange(
  key: SettingKey,
  value: unknown,
  min: number,
  max: number
): string {
  const parsed = parseInt(String(value), 10);
  if (Number.isNaN(parsed) || parsed < min || parsed > max) {
    throw new ValidationError(
      `${key} must be a number between ${min} and ${max}`,
      "invalid_request"
    );
  }
  return String(parsed);
}

function ensureNonEmptyString(key: SettingKey, value: unknown): string {
  const parsed = String(value ?? "").trim();
  if (parsed.length === 0) {
    throw new ValidationError(`${key} must be a non-empty string`, "invalid_request");
  }
  return parsed;
}

function normalizeReasoningSetting(key: SettingKey, value: unknown): string {
  const parsed = String(value ?? "");
  if (parsed === "" || isReasoningEffort(parsed)) return parsed;
  throw new ValidationError(
    `${key} must be an effort advertised by the selected provider model`,
    "invalid_request"
  );
}

function ensureEnum<T extends readonly string[]>(
  key: SettingKey,
  value: unknown,
  allowed: T
): T[number] {
  const parsed = String(value);
  if (!allowed.includes(parsed)) {
    throw new ValidationError(
      `${key} must be one of: ${allowed.join(", ")}`,
      "invalid_request"
    );
  }
  return parsed as T[number];
}

const NUMBER_SETTING_RANGES: Partial<Record<SettingKey, readonly [number, number]>> = {
  matcher_batch_size: [1, 10],
  matcher_max_retries: [1, 10],
  matcher_concurrency_limit: [1, 10],
  matcher_timeout_ms: [5_000, 120_000],
  matcher_backoff_base_delay: [500, 10_000],
  matcher_backoff_max_delay: [5_000, 120_000],
  notifications_match_score_threshold: [0, 100],
  scraper_max_parallel_scrapes: [
    SCRAPER_SETTINGS.maxParallelScrapes.minimum,
    SCRAPER_SETTINGS.maxParallelScrapes.maximum,
  ],
  scraper_history_retention_days: [
    SCRAPER_SETTINGS.historyRetentionDays.minimum,
    SCRAPER_SETTINGS.historyRetentionDays.maximum,
  ],
  scraper_stale_job_archive_days: [
    SCRAPER_SETTINGS.staleJobArchiveDays.minimum,
    SCRAPER_SETTINGS.staleJobArchiveDays.maximum,
  ],
};

const BOOLEAN_SETTING_KEYS = new Set<SettingKey>([
  "job_analysis_fallback_enabled",
  "matcher_fallback_enabled",
  "matcher_auto_match_after_scrape",
  "notifications_enabled",
  "scraper_keep_device_awake",
  "scheduler_enabled",
]);

const NON_EMPTY_SETTING_KEYS = new Set<SettingKey>([
  "matcher_model",
  "job_analysis_model",
  "resume_parser_model",
  "ai_writing_model",
]);

const REASONING_SETTING_KEYS = new Set<SettingKey>([
  "job_analysis_fallback_reasoning_effort",
  "matcher_fallback_reasoning_effort",
  "matcher_reasoning_effort",
  "job_analysis_reasoning_effort",
  "resume_parser_reasoning_effort",
  "ai_writing_reasoning_effort",
]);

const TRIMMED_SETTING_KEYS = new Set<SettingKey>([
  "matcher_provider_id",
  "job_analysis_provider_id",
  "resume_parser_provider_id",
  "ai_writing_provider_id",
  "codex_cli_executable",
  "opencode_cli_executable",
]);

const ENUM_SETTING_VALUES: Partial<Record<SettingKey, readonly string[]>> = {
  referral_tone: ["professional", "casual", "friendly", "flexible"],
  follow_up_tone: ["professional", "casual", "friendly", "flexible"],
  referral_length: ["short", "medium", "long"],
  follow_up_length: ["short", "medium", "long"],
  cover_letter_length: ["short", "medium", "long"],
  cover_letter_tone: ["professional", "formal", "casual", "flexible"],
};

function normalizeTitleKeywords(value: unknown): string {
  const items = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? safeJsonParse<unknown>(value, null)
      : undefined;

  if (!Array.isArray(items)) {
    throw new ValidationError(
      typeof value === "string"
        ? "scraper_filter_title_keywords must be a JSON array of strings"
        : "scraper_filter_title_keywords must be an array or JSON array string",
      "invalid_request"
    );
  }

  return JSON.stringify(
    items
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean)
  );
}

function normalizeCoverLetterFocus(value: unknown): string {
  const allowed = ["skills", "experience", "cultural_fit", "all"] as const;
  const filterFocus = (items: unknown[]) =>
    JSON.stringify(
      items.filter(
        (item): item is "skills" | "experience" | "cultural_fit" =>
          typeof item === "string" && item !== "all" && allowed.includes(item as (typeof allowed)[number])
      )
    );

  if (Array.isArray(value)) return filterFocus(value);
  if (typeof value !== "string") {
    throw new ValidationError(
      "cover_letter_focus must be a string or JSON array string",
      "invalid_request"
    );
  }

  const trimmed = value.trim();
  const parsed = safeJsonParse<unknown>(trimmed, null);
  if (Array.isArray(parsed)) return filterFocus(parsed);
  if (allowed.includes(trimmed as (typeof allowed)[number])) return trimmed;

  throw new ValidationError(
    "cover_letter_focus must be one of: skills, experience, cultural_fit, all",
    "invalid_request"
  );
}

function parseSettingValue(key: SettingKey, value: unknown): string {
  const range = NUMBER_SETTING_RANGES[key];
  if (range) return parseNumberInRange(key, value, range[0], range[1]);
  if (BOOLEAN_SETTING_KEYS.has(key)) return parseBooleanValue(value);
  if (NON_EMPTY_SETTING_KEYS.has(key)) return ensureNonEmptyString(key, value);
  if (REASONING_SETTING_KEYS.has(key)) return normalizeReasoningSetting(key, value);
  if (TRIMMED_SETTING_KEYS.has(key)) return String(value ?? "").trim();
  const allowedEnum = ENUM_SETTING_VALUES[key];
  if (allowedEnum) return ensureEnum(key, value, allowedEnum);
  if (key === "scheduler_cron") {
    const cronExpr = String(value ?? "").trim();
    if (!cron.validate(cronExpr)) {
      throw new ValidationError("Invalid cron expression", "invalid_request");
    }
    return cronExpr;
  }
  if (key === "scraper_filter_title_keywords") return normalizeTitleKeywords(value);
  if (key === "cover_letter_focus") return normalizeCoverLetterFocus(value);
  return String(value ?? "");
}

export function parseSettingsUpdateBody(body: unknown): ParsedSettingsUpdateResult {
  if (typeof body !== "object" || body === null) {
    throw new ValidationError("Request body must be an object", "invalid_request");
  }

  const updates: ParsedSettingUpdate[] = [];

  for (const [rawKey, rawValue] of Object.entries(body)) {
    if (!isSettingKey(rawKey) || SERVER_MANAGED_SETTING_KEYS.has(rawKey)) {
      continue;
    }

    updates.push({ key: rawKey, value: parseSettingValue(rawKey, rawValue) });
  }

  const touched = new Set(updates.map(({ key }) => key));
  const enabled = updates.find(({ key }) => key === "scheduler_enabled");
  return {
    updates,
    cronUpdated: touched.has("scheduler_cron"),
    enabledChanged: Boolean(enabled),
    newEnabledValue: enabled ? enabled.value === "true" : null,
    keepAwakeChanged: touched.has("scraper_keep_device_awake"),
  };
}

export async function upsertSettings(updates: ParsedSettingUpdate[]): Promise<void> {
  if (updates.length === 0) return;
  const updatedAt = new Date();
  db.transaction((tx) => {
    const applied = [...updates];
    if (updates.some((update) =>
      update.key === "notifications_enabled" && update.value === "true"
    )) {
      const current = tx.select({ value: settings.value })
        .from(settings)
        .where(eq(settings.key, "notifications_enabled"))
        .get();
      // Stamp the activation time only on a real off -> on transition. Deriving
      // it from settings.updatedAt would let any repeated save silently drop
      // scrapes that completed while notifications were already enabled.
      if (current?.value !== "true") {
        applied.push({ key: "notifications_enabled_at", value: updatedAt.toISOString() });
      }
    }
    for (const { key, value } of applied) {
      tx.insert(settings).values({ key, value, updatedAt }).onConflictDoUpdate({
        target: settings.key,
        set: { value, updatedAt },
      }).run();
    }
  }, { behavior: "immediate" });
}

const DEPRECATED_MATCHING_PREFERENCE_KEYS = [
  "matcher_accepted_location_types",
  "matcher_accepted_employment_types",
] as const;

export async function removeDeprecatedMatchingPreferenceSettings(
  database: BetterSQLite3Database<typeof databaseSchema> = db
): Promise<void> {
  await database.delete(settings).where(inArray(
    settings.key,
    [...DEPRECATED_MATCHING_PREFERENCE_KEYS]
  ));
}

export async function getSettingsWithDefaults(): Promise<Record<SettingKey, string>> {
  const allSettings = await db.select().from(settings);
  const result: Record<SettingKey, string> = { ...DEFAULT_SETTINGS };

  for (const setting of allSettings) {
    if (setting.value !== null && isSettingKey(setting.key)) {
      result[setting.key] = setting.value;
    }
  }

  return result;
}
