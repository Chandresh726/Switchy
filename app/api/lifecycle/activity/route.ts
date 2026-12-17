import { NextResponse } from "next/server";

import { and, count, eq, inArray, lte, or } from "drizzle-orm";

import { handleApiError } from "@/lib/api";
import { db } from "@/lib/db";
import { aiRuns, aiWorkItems, scrapeQueueItems, scrapeSessions } from "@/lib/db/schema";
import { getSchedulerStatus } from "@/lib/jobs/scheduler";
import { hasActiveAIExecution, hasRecentMutation, isUpdateMaintenance } from "@/lib/runtime/update-maintenance";
import { getLocalDataOperationGate } from "@/lib/runtime/data-operation-gate";
import { NO_STORE_HEADERS } from "@/lib/utils/api-headers";

async function getBlocker(): Promise<string | null> {
  const draining = isUpdateMaintenance();
  const readyDeadline = new Date(Date.now() + 10_000);
  const [scrapeWork, matchWork, scrapeHistory, activeAI] = await Promise.all([
    db.select({ value: count() }).from(scrapeQueueItems).where(inArray(scrapeQueueItems.status,
      draining ? ["running"] : ["queued", "running"])),
    db.select({ value: count() }).from(aiWorkItems).where(or(
      eq(aiWorkItems.status, "running"),
      draining ? undefined : and(
        eq(aiWorkItems.status, "queued"),
        eq(aiWorkItems.cancelRequested, false),
        lte(aiWorkItems.availableAt, readyDeadline)
      )
    )),
    draining ? [] : db.select({ value: count() }).from(scrapeSessions).where(eq(scrapeSessions.status, "in_progress")),
    draining ? [] : db.select({ value: count() }).from(aiRuns).where(eq(aiRuns.status, "running")),
  ]);
  if (scrapeWork[0].value || scrapeHistory[0]?.value) return "Waiting for scrape work.";
  if (matchWork[0].value) return "Waiting for match work.";
  // During a drain the live executions are authoritative. An unfinished
  // ledger row can be reconciled on boot and cannot hold up the update.
  if (hasActiveAIExecution() || activeAI[0]?.value) return "Waiting for an AI request.";
  if (!draining && (await getSchedulerStatus()).isRunning) return "Waiting for a scheduled scrape.";
  if (hasRecentMutation()) return "Waiting for recent changes to settle.";
  return null;
}

export async function GET(request: Request) {
  try {
    // Report busy promptly rather than waiting behind a long scrape or match.
    // Once apparently idle, drain the data gate and recheck for racing work.
    const blocker = await getBlocker() ?? await getLocalDataOperationGate().runMaintenance(getBlocker);
    return NextResponse.json({
      idle: blocker === null, canDrain: true, draining: isUpdateMaintenance(), blocker,
    }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return handleApiError(error, { request, fallbackMessage: "Could not check active work" });
  }
}
