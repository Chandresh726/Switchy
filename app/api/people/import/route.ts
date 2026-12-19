import { apiRoute } from "@/lib/api";
import { importPeople } from "@/lib/application/people-service";

export const POST = apiRoute(async (request) => importPeople(await request.formData()), {
  mutate: true,
  fallbackMessage: "Failed to import people",
  fallbackCode: "people_import_failed",
});
