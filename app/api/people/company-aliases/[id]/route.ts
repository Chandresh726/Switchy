import { apiRoute, type IdRouteContext } from "@/lib/api";
import { companyAliasDeleteQuerySchema, companyAliasPatchBodySchema, personIdParamsSchema } from "@/lib/api/contracts/people";
import { deleteCompanyAlias, remapCompanyAlias } from "@/lib/application/people-service";

export const PATCH = apiRoute(async (request, { params }: IdRouteContext) =>
  remapCompanyAlias(personIdParamsSchema.parse(await params).id, companyAliasPatchBodySchema.parse(await request.json())),
{ mutate: true, fallbackMessage: "Failed to remap company alias", fallbackCode: "company_alias_remap_failed" });

export const DELETE = apiRoute(async (request, { params }: IdRouteContext) =>
  deleteCompanyAlias(personIdParamsSchema.parse(await params).id, companyAliasDeleteQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams))),
{ mutate: true, fallbackMessage: "Failed to delete company alias", fallbackCode: "company_alias_delete_failed" });
