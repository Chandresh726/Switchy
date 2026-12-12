import { HttpError } from "@/lib/scraper/infrastructure/http-error";

import type { WorkdayListFetchStage } from "./payloads";

export class WorkdayListError extends Error {
  constructor(
    readonly stage: WorkdayListFetchStage,
    readonly offset: number,
    message: string,
    readonly status?: number,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = "WorkdayListError";
  }

  describe(): string {
    const statusSuffix = this.status !== undefined ? `, HTTP ${this.status}` : "";
    return `Failed to fetch Workday jobs list (stage=${this.stage}, offset=${this.offset}${statusSuffix}): ${this.message}`;
  }
}

/**
 * Raised when the browser fallback cannot issue an API request because the
 * page left the board origin or the in-page fetch was blocked. It extends
 * HttpError so the HTTP client does not retry it with backoff, and reports
 * itself as a challenge so callers stop instead of burning queue attempts.
 */
export class WorkdayBrowserTransportError extends HttpError {
  constructor(url: string, message: string) {
    super(502, message, url);
    this.name = "WorkdayBrowserTransportError";
  }

  override get isBrowserChallenge(): boolean {
    return true;
  }
}
