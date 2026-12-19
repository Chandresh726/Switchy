import { apiRoute } from "@/lib/api";
import { previewPeopleImport } from "@/lib/application/people-service";

export const POST = apiRoute(async (request) => previewPeopleImport(await request.formData()), {
  mutate: true,
  fallbackMessage: "Failed to preview people import",
  fallbackCode: "people_import_preview_failed",
});
