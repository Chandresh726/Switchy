import { apiRoute, type IdRouteContext } from "@/lib/api";
import { historyIdParamsSchema } from "@/lib/api/contracts/history";
import { cancelScrapeHistorySession } from "@/lib/application/history-service";
import { NO_STORE_HEADERS } from "@/lib/utils/api-headers";

export const POST = apiRoute(async (_request, { params }: IdRouteContext) =>
  cancelScrapeHistorySession(historyIdParamsSchema.parse(await params).id),
{ mutate: true, fallbackMessage: "Failed to cancel scrape session", fallbackCode: "scrape_session_stop_failed", headers: NO_STORE_HEADERS });
