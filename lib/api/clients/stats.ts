import { dashboardResponseSchema } from "@/lib/api/contracts/stats";

import { apiGet } from "../client";

export const getDashboard = (signal?: AbortSignal) => apiGet("/api/dashboard", dashboardResponseSchema, "Failed to fetch dashboard", signal);
