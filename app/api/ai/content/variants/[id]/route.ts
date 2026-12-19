import { AIContentVariantSignalSchema } from "@/lib/ai/contracts";
import { recordVariantSignal } from "@/lib/ai/writing/content-service";
import { apiRoute, NotFoundError, type IdRouteContext } from "@/lib/api";
import { numericIdParamsSchema } from "@/lib/api/contracts/matching";

export const PATCH = apiRoute(async (request, { params }: IdRouteContext) => {
  const { id: variantId } = numericIdParamsSchema.parse(await params);
  const { action, source } = AIContentVariantSignalSchema.parse(await request.json());
  const updated = await recordVariantSignal(
    variantId,
    action,
    source ?? (action === "copied" ? "copy" : action === "discarded" ? "discard" : "navigation")
  );
  if (!updated) throw new NotFoundError("Variant not found");
  return { success: true };
}, { mutate: true, fallbackMessage: "Failed to record writing signal", fallbackCode: "ai_content_signal_failed" });
