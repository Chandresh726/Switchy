import { apiRoute, createApiRequestContext } from "@/lib/api";
import { companyImportBodySchema } from "@/lib/api/contracts/companies";
import { importCompanies } from "@/lib/application/companies-service";

export const POST = apiRoute(async (request) =>
  importCompanies(companyImportBodySchema.parse(await request.json()), createApiRequestContext(request)),
{ mutate: true, fallbackMessage: "Failed to create/import companies", fallbackCode: "companies_import_failed" });
