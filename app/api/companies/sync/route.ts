import { apiRoute, createApiRequestContext } from "@/lib/api";
import { companySyncBodySchema } from "@/lib/api/contracts/companies";
import { syncCompanies } from "@/lib/application/companies-service";

export const PUT = apiRoute(async (request) =>
  syncCompanies(companySyncBodySchema.parse(await request.json()), createApiRequestContext(request)),
{ mutate: true, fallbackMessage: "Failed to sync companies", fallbackCode: "companies_sync_failed" });
