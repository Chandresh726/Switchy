import { apiRoute } from "@/lib/api";
import { clearJobs } from "@/lib/application/maintenance-service";

export const POST = apiRoute(() => clearJobs(), {
  mutate: true,
  fallbackMessage: "Failed to clear jobs",
  fallbackCode: "jobs_clear_failed",
});
