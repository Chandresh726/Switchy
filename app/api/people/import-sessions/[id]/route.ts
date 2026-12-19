import { apiRoute, type IdRouteContext } from "@/lib/api";
import { peopleImportSessionDetailQuerySchema, peopleImportSessionParamsSchema } from "@/lib/api/contracts/people";
import { getPeopleImportSession } from "@/lib/application/people-service";

export const GET = apiRoute(async (request, { params }: IdRouteContext) =>
  getPeopleImportSession(
    peopleImportSessionParamsSchema.parse(await params).id,
    peopleImportSessionDetailQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams))
  ),
{ fallbackMessage: "Failed to fetch people import session", fallbackCode: "people_import_session_fetch_failed" });
