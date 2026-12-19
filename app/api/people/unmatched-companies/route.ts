import { apiRoute } from "@/lib/api";
import { unmatchedCompaniesQuerySchema, unmatchedCompanyPatchBodySchema } from "@/lib/api/contracts/people";
import { listUnmatchedCompanies, updateUnmatchedCompany } from "@/lib/application/people-service";

export const GET = apiRoute((request) =>
  listUnmatchedCompanies(unmatchedCompaniesQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams))),
{ fallbackMessage: "Failed to fetch unmatched companies", fallbackCode: "unmatched_companies_fetch_failed" });

export const PATCH = apiRoute(async (request) =>
  updateUnmatchedCompany(unmatchedCompanyPatchBodySchema.parse(await request.json())),
{ mutate: true, fallbackMessage: "Failed to update unmatched companies", fallbackCode: "unmatched_companies_update_failed" });
