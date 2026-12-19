import { MatchUnmatchedBodySchema, MatchUnmatchedQuerySchema } from "@/lib/ai/contracts";
import { apiRoute } from "@/lib/api";
import { getUnmatchedMatchStatus, queueUnmatchedJobs } from "@/lib/application/jobs-service";
import { NO_STORE_HEADERS } from "@/lib/utils/api-headers";

export const GET = apiRoute(async (request: Request) => {
  const query = MatchUnmatchedQuerySchema.parse(Object.fromEntries(new URL(request.url).searchParams));
  return getUnmatchedMatchStatus(query.days, query.sessionId);
}, {
  fallbackMessage: "Failed to get unmatched job count",
  fallbackCode: "match_unmatched_get_failed",
  headers: NO_STORE_HEADERS,
});

export const POST = apiRoute(async (request: Request) => {
  const { days } = MatchUnmatchedBodySchema.parse(await request.json());
  return queueUnmatchedJobs(days);
}, {
  mutate: true,
  status: 202,
  fallbackMessage: "Failed to start matching",
  fallbackCode: "match_unmatched_post_failed",
});
