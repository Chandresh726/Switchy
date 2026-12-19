import { getAIUsageSummary } from "@/lib/ai/observability";
import { apiRoute } from "@/lib/api";
import { aiUsageQuerySchema } from "@/lib/api/contracts/ai";
import { NO_STORE_HEADERS } from "@/lib/utils/api-headers";

export const GET = apiRoute(async (request: Request) => {
  const { days, group } = aiUsageQuerySchema.parse(
    Object.fromEntries(new URL(request.url).searchParams)
  );
  return getAIUsageSummary(days, { group });
}, {
  fallbackMessage: "Failed to fetch AI usage",
  fallbackCode: "ai_usage_fetch_failed",
  headers: NO_STORE_HEADERS,
});
