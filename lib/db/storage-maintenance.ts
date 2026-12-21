import { CandidateEvidenceSchema, type CandidateEvidence } from "@/lib/ai/artifacts/schemas";
import { buildCandidateEvidence } from "@/lib/ai/artifacts/fingerprints";
import { enrichCandidateEvidence } from "@/lib/ai/matcher/evidence/candidate";
import { db } from "@/lib/db";
import type { ScrapeSettingsProvider } from "@/lib/scraper/settings/provider";

const DAY_MS = 24 * 60 * 60 * 1_000;
const MAINTENANCE_INTERVAL_MS = DAY_MS;
const DEFAULT_QUEUE_ITEM_RETENTION_DAYS = 3;
const DEFAULT_ARCHIVED_DETAIL_RETENTION_DAYS = 30;
const DEFAULT_TELEMETRY_RETENTION_DAYS = 30;
const DEFAULT_INCREMENTAL_VACUUM_PAGES = 4_000;

export interface StorageMaintenanceOptions {
  now?: Date;
  queueItemRetentionDays?: number;
  archivedDetailRetentionDays?: number;
  telemetryRetentionDays?: number;
  incrementalVacuumPages?: number;
  fullVacuum?: boolean;
}

export interface StorageMaintenanceResult {
  queueItemsDeleted: number;
  archivedDescriptionsCompacted: number;
  matchResultsDeleted: number;
  jobAnalysesDeleted: number;
  matchSessionsDeleted: number;
  aiWorkItemsDeleted: number;
  aiCacheEventsDeleted: number;
  aiRunsDeleted: number;
  freelistBefore: number;
  freelistAfter: number;
}

export interface StorageMaintenanceStore {
  run(options?: StorageMaintenanceOptions): StorageMaintenanceResult;
}

type StorageMaintenanceSettingsSource = Pick<
  ScrapeSettingsProvider,
  "getHistoryRetentionDays"
>;

function toEpochSeconds(date: Date): number {
  return Math.floor(date.getTime() / 1_000);
}

