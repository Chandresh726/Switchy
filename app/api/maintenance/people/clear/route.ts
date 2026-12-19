import { apiRoute } from "@/lib/api";
import { clearPeople } from "@/lib/application/maintenance-service";

export const POST = apiRoute(() => clearPeople(), {
  mutate: true,
  fallbackMessage: "Failed to clear people",
  fallbackCode: "people_clear_failed",
});
