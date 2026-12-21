import { apiRoute } from "@/lib/api";
import { historyQuerySchema } from "@/lib/api/contracts/history";
import { listMatchHistory } from "@/lib/application/history-service";
import { NO_STORE_HEADERS } from "@/lib/utils/api-headers";

export const GET = apiRoute((request) => {
  const { limit, offset } = historyQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams));
  return listMatchHistory(limit, offset);
}, { fallbackMessage: "Failed to fetch match history", fallbackCode: "match_history_fetch_failed", headers: NO_STORE_HEADERS });
