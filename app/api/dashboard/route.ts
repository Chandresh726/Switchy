import { NextResponse } from "next/server";

import { apiRoute, createApiRequestContext } from "@/lib/api";
import { getDashboard } from "@/lib/application/dashboard-service";
import { NO_STORE_HEADERS } from "@/lib/utils/api-headers";

export const GET = apiRoute(
  async (request: Request) =>
    NextResponse.json(await getDashboard(createApiRequestContext(request)), { headers: NO_STORE_HEADERS }),
  {
    timed: true,
    fallbackMessage: "Failed to fetch dashboard",
    fallbackCode: "dashboard_fetch_failed",
  }
);
