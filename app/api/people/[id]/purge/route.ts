import { apiRoute, type IdRouteContext } from "@/lib/api";
import { personIdParamsSchema } from "@/lib/api/contracts/people";
import { purgePerson } from "@/lib/application/people-service";

export const DELETE = apiRoute(async (_request, { params }: IdRouteContext) =>
  purgePerson(personIdParamsSchema.parse(await params).id),
{ mutate: true, fallbackMessage: "Failed to purge person", fallbackCode: "person_purge_failed" });
