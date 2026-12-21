import { apiRoute, type IdRouteContext } from "@/lib/api";
import { personIdParamsSchema, personPatchBodySchema } from "@/lib/api/contracts/people";
import { archivePerson, getPersonDetail, updatePerson } from "@/lib/application/people-service";

export const GET = apiRoute(async (_request, { params }: IdRouteContext) =>
  getPersonDetail(personIdParamsSchema.parse(await params).id),
{ fallbackMessage: "Failed to fetch person", fallbackCode: "person_fetch_failed" });

export const PATCH = apiRoute(async (request, { params }: IdRouteContext) =>
  updatePerson(personIdParamsSchema.parse(await params).id, personPatchBodySchema.parse(await request.json())),
{ mutate: true, fallbackMessage: "Failed to update person", fallbackCode: "person_update_failed" });

export const DELETE = apiRoute(async (_request, { params }: IdRouteContext) =>
  archivePerson(personIdParamsSchema.parse(await params).id),
{ mutate: true, fallbackMessage: "Failed to archive person", fallbackCode: "person_archive_failed" });
