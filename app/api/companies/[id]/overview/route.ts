import { apiRoute, type IdRouteContext } from "@/lib/api";
import { companyIdParamsSchema, companyOverviewQuerySchema } from "@/lib/api/contracts/companies";
import { getCompanyOverview } from "@/lib/application/companies-service";

export const GET = apiRoute(async (request, { params }: IdRouteContext) => {
  const { id } = companyIdParamsSchema.parse(await params);
  const { section } = companyOverviewQuerySchema.parse(Object.fromEntries(new URL(request.url).searchParams));
  return getCompanyOverview(id, new Date(), section);
}, {
  timed: true,
  fallbackMessage: "Failed to fetch company overview",
  fallbackCode: "company_overview_fetch_failed",
});
