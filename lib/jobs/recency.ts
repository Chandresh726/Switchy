export const RECENT_JOB_WINDOW_MS = 7 * 24 * 60 * 60 * 1_000;

export function isRecentListingUpdate(listingUpdatedAt: string | null, currentTime: number): boolean {
  if (!listingUpdatedAt) return false;
  const age = currentTime - Date.parse(listingUpdatedAt);
  return age >= 0 && age <= RECENT_JOB_WINDOW_MS;
}
