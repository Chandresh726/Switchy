import { NextResponse } from "next/server";

import { apiRoute, type IdRouteContext } from "@/lib/api";
import { numericIdParamsSchema } from "@/lib/api/contracts/matching";
import { downloadResume } from "@/lib/application/profile-resume-service";

export const GET = apiRoute(async (_request, { params }: IdRouteContext) => {
  const file = await downloadResume(numericIdParamsSchema.parse(await params).id);
  return new NextResponse(file.body, { headers: file.headers });
}, { fallbackMessage: "Failed to download resume", fallbackCode: "resume_download_failed" });
