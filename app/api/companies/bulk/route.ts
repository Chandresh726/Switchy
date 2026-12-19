import { apiRoute } from "@/lib/api";
import { companyBulkActiveBodySchema, companyIdsBodySchema } from "@/lib/api/contracts/companies";
import { deleteBulkCompanies, setCompaniesActive } from "@/lib/application/companies-service";

export const DELETE = apiRoute(async (request) =>
  deleteBulkCompanies(companyIdsBodySchema.parse(await request.json()).companyIds),
{ mutate: true, fallbackMessage: "Failed to delete companies", fallbackCode: "companies_bulk_delete_failed" });

export const PATCH = apiRoute(async (request) => {
  const { companyIds, isActive } = companyBulkActiveBodySchema.parse(await request.json());
  return setCompaniesActive(companyIds, isActive);
}, { mutate: true, fallbackMessage: "Failed to update companies", fallbackCode: "companies_bulk_update_failed" });
