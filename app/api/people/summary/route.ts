import { apiRoute } from "@/lib/api";
import { getPeopleSummary } from "@/lib/application/people-service";

export const GET = apiRoute<[], Request>(getPeopleSummary, {
  timed: true,
  fallbackMessage: "Failed to fetch people summary",
  fallbackCode: "people_summary_failed",
});
