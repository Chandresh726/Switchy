import { apiRoute } from "@/lib/api";
import { personSourceParamsSchema } from "@/lib/api/contracts/people";
import { splitPersonSource } from "@/lib/application/people-service";

type RouteContext = { params: Promise<{ id: string; sourceRecordId: string }> };

export const POST = apiRoute(async (_request, { params }: RouteContext) => {
  const { id, sourceRecordId } = personSourceParamsSchema.parse(await params);
  return splitPersonSource(id, sourceRecordId);
}, { mutate: true, fallbackMessage: "Failed to split person source", fallbackCode: "person_source_split_failed" });