function clampDays(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

type SqliteClient = typeof db.$client;

function candidateProfileKey(evidence: CandidateEvidence): string {
  return JSON.stringify({
    summary: evidence.summary,
    skills: evidence.skills,
    experience: evidence.experience,
    education: evidence.education,
    preferences: evidence.preferences,
  });
}

function resolveCurrentCandidateSnapshotId(sqlite: SqliteClient, now: Date): string | null {
  const profileRow = sqlite.prepare(`
    SELECT id, summary, preferred_country AS preferredCountry, preferred_city AS preferredCity
    FROM profile ORDER BY id LIMIT 1
  `).get() as {
    id: number;
    summary: string | null;
    preferredCountry: string | null;
    preferredCity: string | null;
  } | undefined;

  if (profileRow) {
    const skills = sqlite.prepare(`
      SELECT name, category FROM skills WHERE profile_id = ?
    `).all(profileRow.id) as Array<{ name: string; category: string | null }>;
    const experience = sqlite.prepare(`
      SELECT title, company, location, start_date AS startDate, end_date AS endDate,
        description, highlights
      FROM experience WHERE profile_id = ?
    `).all(profileRow.id) as Array<{
      title: string;
      company: string;
      location: string | null;
      startDate: string;
      endDate: string | null;
      description: string | null;
      highlights: string | null;
    }>;
    const education = sqlite.prepare(`
      SELECT institution, degree, field, start_date AS startDate, end_date AS endDate,
        gpa, honors
      FROM education WHERE profile_id = ?
    `).all(profileRow.id) as Array<{
      institution: string;
      degree: string;
      field: string | null;
      startDate: string | null;
      endDate: string | null;
      gpa: string | null;
      honors: string | null;
    }>;

    const currentKey = candidateProfileKey(
      enrichCandidateEvidence(
        buildCandidateEvidence({ profile: profileRow, skills, experience, education }),
        now
      )
    );
    const snapshots = sqlite.prepare(`
      SELECT id, evidence_json AS evidenceJson
      FROM candidate_snapshots
      ORDER BY created_at DESC, rowid DESC
    `).all() as Array<{ id: string; evidenceJson: string }>;
    for (const snapshot of snapshots) {
      try {
        const parsed = CandidateEvidenceSchema.safeParse(JSON.parse(snapshot.evidenceJson));
        if (parsed.success && candidateProfileKey(parsed.data) === currentKey) {
          return snapshot.id;
        }
      } catch {
        // Ignore malformed legacy snapshot evidence and fall back to the newest snapshot.
      }
    }
  }

  // No profile or no snapshot for the current profile yet: keep the prior newest-snapshot behavior.
  const latestSnapshotRow = sqlite.prepare(`
    SELECT id FROM candidate_snapshots ORDER BY created_at DESC, rowid DESC LIMIT 1
  `).get() as { id: string } | undefined;
  return latestSnapshotRow?.id ?? null;
}

export function runStorageMaintenance(
  database: typeof db = db,
  options: StorageMaintenanceOptions = {}
): StorageMaintenanceResult {
  const sqlite = database.$client;
  const now = options.now ?? new Date();
  const queueDays = clampDays(
    options.queueItemRetentionDays ?? DEFAULT_QUEUE_ITEM_RETENTION_DAYS,
    1,
    365
  );
  const archivedDetailDays = clampDays(
    options.archivedDetailRetentionDays ?? DEFAULT_ARCHIVED_DETAIL_RETENTION_DAYS,
    7,
    3_650
  );
  const telemetryDays = clampDays(
    options.telemetryRetentionDays ?? DEFAULT_TELEMETRY_RETENTION_DAYS,
    7,
    3_650
  );

  const queueCutoffSec = toEpochSeconds(new Date(now.getTime() - queueDays * DAY_MS));
  const archiveCutoffSec = toEpochSeconds(new Date(now.getTime() - archivedDetailDays * DAY_MS));
  const telemetryCutoffSec = toEpochSeconds(new Date(now.getTime() - telemetryDays * DAY_MS));

  const freelistBefore = Number(sqlite.pragma("freelist_count", { simple: true }) ?? 0);

  const counts = sqlite.transaction(() => {
    // 1. Prune completed scrape queue items once their session is finished.
    // Summaries remain in scraping_logs and scrape_sessions for the full retention window.
    const queueItemsDeleted = sqlite.prepare(`
      DELETE FROM scrape_queue_items
      WHERE status IN ('completed', 'failed', 'cancelled')
        AND COALESCE(completed_at, created_at) < ?
        AND session_id NOT IN (
          SELECT id FROM scrape_sessions WHERE status = 'in_progress'
        )
    `).run(queueCutoffSec).changes;

    // 2. Strip descriptions from old archived jobs while keeping row metadata
    // for URL/external_id deduplication. Never touch active, applied, interested,
    // or jobs with generated AI content.
    const archivedDescriptionsCompacted = sqlite.prepare(`
      UPDATE jobs
      SET description = NULL
      WHERE status = 'archived'
        AND description IS NOT NULL
        AND COALESCE(archived_at, updated_at, discovered_at) < ?
        AND id NOT IN (SELECT job_id FROM "aiGeneratedContent")
    `).run(archiveCutoffSec).changes;

    // 3. Prune match_results for old archived/rejected jobs and superseded
    // candidate snapshots, always preserving the latest match on applied jobs.
    // Resolve the current profile by its content rather than snapshot creation
    // time: reverting A -> B -> A reuses A's older snapshot row.
    const latestSnapshotId = resolveCurrentCandidateSnapshotId(sqlite, now);

    sqlite.exec(`
      CREATE TEMP TABLE IF NOT EXISTS _sm_obsolete_match_ids (id TEXT PRIMARY KEY);
      DELETE FROM _sm_obsolete_match_ids;
    `);

    if (latestSnapshotId) {
      sqlite.prepare(`
        WITH latest_applied AS (
          SELECT id FROM (
            SELECT
              mr.id,
              ROW_NUMBER() OVER (PARTITION BY mr.job_id ORDER BY mr.created_at DESC, mr.rowid DESC) AS rn
            FROM match_results mr
            INNER JOIN jobs j ON j.id = mr.job_id
            WHERE j.status = 'applied'
          )
          WHERE rn = 1
        )
        INSERT OR IGNORE INTO _sm_obsolete_match_ids (id)
        SELECT id FROM match_results
        WHERE job_id IN (
            SELECT id FROM jobs
            WHERE status IN ('archived', 'rejected')
              AND COALESCE(archived_at, updated_at, discovered_at) < @archiveCutoff
          )
          OR (
            candidate_snapshot_id IS NOT NULL
            AND candidate_snapshot_id != @latestSnapshotId
            AND id NOT IN (SELECT id FROM latest_applied)
          )
      `).run({ archiveCutoff: archiveCutoffSec, latestSnapshotId });
    } else {
      sqlite.prepare(`
        INSERT OR IGNORE INTO _sm_obsolete_match_ids (id)
        SELECT id FROM match_results
        WHERE job_id IN (
          SELECT id FROM jobs
          WHERE status IN ('archived', 'rejected')
            AND COALESCE(archived_at, updated_at, discovered_at) < @archiveCutoff
        )
      `).run({ archiveCutoff: archiveCutoffSec });
    }

    // Null match_logs.match_result_id first to satisfy its FK before deleting match_results.
    sqlite.prepare(`
      UPDATE match_logs
      SET match_result_id = NULL
      WHERE match_result_id IN (SELECT id FROM _sm_obsolete_match_ids)
    `).run();

    const matchResultsDeleted = sqlite.prepare(`
      DELETE FROM match_results
      WHERE id IN (SELECT id FROM _sm_obsolete_match_ids)
    `).run().changes;

    sqlite.exec(`DROP TABLE IF EXISTS _sm_obsolete_match_ids;`);

    // 4. Prune orphaned and archived-only job_analyses not referenced by any kept match_result.
    const jobAnalysesDeleted = sqlite.prepare(`
      DELETE FROM job_analyses
      WHERE id NOT IN (
          SELECT job_analysis_id FROM match_results WHERE job_analysis_id IS NOT NULL
        )
        AND job_fingerprint NOT IN (
          SELECT ai_fingerprint FROM jobs
          WHERE ai_fingerprint IS NOT NULL
            AND (
              status NOT IN ('archived', 'rejected')
              OR COALESCE(archived_at, updated_at, discovered_at) >= ?
            )
        )
    `).run(archiveCutoffSec).changes;

    // 5. Prune old AI & match telemetry while preserving runs referenced by kept artifacts.
    const matchSessionsDeleted = sqlite.prepare(`
      DELETE FROM match_sessions
      WHERE status != 'in_progress'
        AND COALESCE(completed_at, started_at) < ?
    `).run(telemetryCutoffSec).changes;

    const aiWorkItemsDeleted = sqlite.prepare(`
      DELETE FROM ai_work_items
      WHERE status IN ('completed', 'failed', 'cancelled')
        AND COALESCE(completed_at, created_at) < ?
    `).run(telemetryCutoffSec).changes;

    const aiCacheEventsDeleted = sqlite.prepare(`
      DELETE FROM ai_cache_events
      WHERE created_at < ?
    `).run(telemetryCutoffSec).changes;

    const aiRunsDeleted = sqlite.prepare(`
      DELETE FROM ai_runs
      WHERE status != 'running'
        AND COALESCE(completed_at, started_at) < ?
        AND id NOT IN (SELECT ai_run_id FROM resumes WHERE ai_run_id IS NOT NULL)
        AND id NOT IN (SELECT ai_run_id FROM job_analyses WHERE ai_run_id IS NOT NULL)
        AND id NOT IN (SELECT adjudication_run_id FROM match_results WHERE adjudication_run_id IS NOT NULL)
        AND id NOT IN (SELECT match_run_id FROM match_results WHERE match_run_id IS NOT NULL)
        AND id NOT IN (SELECT ai_run_id FROM "aiGenerationHistory" WHERE ai_run_id IS NOT NULL)
    `).run(telemetryCutoffSec).changes;

    return {
      queueItemsDeleted,
      archivedDescriptionsCompacted,
      matchResultsDeleted,
      jobAnalysesDeleted,
      matchSessionsDeleted,
      aiWorkItemsDeleted,
      aiCacheEventsDeleted,
      aiRunsDeleted,
    };
  }).immediate();

  // 6. Reclaim freed pages when possible.
  if (options.fullVacuum) {
    sqlite.pragma("auto_vacuum = INCREMENTAL");
    sqlite.exec("VACUUM");
    sqlite.pragma("wal_checkpoint(TRUNCATE)");
  } else {
    const autoVacuum = Number(sqlite.pragma("auto_vacuum", { simple: true }) ?? 0);
    const pages = Math.max(
      0,
      Math.floor(options.incrementalVacuumPages ?? DEFAULT_INCREMENTAL_VACUUM_PAGES)
    );
    if (autoVacuum === 2 && pages > 0) {
      sqlite.pragma(`incremental_vacuum(${pages})`);
    }
    sqlite.pragma("wal_checkpoint(PASSIVE)");
  }

  const freelistAfter = Number(sqlite.pragma("freelist_count", { simple: true }) ?? 0);

  return {
    ...counts,
    freelistBefore,
    freelistAfter,
  };
}

export class DrizzleStorageMaintenanceStore implements StorageMaintenanceStore {
  constructor(private readonly database: typeof db = db) {}

  run(options?: StorageMaintenanceOptions): StorageMaintenanceResult {
    return runStorageMaintenance(this.database, options);
  }
}

export class StorageMaintenanceService {
  private lastRunAt = 0;

  constructor(
    private readonly store: StorageMaintenanceStore,
    private readonly settingsProvider: StorageMaintenanceSettingsSource,
    private readonly now: () => Date = () => new Date()
  ) {}

  async maintainIfDue(): Promise<StorageMaintenanceResult | null> {
    const now = this.now();
    if (now.getTime() - this.lastRunAt < MAINTENANCE_INTERVAL_MS) return null;
    try {
      const retentionDays = await this.settingsProvider.getHistoryRetentionDays();
      const result = this.store.run({
        now,
        telemetryRetentionDays: retentionDays,
        archivedDetailRetentionDays: retentionDays,
      });
      this.lastRunAt = now.getTime();
      const totalChanges =
        result.queueItemsDeleted
        + result.archivedDescriptionsCompacted
        + result.matchResultsDeleted
        + result.jobAnalysesDeleted
        + result.matchSessionsDeleted
        + result.aiWorkItemsDeleted
        + result.aiCacheEventsDeleted
        + result.aiRunsDeleted;
      if (totalChanges > 0) {
        console.log(
          `[StorageMaintenanceService] Compacted storage: queue=${result.queueItemsDeleted}, descriptions=${result.archivedDescriptionsCompacted}, matchResults=${result.matchResultsDeleted}, analyses=${result.jobAnalysesDeleted}, matchSessions=${result.matchSessionsDeleted}, aiRuns=${result.aiRunsDeleted}`
        );
      }
      return result;
    } catch (error) {
      console.error("[StorageMaintenanceService] Failed to run storage maintenance:", error);
      return null;
    }
  }
}
