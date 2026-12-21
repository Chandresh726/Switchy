import { apiRoute } from "@/lib/api";
import { companyAliasesQuerySchema } from "@/lib/api/contracts/people";
import { listCompanyAliases } from "@/lib/application/people-service";

export const GET = apiRoute((request) =>
  listCompanyAliases(companyAliasesQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams))),
{ fallbackMessage: "Failed to fetch company aliases", fallbackCode: "company_aliases_fetch_failed" });
