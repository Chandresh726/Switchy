import { apiRoute, type IdRouteContext } from "@/lib/api";
import { childIdParamsSchema, skillUpdateBodySchema } from "@/lib/api/contracts/profile";
import { deleteSkill, updateSkill } from "@/lib/application/profile-service";

export const PATCH = apiRoute(async (request, { params }: IdRouteContext) =>
  updateSkill(childIdParamsSchema.parse(await params).id, skillUpdateBodySchema.parse(await request.json())),
{ mutate: true, fallbackMessage: "Failed to update skill", fallbackCode: "skill_update_failed" });

export const DELETE = apiRoute(async (_request, { params }: IdRouteContext) =>
  deleteSkill(childIdParamsSchema.parse(await params).id),
{ mutate: true, fallbackMessage: "Failed to delete skill", fallbackCode: "skill_delete_failed" });
