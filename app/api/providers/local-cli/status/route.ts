import { getLocalCLIStatus } from "@/lib/ai/local-cli/service";
import { apiRoute } from "@/lib/api";
import { localCLIStatusQuerySchema } from "@/lib/api/contracts/providers";

export const GET = apiRoute((request) =>
  getLocalCLIStatus(localCLIStatusQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams)).provider),
{ fallbackMessage: "Failed to check local CLI", fallbackCode: "provider_validation_failed" });
