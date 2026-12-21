import { ProviderRouteParamsSchema } from "@/lib/ai/contracts";
import { getProviderModels } from "@/lib/ai/providers/catalog/service";
import { apiRoute, type IdRouteContext } from "@/lib/api";
import { providerModelsQuerySchema } from "@/lib/api/contracts/providers";

export const GET = apiRoute(async (request, { params }: IdRouteContext) => {
  const { id } = ProviderRouteParamsSchema.parse(await params);
  const { refresh } = providerModelsQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams));
  const forceRefresh = refresh === "1" || refresh === "true";
  return getProviderModels(id, { forceRefresh, preferCache: !forceRefresh });
}, { fallbackMessage: "Failed to fetch provider models", fallbackCode: "provider_models_fetch_failed" });
