import { apiRoute } from "@/lib/api";
import { profileIdQuerySchema, skillCreateBodySchema } from "@/lib/api/contracts/profile";
import { createSkill, listSkills } from "@/lib/application/profile-service";

export const GET = apiRoute((request) =>
  listSkills(profileIdQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams)).profileId),
{ fallbackMessage: "Failed to fetch skills", fallbackCode: "skills_fetch_failed" });

export const POST = apiRoute(async (request) =>
  createSkill(skillCreateBodySchema.parse(await request.json())),
{ mutate: true, fallbackMessage: "Failed to create skill", fallbackCode: "skill_create_failed" });
