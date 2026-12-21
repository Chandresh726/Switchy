import { apiRoute, type IdRouteContext } from "@/lib/api";
import { historyIdParamsSchema, historyQuerySchema } from "@/lib/api/contracts/history";
import { deleteScrapeHistorySession, getScrapeHistoryDetail } from "@/lib/application/history-service";
import { NO_STORE_HEADERS } from "@/lib/utils/api-headers";

export const GET = apiRoute(async (request, { params }: IdRouteContext) => {
  const { id } = historyIdParamsSchema.parse(await params);
  const { limit, offset } = historyQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams));
  return getScrapeHistoryDetail(id, limit, offset);
}, { fallbackMessage: "Failed to fetch scrape session", fallbackCode: "scrape_history_fetch_failed", headers: NO_STORE_HEADERS });

export const DELETE = apiRoute(async (_request, { params }: IdRouteContext) =>
  deleteScrapeHistorySession(historyIdParamsSchema.parse(await params).id),
{ mutate: true, fallbackMessage: "Failed to delete scrape session", fallbackCode: "scrape_history_delete_failed", headers: NO_STORE_HEADERS });
