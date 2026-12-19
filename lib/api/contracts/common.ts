import { z } from "zod";

export interface ApiRequestContext {
  requestId: string;
}

export interface ApiErrorEnvelope {
  error: string;
  code: string;
  details?: unknown;
  requestId: string;
}

export const apiErrorEnvelopeSchema = z.object({
  error: z.string().min(1),
  code: z.string().min(1),
  details: z.unknown().optional(),
  requestId: z.string().min(1),
});

export const positiveIntegerIdSchema = z.coerce.number().int().positive();
export const numericIdParamsSchema = z.object({ id: positiveIntegerIdSchema });
export const stringIdParamsSchema = z.object({ id: z.string().trim().min(1).max(200) });
export const nullableIsoDateSchema = z.iso.datetime().nullable();
export const booleanStringSchema = z.enum(["true", "false"]);
export const successSchema = z.object({ success: z.boolean() });
export const paginationOffsetSchema = z.coerce.number().int().nonnegative().max(1_000_000).default(0);
export const paginationLimitSchema = (max: number, defaultValue: number) =>
  z.coerce.number().int().positive().max(max).default(defaultValue);
export const paginationQuerySchema = (max: number, defaultValue: number) =>
  z.object({ limit: paginationLimitSchema(max, defaultValue), offset: paginationOffsetSchema });
export const paginationResponseSchema = z.object({
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  hasMore: z.boolean(),
});
