import { NextRequest } from "next/server";

const AUTHENTICATED_HEADERS = {
  origin: "http://localhost",
  "x-switchy-request": "true",
} as const;

interface AuthenticatedRequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

export function createAuthenticatedRequest(
  pathOrUrl: string,
  options: AuthenticatedRequestOptions = {}
): NextRequest {
  const url = pathOrUrl.startsWith("http")
    ? pathOrUrl
    : `http://localhost${pathOrUrl}`;
  const hasBody = options.body !== undefined;
  return new NextRequest(url, {
    method: options.method ?? (hasBody ? "POST" : "GET"),
    headers: {
      ...AUTHENTICATED_HEADERS,
      ...(hasBody ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
    ...(hasBody ? { body: JSON.stringify(options.body) } : {}),
  });
}
