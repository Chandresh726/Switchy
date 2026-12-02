import { RECENT_JOB_WINDOW_MS } from "./recency";

export function isNewJob({
  discoveredAt,
  viewedAt,
  status,
  currentTime,
}: {
  discoveredAt: string | null;
  viewedAt: string | null;
  status: string;
  currentTime: number;
}): boolean {
  if (status !== "new" || viewedAt || !discoveredAt) {
    return false;
  }

  const discoveredTime = new Date(discoveredAt).getTime();
  if (Number.isNaN(discoveredTime)) {
    return false;
  }

  return currentTime - discoveredTime <= RECENT_JOB_WINDOW_MS;
}
