import { apiRoute, type IdRouteContext } from "@/lib/api";
import { companyIdParamsSchema } from "@/lib/api/contracts/companies";
import { deleteCompanyJobs } from "@/lib/application/companies-service";

export const DELETE = apiRoute(async (_request, { params }: IdRouteContext) =>
  deleteCompanyJobs(companyIdParamsSchema.parse(await params).id),
{ mutate: true, fallbackMessage: "Failed to delete jobs", fallbackCode: "company_jobs_delete_failed" });
