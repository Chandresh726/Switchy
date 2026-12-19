import { apiRoute } from "@/lib/api";
import { unmatchedCompaniesQuerySchema } from "@/lib/api/contracts/people";
import { listIgnoredUnmatchedCompanies } from "@/lib/application/people-service";

export const GET = apiRoute((request) =>
  listIgnoredUnmatchedCompanies(unmatchedCompaniesQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams))),
{ fallbackMessage: "Failed to fetch ignored companies", fallbackCode: "ignored_companies_fetch_failed" });
