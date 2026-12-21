import { apiRoute } from "@/lib/api";
import { matchCompanyIdsBodySchema } from "@/lib/api/contracts/matching";
import { queueCompaniesMatch } from "@/lib/application/companies-service";

export const POST = apiRoute(async (request) =>
  queueCompaniesMatch(matchCompanyIdsBodySchema.parse(await request.json()).companyIds),
{ mutate: true, status: 202, fallbackMessage: "Failed to queue company matches", fallbackCode: "companies_match_failed" });
