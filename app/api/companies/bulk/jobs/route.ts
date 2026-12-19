import { apiRoute } from "@/lib/api";
import { companyIdsBodySchema } from "@/lib/api/contracts/companies";
import { deleteBulkCompanyJobs } from "@/lib/application/companies-service";

export const DELETE = apiRoute(async (request) =>
  deleteBulkCompanyJobs(companyIdsBodySchema.parse(await request.json()).companyIds),
{ mutate: true, fallbackMessage: "Failed to delete jobs", fallbackCode: "company_jobs_bulk_delete_failed" });
