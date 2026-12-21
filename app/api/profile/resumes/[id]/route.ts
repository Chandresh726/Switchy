import { apiRoute, type IdRouteContext } from "@/lib/api";
import { childIdParamsSchema } from "@/lib/api/contracts/profile";
import { deleteResume } from "@/lib/application/profile-resume-service";

export const DELETE = apiRoute(async (_request, { params }: IdRouteContext) =>
  deleteResume(childIdParamsSchema.parse(await params).id),
{ mutate: true, fallbackMessage: "Failed to delete resume", fallbackCode: "resume_delete_failed" });
