import { apiRoute } from "@/lib/api";
import { jobsQuerySchema } from "@/lib/api/contracts/jobs";
import { listJobs } from "@/lib/application/jobs-service";

export const GET = apiRoute((request) => {
  const query = jobsQuerySchema.parse(Object.fromEntries(new URL(request.url).searchParams));
  return listJobs(query);
}, {
  timed: true,
  fallbackMessage: "Failed to fetch jobs",
  fallbackCode: "jobs_fetch_failed",
});
