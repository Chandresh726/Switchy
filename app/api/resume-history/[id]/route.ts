import { getResumeParseHistoryDetail } from "@/lib/ai/observability";
import { apiRoute, NotFoundError, type IdRouteContext } from "@/lib/api";
import { resumeHistoryIdParamsSchema } from "@/lib/api/contracts/history";
import { NO_STORE_HEADERS } from "@/lib/utils/api-headers";

export const GET = apiRoute(async (_request, { params }: IdRouteContext) => {
  const detail = await getResumeParseHistoryDetail(resumeHistoryIdParamsSchema.parse(await params).id);
  if (!detail) throw new NotFoundError("Resume history entry not found", "resume_history_entry_not_found");
  return detail;
}, { fallbackMessage: "Failed to fetch resume parse details", fallbackCode: "resume_history_detail_fetch_failed", headers: NO_STORE_HEADERS });
