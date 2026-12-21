import { apiRoute } from "@/lib/api";
import { companyIdsBodySchema } from "@/lib/api/contracts/companies";
import { refreshCompanyJobs } from "@/lib/application/companies-service";

export const POST = apiRoute(async (request) =>
  refreshCompanyJobs(companyIdsBodySchema.parse(await request.json()).companyIds),
{ mutate: true, status: 202, fallbackMessage: "Failed to refresh company jobs", fallbackCode: "company_jobs_refresh_failed" });
