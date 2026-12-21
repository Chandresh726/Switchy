import { z } from "zod";

import { numericIdParamsSchema } from "./common";
import { companyIdsBodySchema } from "./companies";

export const matchCompanyIdsBodySchema = companyIdsBodySchema;
export { numericIdParamsSchema };
export const queuedMatchCommandResponseSchema = z.object({
  sessionId: z.string(),
  total: z.number().int().nonnegative(),
}).passthrough();
