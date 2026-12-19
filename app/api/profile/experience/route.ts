import { apiRoute } from "@/lib/api";
import { experienceWriteBodySchema, profileIdQuerySchema } from "@/lib/api/contracts/profile";
import { createExperience, listExperience } from "@/lib/application/profile-service";

export const GET = apiRoute((request) =>
  listExperience(profileIdQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams)).profileId),
{ fallbackMessage: "Failed to fetch experience", fallbackCode: "experience_fetch_failed" });

export const POST = apiRoute(async (request) =>
  createExperience(experienceWriteBodySchema.parse(await request.json())),
{ mutate: true, fallbackMessage: "Failed to create experience", fallbackCode: "experience_create_failed" });
