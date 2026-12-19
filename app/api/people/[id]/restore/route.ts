import { apiRoute, type IdRouteContext } from "@/lib/api";
import { personIdParamsSchema } from "@/lib/api/contracts/people";
import { restorePerson } from "@/lib/application/people-service";

export const POST = apiRoute(async (_request, { params }: IdRouteContext) =>
  restorePerson(personIdParamsSchema.parse(await params).id),
{ mutate: true, fallbackMessage: "Failed to restore person", fallbackCode: "person_restore_failed" });
