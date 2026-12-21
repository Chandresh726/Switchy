import { apiRoute, createApiRequestContext, ValidationError, type IdRouteContext } from "@/lib/api";
import { companyIdParamsSchema, companyPatchBodySchema, companyReplaceBodySchema } from "@/lib/api/contracts/companies";
import { deleteCompany, getCompany, patchCompany, replaceCompany } from "@/lib/application/companies-service";

async function parseCompanyId(context: IdRouteContext) {
  const parsed = companyIdParamsSchema.safeParse(await context.params);
  if (!parsed.success) throw new ValidationError("Invalid company id", "invalid_company_id");
  return parsed.data.id;
}

export const GET = apiRoute(async (_request, context: IdRouteContext) =>
  getCompany(await parseCompanyId(context)),
{ fallbackMessage: "Failed to fetch company", fallbackCode: "company_fetch_failed" });

export const PUT = apiRoute(async (request, context: IdRouteContext) =>
  replaceCompany(await parseCompanyId(context), companyReplaceBodySchema.parse(await request.json()), createApiRequestContext(request)),
{ mutate: true, fallbackMessage: "Failed to update company", fallbackCode: "company_update_failed" });

export const PATCH = apiRoute(async (request, context: IdRouteContext) =>
  patchCompany(await parseCompanyId(context), companyPatchBodySchema.parse(await request.json()), createApiRequestContext(request)),
{ mutate: true, fallbackMessage: "Failed to update company", fallbackCode: "company_update_failed" });

export const DELETE = apiRoute(async (_request, context: IdRouteContext) =>
  deleteCompany(await parseCompanyId(context)),
{ mutate: true, fallbackMessage: "Failed to delete company", fallbackCode: "company_delete_failed" });
