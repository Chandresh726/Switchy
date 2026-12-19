import { ProviderRouteParamsSchema } from "@/lib/ai/contracts";
import { deleteProvider, requireProviderById, toProviderPublic, updateProvider } from "@/lib/ai/providers/provider-service";
import { apiRoute, type IdRouteContext } from "@/lib/api";
import { providerPatchBodySchema } from "@/lib/api/contracts/providers";

export const GET = apiRoute(async (_request, { params }: IdRouteContext) => {
  const provider = await requireProviderById(ProviderRouteParamsSchema.parse(await params).id);
  return {
    ...toProviderPublic(provider),
    status: provider.provider === "custom" || provider.apiKey ? "connected" : "missing_api_key",
  };
}, { fallbackMessage: "Failed to fetch provider", fallbackCode: "provider_fetch_failed" });

export const PATCH = apiRoute(async (request, { params }: IdRouteContext) => {
  await updateProvider(ProviderRouteParamsSchema.parse(await params).id, providerPatchBodySchema.parse(await request.json()));
  return { success: true };
}, { mutate: true, fallbackMessage: "Failed to update provider", fallbackCode: "provider_update_failed" });

export const DELETE = apiRoute(async (_request, { params }: IdRouteContext) => {
  const deletion = await deleteProvider(ProviderRouteParamsSchema.parse(await params).id);
  return { success: true, ...deletion };
}, { mutate: true, fallbackMessage: "Failed to delete provider", fallbackCode: "provider_delete_failed" });
