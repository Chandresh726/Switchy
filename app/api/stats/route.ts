import { apiRoute } from "@/lib/api";
import { statsQuerySchema } from "@/lib/api/contracts/stats";
import { getDashboardStats } from "@/lib/application/stats-service";

export const GET = apiRoute((request: Request) => {
  const { days } = statsQuerySchema.parse(
    Object.fromEntries(new URL(request.url).searchParams)
  );
  return getDashboardStats(days);
}, {
  timed: true,
  fallbackMessage: "Failed to fetch stats",
  fallbackCode: "stats_fetch_failed",
});
