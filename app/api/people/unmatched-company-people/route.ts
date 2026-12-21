import { apiRoute } from "@/lib/api";
import { unmatchedCompanyPeopleQuerySchema } from "@/lib/api/contracts/people";
import { listUnmatchedCompanyPeople } from "@/lib/application/people-service";

export const GET = apiRoute((request) =>
  listUnmatchedCompanyPeople(unmatchedCompanyPeopleQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams))),
{ fallbackMessage: "Failed to fetch unmatched company people", fallbackCode: "unmatched_company_people_fetch_failed" });
