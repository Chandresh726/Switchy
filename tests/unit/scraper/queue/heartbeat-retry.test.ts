import { describe, expect, it, vi } from "vitest";

import { DrizzleAIWorkStore } from "@/lib/ai/work-items/repository";
import type { db } from "@/lib/db";
import { DrizzleLocalScrapeQueueRepository } from "@/lib/scraper/queue/repository";

function createLockedHeartbeatDatabase(id: string) {
  let attempts = 0;
  const returning = vi.fn(async () => {
    attempts += 1;
    if (attempts === 1) {
      throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
    }
    return [{ id }];
  });
  const fakeDatabase = {
    update: vi.fn(() => ({
      set: () => ({
        where: () => ({ returning }),
      }),
    })),
  } as unknown as typeof db;
  return { fakeDatabase, returning };
}

describe("durable lease heartbeat SQLITE_BUSY retries", () => {
  it("retries transient SQLite contention for AI work items", async () => {
    const { fakeDatabase, returning } = createLockedHeartbeatDatabase("outbox-1");
    const store = new DrizzleAIWorkStore(fakeDatabase, {
      busyRetries: 1,
      busyRetryDelayMs: 0,
    });

    const renewed = await store.heartbeat(
      "outbox-1",
      "worker-1",
      new Date(Date.now() + 60_000)
    );

    expect(renewed).toBe(true);
    expect(returning).toHaveBeenCalledTimes(2);
  });

  it("retries transient SQLite contention for scrape queue items", async () => {
    const { fakeDatabase, returning } = createLockedHeartbeatDatabase("item-1");
    const repository = new DrizzleLocalScrapeQueueRepository(fakeDatabase, {
      claimBusyRetries: 1,
      claimBusyRetryDelayMs: 0,
    });

    const renewed = await repository.heartbeat(
      "item-1",
      "worker-1",
      new Date(Date.now() + 60_000)
    );

    expect(renewed).toBe(true);
    expect(returning).toHaveBeenCalledTimes(2);
  });
});
