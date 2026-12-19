import { apiRoute, type IdRouteContext } from "@/lib/api";
import { historyIdParamsSchema } from "@/lib/api/contracts/history";
import { cancelMatchHistorySession } from "@/lib/application/history-service";
import { NO_STORE_HEADERS } from "@/lib/utils/api-headers";

export const POST = apiRoute(async (_request, { params }: IdRouteContext) =>
  cancelMatchHistorySession(historyIdParamsSchema.parse(await params).id),
{ mutate: true, fallbackMessage: "Failed to cancel match session", fallbackCode: "match_session_stop_failed", headers: NO_STORE_HEADERS });
