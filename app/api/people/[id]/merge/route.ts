import { apiRoute, type IdRouteContext } from "@/lib/api";
import { personIdParamsSchema, personMergeBodySchema } from "@/lib/api/contracts/people";
import { mergePeople } from "@/lib/application/people-service";

export const POST = apiRoute(async (request, { params }: IdRouteContext) =>
  mergePeople(personIdParamsSchema.parse(await params).id, personMergeBodySchema.parse(await request.json())),
{ mutate: true, fallbackMessage: "Failed to merge people", fallbackCode: "person_merge_failed" });
