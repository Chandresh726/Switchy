import { apiRoute } from "@/lib/api";
import { resumeSectionApplyBodySchema, resumeSectionApplyResponseSchema } from "@/lib/api/contracts/profile";
import { applyResumeSection } from "@/lib/application/profile-service";

export const POST = apiRoute(async (request) =>
  resumeSectionApplyResponseSchema.parse(await applyResumeSection(resumeSectionApplyBodySchema.parse(await request.json()))),
{ mutate: true, fallbackMessage: "Failed to apply resume changes", fallbackCode: "resume_changes_apply_failed" });
