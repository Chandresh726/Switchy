import {
  clearWritingHistory,
  getWritingHistoryPage,
} from "@/lib/ai/observability";
import { apiRoute } from "@/lib/api";
import { aiHistoryQuerySchema } from "@/lib/api/contracts/ai";
import { NO_STORE_HEADERS } from "@/lib/utils/api-headers";

export const GET = apiRoute(
  (request) =>
    getWritingHistoryPage(aiHistoryQuerySchema.parse(Object.fromEntries(new URL(request.url).searchParams))),
  {
    timed: true,
    fallbackMessage: "Failed to fetch history",
    fallbackCode: "ai_history_fetch_failed",
    headers: NO_STORE_HEADERS,
  }
);

export const DELETE = apiRoute(
  () => {
    clearWritingHistory();
    return { success: true };
  },
  {
    mutate: true,
    fallbackMessage: "Failed to clear AI history",
    fallbackCode: "ai_history_clear_failed",
  }
);
