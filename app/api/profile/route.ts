import { apiRoute } from "@/lib/api";
import { profileWriteBodySchema } from "@/lib/api/contracts/profile";
import { getProfile, saveProfile } from "@/lib/application/profile-service";

export const GET = apiRoute(() => getProfile(), {
  fallbackMessage: "Failed to fetch profile",
  fallbackCode: "profile_fetch_failed",
});

export const POST = apiRoute(async (request) =>
  saveProfile(profileWriteBodySchema.parse(await request.json())),
{ mutate: true, fallbackMessage: "Failed to save profile", fallbackCode: "profile_save_failed" });
