import { apiRoute } from "@/lib/api";
import { scrapeHistoryQuerySchema } from "@/lib/api/contracts/history";
import { listScrapeHistory } from "@/lib/application/history-service";
import { NO_STORE_HEADERS } from "@/lib/utils/api-headers";

export const GET = apiRoute((request) => {
  const { limit, offset } = scrapeHistoryQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams));
  return listScrapeHistory(limit, offset);
}, { fallbackMessage: "Failed to fetch scrape history", fallbackCode: "scrape_history_fetch_failed", headers: NO_STORE_HEADERS });
