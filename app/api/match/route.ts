import { MatchRouteBodySchema } from "@/lib/ai/contracts";
import { queueMatchWork } from "@/lib/ai/work-items";
import { apiRoute } from "@/lib/api";

export const POST = apiRoute(async (request) => {
  const body = MatchRouteBodySchema.parse(await request.json());
  const jobIds = "jobId" in body ? [body.jobId] : body.jobIds;
  return queueMatchWork({ jobIds, triggerSource: "manual" });
}, { mutate: true, status: 202, fallbackMessage: "Failed to queue match", fallbackCode: "match_failed" });
