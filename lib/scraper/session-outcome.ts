export interface ScrapeSessionOutcomeCounts {
  success: number;
  partial: number;
  failed: number;
  cancelled: number;
  skipped: number;
}

const MINIMUM_SUCCESS_PERCENT = 95;

export function countScrapeSessionOutcomes(
  companies: Array<{ status: string; skipped?: boolean }>
): ScrapeSessionOutcomeCounts {
  const counts: ScrapeSessionOutcomeCounts = { success: 0, partial: 0, failed: 0, cancelled: 0, skipped: 0 };
  for (const company of companies) {
    if (company.skipped) counts.skipped++;
    else if (company.status === "success") counts.success++;
    else if (company.status === "partial") counts.partial++;
    else if (company.status === "failed" || company.status === "error") counts.failed++;
    else if (company.status === "cancelled") counts.cancelled++;
  }
  return counts;
}

/** Overall run health never changes the completeness of an individual board. */
export function resolveScrapeSessionOutcome(
  counts: ScrapeSessionOutcomeCounts,
  hasUsableResults = counts.success + counts.partial > 0
): "completed" | "partial" | "failed" {
  const eligible = counts.success + counts.partial + counts.failed + counts.cancelled;
  // No eligible work, including a batch of intentional skips, is a clean no-op.
  if (eligible === 0) return "completed";
  if (!hasUsableResults) return "failed";
  if (counts.cancelled === 0 && counts.success * 100 >= eligible * MINIMUM_SUCCESS_PERCENT) {
    return "completed";
  }
  return "partial";
}
