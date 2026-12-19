import { apiRoute, type IdRouteContext } from "@/lib/api";
import { childIdParamsSchema, educationUpdateBodySchema } from "@/lib/api/contracts/profile";
import { deleteEducation, updateEducation } from "@/lib/application/profile-service";

export const PATCH = apiRoute(async (request, { params }: IdRouteContext) =>
  updateEducation(childIdParamsSchema.parse(await params).id, educationUpdateBodySchema.parse(await request.json())),
{ mutate: true, fallbackMessage: "Failed to update education", fallbackCode: "education_update_failed" });

export const DELETE = apiRoute(async (_request, { params }: IdRouteContext) =>
  deleteEducation(childIdParamsSchema.parse(await params).id),
{ mutate: true, fallbackMessage: "Failed to delete education", fallbackCode: "education_delete_failed" });
