import { apiRoute, type IdRouteContext } from "@/lib/api";
import { historyDetailQuerySchema, historyIdParamsSchema } from "@/lib/api/contracts/history";
import { deleteMatchHistorySession, getMatchHistoryDetail } from "@/lib/application/history-service";
import { NO_STORE_HEADERS } from "@/lib/utils/api-headers";

export const GET = apiRoute(async (request, { params }: IdRouteContext) => {
  const { id } = historyIdParamsSchema.parse(await params);
  const { logLimit, logOffset, workLimit, workOffset } = historyDetailQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams));
  return getMatchHistoryDetail(id, logLimit, logOffset, workLimit, workOffset);
}, { fallbackMessage: "Failed to fetch match session", fallbackCode: "match_history_fetch_failed", headers: NO_STORE_HEADERS });

export const DELETE = apiRoute(async (_request, { params }: IdRouteContext) =>
  deleteMatchHistorySession(historyIdParamsSchema.parse(await params).id),
{ mutate: true, fallbackMessage: "Failed to delete match session", fallbackCode: "match_history_delete_failed", headers: NO_STORE_HEADERS });
