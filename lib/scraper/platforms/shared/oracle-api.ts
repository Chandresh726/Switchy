import { z } from "zod";

const NullableStringSchema = z.string().nullable().optional();
const OracleLocationSchema = z
  .object({ LocationName: NullableStringSchema })
  .passthrough();
const OracleLocationsSchema = z
  .array(OracleLocationSchema)
  .nullish()
  .transform((value) => value ?? undefined);
const OracleCommonHeaderFields = {
  Id: z.union([z.string(), z.number()]).transform(String),
  Title: z.string().min(1),
  PrimaryLocation: NullableStringSchema,
};
const OracleCommonMetadataFields = {
  WorkplaceType: NullableStringSchema,
  JobType: NullableStringSchema,
  JobFamily: NullableStringSchema,
  JobFunction: NullableStringSchema,
  Category: NullableStringSchema,
  Department: NullableStringSchema,
  Organization: NullableStringSchema,
  otherWorkLocations: OracleLocationsSchema,
  secondaryLocations: OracleLocationsSchema,
};
export const OracleListingSchema = z
  .object({
    ...OracleCommonHeaderFields,
    PrimaryLocationCountry: NullableStringSchema,
    PostedDate: NullableStringSchema,
    ...OracleCommonMetadataFields,
  })
  .passthrough();
export const OracleListingPayloadSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            Limit: z.number().int().positive(),
            Offset: z.number().int().nonnegative(),
            TotalJobsCount: z.number().int().nonnegative(),
            requisitionList: z.array(z.unknown()),
          })
          .passthrough()
      )
      .min(1),
  })
  .passthrough();
const OracleDetailSchema = z
  .object({
    ...OracleCommonHeaderFields,
    ExternalDescriptionStr: NullableStringSchema,
    ExternalResponsibilitiesStr: NullableStringSchema,
    ExternalQualificationsStr: NullableStringSchema,
    ShortDescriptionStr: NullableStringSchema,
    ...OracleCommonMetadataFields,
  })
  .passthrough();
export const OracleDetailPayloadSchema = z
  .object({ items: z.array(OracleDetailSchema) })
  .passthrough();

export type OracleListingRecord = z.infer<typeof OracleListingSchema>;
export type OracleDetailRecord = z.infer<typeof OracleDetailSchema>;

export function createOracleDetailUrl(origin: string, siteNumber: string, id: string): string {
  const endpoint = new URL(
    "/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails",
    origin
  );
  endpoint.searchParams.set("onlyData", "true");
  endpoint.searchParams.set("expand", "all");
  endpoint.searchParams.set("finder", `ById;Id="${id}",siteNumber=${siteNumber}`);
  return endpoint.toString();
}

export function extractOracleDescription(detail: OracleDetailRecord): string {
  if (detail.ExternalDescriptionStr?.trim()) return detail.ExternalDescriptionStr;
  return [
    detail.ShortDescriptionStr,
    detail.ExternalResponsibilitiesStr,
    detail.ExternalQualificationsStr,
  ]
    .filter((value): value is string => Boolean(value?.trim()))
    .join("\n\n");
}

