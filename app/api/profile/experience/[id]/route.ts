import { apiRoute, type IdRouteContext } from "@/lib/api";
import { childIdParamsSchema, experienceUpdateBodySchema } from "@/lib/api/contracts/profile";
import { deleteExperience, updateExperience } from "@/lib/application/profile-service";

export const PATCH = apiRoute(async (request, { params }: IdRouteContext) =>
  updateExperience(childIdParamsSchema.parse(await params).id, experienceUpdateBodySchema.parse(await request.json())),
{ mutate: true, fallbackMessage: "Failed to update experience", fallbackCode: "experience_update_failed" });

export const DELETE = apiRoute(async (_request, { params }: IdRouteContext) =>
  deleteExperience(childIdParamsSchema.parse(await params).id),
{ mutate: true, fallbackMessage: "Failed to delete experience", fallbackCode: "experience_delete_failed" });
