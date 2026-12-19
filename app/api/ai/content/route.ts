import { AIContentPostBodySchema, AIContentQuerySchema } from "@/lib/ai/contracts";
import { clearAllGeneratedContent, generateContent, getContentByJobAndType } from "@/lib/ai/writing/content-service";
import { apiRoute } from "@/lib/api";

export const GET = apiRoute(async (request) => {
  const { searchParams } = new URL(request.url);
  const query = AIContentQuerySchema.parse({ jobId: searchParams.get("jobId"), type: searchParams.get("type") });
  const content = await getContentByJobAndType(query.jobId, query.type);
  return content ? { exists: true, content } : { exists: false, content: null };
}, { fallbackMessage: "Failed to get content", fallbackCode: "ai_content_get_failed" });

export const POST = apiRoute(async (request) => {
  const body = AIContentPostBodySchema.parse(await request.json());
  const content = await generateContent({
    jobId: body.jobId,
    type: body.type,
    userPrompt: body.userPrompt,
    parentVariantId: body.parentVariantId,
    signal: request.signal,
  });
  return { content, runId: content.history.at(-1)?.aiRunId ?? null };
}, { mutate: true, fallbackMessage: "Failed to generate content", fallbackCode: "ai_content_generate_failed" });

export const DELETE = apiRoute(() => clearAllGeneratedContent(), {
  mutate: true,
  fallbackMessage: "Failed to delete AI generated content",
  fallbackCode: "ai_content_delete_all_failed",
});
