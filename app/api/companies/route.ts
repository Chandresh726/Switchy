import { apiRoute } from "@/lib/api";
import { listCompanies } from "@/lib/application/companies-service";

export const GET = apiRoute(() => listCompanies(), {
  fallbackMessage: "Failed to fetch companies",
  fallbackCode: "companies_fetch_failed",
});
