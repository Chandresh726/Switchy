import { apiRoute } from "@/lib/api";
import { getJobStatusCounts } from "@/lib/application/jobs-service";

export const GET = apiRoute<[], Request>(getJobStatusCounts, {
  timed: true,
  fallbackMessage: "Failed to fetch job counts",
  fallbackCode: "job_counts_fetch_failed",
});
