import { apiRoute } from "@/lib/api";
import { clearScrapeHistory } from "@/lib/application/maintenance-service";

export const POST = apiRoute(() => clearScrapeHistory(), {
  mutate: true,
  fallbackMessage: "Failed to clear scrape history",
  fallbackCode: "scrape_history_clear_failed",
});
