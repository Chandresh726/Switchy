import { apiRoute } from "@/lib/api";
import { manualPersonBodySchema, peopleListQuerySchema } from "@/lib/api/contracts/people";
import { createPerson, listPeople } from "@/lib/application/people-service";

export const GET = apiRoute((request) => {
  const query = peopleListQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams));
  return listPeople(query);
}, {
  timed: true,
  fallbackMessage: "Failed to fetch people",
  fallbackCode: "people_fetch_failed",
});

export const POST = apiRoute(async (request) => {
  const input = manualPersonBodySchema.parse(await request.json());
  return createPerson(input);
}, {
  mutate: true,
  fallbackMessage: "Failed to create person",
  fallbackCode: "person_create_failed",
});
