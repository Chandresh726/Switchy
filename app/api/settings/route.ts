import { apiRoute, createApiRequestContext } from "@/lib/api";
import { settingsUpdateBodySchema } from "@/lib/api/contracts/settings";
import { getSettings, updateSettings } from "@/lib/application/settings-service";

export const GET = apiRoute<[], Request>(getSettings, {
  fallbackMessage: "Failed to fetch settings",
  fallbackCode: "settings_fetch_failed",
});

export const PATCH = apiRoute(async (request: Request) => {
  const input = settingsUpdateBodySchema.parse(await request.json());
  return updateSettings(input, createApiRequestContext(request));
}, {
  mutate: true,
  fallbackMessage: "Failed to update settings",
  fallbackCode: "settings_update_failed",
});
