import { AIError } from "@/lib/ai/shared/errors";

const LOCAL_CLI_ERROR_KIND_KEY = "localCLIErrorKind";

type LocalCLIErrorKind = "incompatible" | "authentication";
type LocalCLIStatusFailure = "not_authenticated" | "incompatible" | "error";

interface LocalCLIErrorOptions {
  cause?: Error;
  context?: Record<string, unknown>;
}

function localCLIError(
  kind: LocalCLIErrorKind,
  message: string,
  options: LocalCLIErrorOptions = {}
): AIError {
  return new AIError({
    type: kind === "authentication" ? "missing_api_key" : "validation",
    message,
    retryable: false,
    cause: options.cause,
    context: {
      ...options.context,
      [LOCAL_CLI_ERROR_KIND_KEY]: kind,
    },
  });
}

export function localCLIIncompatibleError(
  message: string,
  options: LocalCLIErrorOptions = {}
): AIError {
  return localCLIError("incompatible", message, options);
}

export function localCLIAuthError(
  message: string,
  options: LocalCLIErrorOptions = {}
): AIError {
  return localCLIError("authentication", message, options);
}

function getLocalCLIErrorKind(
  error: unknown
): LocalCLIErrorKind | undefined {
  if (!(error instanceof AIError)) return undefined;
  const kind = error.context?.[LOCAL_CLI_ERROR_KIND_KEY];
  return kind === "incompatible" || kind === "authentication" ? kind : undefined;
}

/**
 * Maps a local CLI check failure to the persisted connection status. Structured
 * errors from the backends are trusted; plain errors only keep a narrow fallback
 * for messages that explicitly describe an incompatibility or auth failure.
 */
export function classifyLocalCLIStatusError(
  error: unknown
): LocalCLIStatusFailure {
  const kind = getLocalCLIErrorKind(error);
  if (kind === "authentication") return "not_authenticated";
  if (kind === "incompatible") return "incompatible";
  if (error instanceof AIError) {
    return error.type === "missing_api_key" ? "not_authenticated" : "error";
  }

  const message = error instanceof Error
    ? error.message.toLocaleLowerCase("en-US")
    : "";
  if (message.includes("unauthorized") || message.includes("authentication")) {
    return "not_authenticated";
  }
  if (
    message.includes("method not found") ||
    message.includes("protocol is incompatible") ||
    message.includes("parameters are incompatible")
  ) {
    return "incompatible";
  }
  return "error";
}
