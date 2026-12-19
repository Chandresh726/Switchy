import { apiRoute } from "@/lib/api";
import { clearMatchHistory } from "@/lib/application/maintenance-service";

export const POST = apiRoute(() => clearMatchHistory(), {
  mutate: true,
  fallbackMessage: "Failed to clear match history",
  fallbackCode: "match_history_clear_failed",
});
