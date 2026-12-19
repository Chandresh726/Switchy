import { eq, lte } from "drizzle-orm";

import { db } from "@/lib/db";
import { scrapeFetchState } from "@/lib/db/schema";

import type { ScrapeFetchStateStore } from "./fetch-state";

const DEFAULT_PRUNE_INTERVAL_MS = 5 * 60_000;

export interface DrizzleScrapeFetchStateStoreOptions {
  pruneIntervalMs?: number;
  now?: () => Date;
}

export class DrizzleScrapeFetchStateStore implements ScrapeFetchStateStore {
  private lastPruneAt = 0;
  private readonly pruneIntervalMs: number;
  private readonly now: () => Date;

  constructor(
    private readonly database: typeof db = db,
    options: DrizzleScrapeFetchStateStoreOptions = {}
  ) {
    this.pruneIntervalMs = options.pruneIntervalMs ?? DEFAULT_PRUNE_INTERVAL_MS;
    this.now = options.now ?? (() => new Date());
  }

  get(key: string): unknown {
    const row = this.database.select().from(scrapeFetchState)
      .where(eq(scrapeFetchState.key, key)).get();
    if (!row || row.expiresAt.getTime() <= this.now().getTime()) return undefined;
    try {
      return JSON.parse(row.value);
    } catch {
      return undefined;
    }
  }

  set(key: string, value: unknown, expiresAt: Date): void {
    const now = this.now();
    const serialized = JSON.stringify(value);
    if (this.isPruneDue(now)) {
      this.database.transaction((tx) => {
        tx.delete(scrapeFetchState).where(lte(scrapeFetchState.expiresAt, now)).run();
        tx.insert(scrapeFetchState).values({ key, value: serialized, expiresAt })
          .onConflictDoUpdate({ target: scrapeFetchState.key, set: { value: serialized, expiresAt } }).run();
      });
      this.lastPruneAt = now.getTime();
      return;
    }
    this.database.insert(scrapeFetchState).values({ key, value: serialized, expiresAt })
      .onConflictDoUpdate({ target: scrapeFetchState.key, set: { value: serialized, expiresAt } }).run();
  }

  delete(key: string): void {
    this.database.delete(scrapeFetchState).where(eq(scrapeFetchState.key, key)).run();
  }

  pruneExpired(now = this.now()): number {
    const result = this.database.delete(scrapeFetchState)
      .where(lte(scrapeFetchState.expiresAt, now))
      .run();
    this.lastPruneAt = now.getTime();
    return result.changes;
  }

  pruneIfDue(now = this.now()): number {
    if (!this.isPruneDue(now)) return 0;
    return this.pruneExpired(now);
  }

  mutate<T>(key: string, expiresAt: Date, update: (previous: unknown) => T): T {
    const nowMs = this.now().getTime();
    return this.database.transaction((tx) => {
      const row = tx.select().from(scrapeFetchState).where(eq(scrapeFetchState.key, key)).get();
      let previous: unknown;
      if (row && row.expiresAt.getTime() > nowMs) {
        try { previous = JSON.parse(row.value); } catch { /* Treat invalid cache data as absent. */ }
      }
      const value = update(previous);
      tx.insert(scrapeFetchState).values({ key, value: JSON.stringify(value), expiresAt })
        .onConflictDoUpdate({ target: scrapeFetchState.key, set: { value: JSON.stringify(value), expiresAt } }).run();
      return value;
    }, { behavior: "immediate" });
  }

  private isPruneDue(now: Date): boolean {
    return this.lastPruneAt === 0 || now.getTime() - this.lastPruneAt >= this.pruneIntervalMs;
  }
}
