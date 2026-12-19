import { describe, expect, it, vi } from "vitest";

import { scrapeFetchState } from "@/lib/db/schema";
import { DrizzleScrapeFetchStateStore } from "@/lib/scraper/infrastructure/fetch-state-store";
import { DescriptionRefreshBudget } from "@/lib/scraper/services/description-refresh-budget";
import { createSqliteTestHarness } from "@test/helpers/sqlite-test-database";

vi.mock("@/lib/db", () => ({ db: {} }));

const sqlite = createSqliteTestHarness("switchy-fetch-state-");

describe("persistent scrape fetch state", () => {
  it("preserves a shared maintenance quota and company cooldown across connections", () => {
    const first = sqlite.createDatabase();
    const initial = new DescriptionRefreshBudget(new DrizzleScrapeFetchStateStore(first.database));
    const restarted = new DescriptionRefreshBudget(new DrizzleScrapeFetchStateStore(sqlite.connect(first.path).database));
    const now = new Date();
    expect(initial.reserve("session", 1, 20, now)).toBe(20);
    expect(restarted.reserve("session", 2, 20, now)).toBe(5);
    expect(initial.reserve("session", 3, 5, now)).toBe(0);
    expect(restarted.reserve("another-session", 1, 5, now)).toBe(0);
    expect(restarted.reserve("another-session", 3, 5, now)).toBe(5);
  });

  it("survives another connection and expires checkpoints without sharing query scopes", () => {
    const first = sqlite.createDatabase();
    const store = new DrizzleScrapeFetchStateStore(first.database);
    store.set("pages:india", { offsets: [0, 20] }, new Date(Date.now() + 60_000));
    const reopened = new DrizzleScrapeFetchStateStore(sqlite.connect(first.path).database);
    expect(reopened.get("pages:india")).toEqual({ offsets: [0, 20] });
    expect(reopened.get("pages:global")).toBeUndefined();
    store.set("pages:india", {}, new Date(Date.now() - 1_000));
    expect(reopened.get("pages:india")).toBeUndefined();
  });

  it("amortizes bulk expired-row cleanup across frequent checkpoint writes while preserving TTL semantics", () => {
    const first = sqlite.createDatabase();
    let currentTime = 1_700_000_000_000;
    const store = new DrizzleScrapeFetchStateStore(first.database, {
      pruneIntervalMs: 60_000,
      now: () => new Date(currentTime),
    });

    // First write triggers initial prune and sets lastPruneAt.
    store.set("checkpoint:1", { page: 1 }, new Date(currentTime + 1_000));
    // Advance past checkpoint:1 expiry, but stay inside pruneIntervalMs.
    currentTime += 5_000;
    store.set("checkpoint:2", { page: 2 }, new Date(currentTime + 120_000));

    // Expired row is invisible on read even before physical deletion.
    expect(store.get("checkpoint:1")).toBeUndefined();
    expect(store.get("checkpoint:2")).toEqual({ page: 2 });
    // Bulk DELETE was amortized (not executed on the second set within interval).
    expect(first.database.select().from(scrapeFetchState).all()).toHaveLength(2);
    expect(store.pruneIfDue()).toBe(0);

    // Once pruneIntervalMs elapses, pruneIfDue reclaims expired rows while keeping live ones.
    currentTime += 60_000;
    expect(store.pruneIfDue()).toBe(1);
    expect(first.database.select().from(scrapeFetchState).all().map((row) => row.key)).toEqual([
      "checkpoint:2",
    ]);
  });
});
