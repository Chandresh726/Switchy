import { apiRoute } from "@/lib/api";
import { peopleImportSessionsQuerySchema } from "@/lib/api/contracts/people";
import { listPeopleImportSessions } from "@/lib/application/people-service";

export const GET = apiRoute((request) => {
  const { limit, offset } = peopleImportSessionsQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams));
  return listPeopleImportSessions(limit, offset);
}, { fallbackMessage: "Failed to fetch import sessions", fallbackCode: "people_import_sessions_fetch_failed" });
