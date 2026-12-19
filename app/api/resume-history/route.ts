import { getResumeParseHistory } from "@/lib/ai/observability";
import { apiRoute } from "@/lib/api";
import { resumeHistoryQuerySchema } from "@/lib/api/contracts/history";
import { NO_STORE_HEADERS } from "@/lib/utils/api-headers";

export const GET = apiRoute((request) => {
  const { limit, offset } = resumeHistoryQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams));
  return getResumeParseHistory({ limit, offset });
}, { fallbackMessage: "Failed to fetch resume parse history", fallbackCode: "resume_history_fetch_failed", headers: NO_STORE_HEADERS });
