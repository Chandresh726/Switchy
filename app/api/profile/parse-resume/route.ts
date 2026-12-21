import { apiRoute } from "@/lib/api";
import { resumeUploadFormSchema, resumeUploadResponseSchema } from "@/lib/api/contracts/profile";
import { uploadResume } from "@/lib/application/profile-resume-service";

export const POST = apiRoute(async (request) => {
  const formData = await request.formData();
  const { file, autofill } = resumeUploadFormSchema.parse({
    file: formData.get("file"), autofill: formData.get("autofill") ?? undefined,
  });
  return resumeUploadResponseSchema.parse(await uploadResume(file, autofill, request.signal));
}, { mutate: true, fallbackMessage: "Failed to parse resume", fallbackCode: "resume_parse_failed" });
