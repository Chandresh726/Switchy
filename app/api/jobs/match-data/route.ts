import { apiRoute } from "@/lib/api";
import { clearMatchData } from "@/lib/application/maintenance-service";

export const DELETE = apiRoute(() => clearMatchData(), {
  mutate: true,
  fallbackMessage: "Failed to delete match data",
  fallbackCode: "match_data_delete_failed",
});
