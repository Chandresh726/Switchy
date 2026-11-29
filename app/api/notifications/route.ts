import { NextResponse } from "next/server";

import { handleApiError } from "@/lib/api";
import { getNotificationHistory } from "@/lib/notifications/service";

export async function GET(request: Request) {
  try {
    return NextResponse.json(await getNotificationHistory());
  } catch (error) {
    return handleApiError(error, {
      request,
      fallbackMessage: "Failed to load recent alerts",
      fallbackCode: "notification_history_failed",
    });
  }
}
