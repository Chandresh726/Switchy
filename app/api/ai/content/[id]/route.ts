import { AIContentPatchBodySchema } from "@/lib/ai/contracts";
import { deleteGeneratedContent, saveManualVariant } from "@/lib/ai/writing/content-service";
import { apiRoute, NotFoundError, type IdRouteContext } from "@/lib/api";
import { numericIdParamsSchema } from "@/lib/api/contracts/matching";

export const PATCH = apiRoute(async (request, { params }: IdRouteContext) => {
  const { id: contentId } = numericIdParamsSchema.parse(await params);
  const body = AIContentPatchBodySchema.parse(await request.json());
  const content = await saveManualVariant({
    contentId,
    content: body.content,
    userPrompt: body.userPrompt,
    parentVariantId: body.parentVariantId,
  });
  if (!content) throw new NotFoundError("Content not found");
  return { content };
}, { mutate: true, fallbackMessage: "Failed to save content", fallbackCode: "ai_content_patch_failed" });

export const DELETE = apiRoute(async (_request, { params }: IdRouteContext) => {
  if (!(await deleteGeneratedContent(numericIdParamsSchema.parse(await params).id))) {
    throw new NotFoundError("Content not found", "ai_content_not_found");
  }
  return { success: true };
}, { mutate: true, fallbackMessage: "Failed to delete content", fallbackCode: "ai_content_delete_failed" });
