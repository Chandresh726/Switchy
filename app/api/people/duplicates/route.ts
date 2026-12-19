import { apiRoute } from "@/lib/api";
import { peopleDuplicatesQuerySchema } from "@/lib/api/contracts/people";
import { listPeopleDuplicates } from "@/lib/application/people-service";

export const GET = apiRoute((request) =>
  listPeopleDuplicates(peopleDuplicatesQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams))),
{ fallbackMessage: "Failed to fetch duplicate people", fallbackCode: "people_duplicates_fetch_failed" });
