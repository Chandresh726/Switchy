import { apiRoute } from "@/lib/api";
import { educationCreateBodySchema, profileIdQuerySchema } from "@/lib/api/contracts/profile";
import { createEducation, listEducation } from "@/lib/application/profile-service";

export const GET = apiRoute((request) =>
  listEducation(profileIdQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams)).profileId),
{ fallbackMessage: "Failed to fetch education", fallbackCode: "education_fetch_failed" });

export const POST = apiRoute(async (request) =>
  createEducation(educationCreateBodySchema.parse(await request.json())),
{ mutate: true, fallbackMessage: "Failed to create education", fallbackCode: "education_create_failed" });
