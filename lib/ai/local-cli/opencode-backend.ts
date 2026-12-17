import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

import type {
  ModelInfo as OpenCodeModel,
  OpenCodeClient,
  SessionMessageAssistant,
  V2Event as OpenCodeEvent,
} from "@opencode/client";

import {
  CLI_IDLE_SHUTDOWN_MS,
  OPENCODE_CATALOG_RETRY_INTERVAL_MS,
  OPENCODE_CATALOG_SETTLE_TIMEOUT_MS,
} from "@/lib/ai/local-cli/constants";
import type {
  AIGenerationBackend,
  BackendResult,
  BackendStreamingInput,
  BackendStructuredInput,
  BackendTextInput,
} from "@/lib/ai/runtime/backend";
import type { ProviderModelDefinition } from "@/lib/ai/providers/catalog/service";
import {
  createEffortReasoningControl,
  withReasoningControl,
} from "@/lib/ai/providers/reasoning-controls";
import { isReasoningEffort } from "@/lib/ai/providers/types";
import { AIError, AIRateLimitError, parseRetryAfterHeaders } from "@/lib/ai/shared/errors";

import { localCLIAuthError, localCLIIncompatibleError } from "./errors";
import { spawnLocalCLI, terminateLocalCLI } from "./spawn";

const DENY_ALL_PERMISSIONS = [
  { action: "*", resource: "*", effect: "deny" as const },
];

type OpenCodeClientModule = typeof import("@opencode/client");
export type OpenCodeClientLoader = () => Promise<OpenCodeClientModule>;
interface OpenCodeModelListOptions {
  expectedModelId?: string;
}

let clientModulePromise: Promise<OpenCodeClientModule> | undefined;

function loadOpenCodeClient(): Promise<OpenCodeClientModule> {
  clientModulePromise ??= import("@opencode/client");
  return clientModulePromise;
}

async function reservePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function parseModelId(modelId: string): { providerID: string; modelID: string } {
  const separator = modelId.indexOf("/");
  if (separator <= 0 || separator === modelId.length - 1) {
    throw new AIError({
      type: "invalid_model",
      message: `OpenCode model "${modelId}" is invalid`,
    });
  }
  return { providerID: modelId.slice(0, separator), modelID: modelId.slice(separator + 1) };
}

function isUsableTextModel(model: OpenCodeModel): boolean {
  return model.enabled
    && model.status !== "deprecated"
    && model.capabilities.input.includes("text")
    && model.capabilities.output.includes("text");
}

function hasOpenCodeErrorTag(error: unknown, tag: string): boolean {
  return Boolean(error && typeof error === "object" && "_tag" in error
    && (error as { _tag?: unknown })._tag === tag);
}

function getOpenCodeClientErrorReason(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("reason" in error)) return undefined;
  const reason = (error as { reason?: unknown }).reason;
  return typeof reason === "string" ? reason : undefined;
}

const TRANSIENT_OPENCODE_BOOT_STATUSES = new Set([502, 503, 504]);

function getOpenCodeUnexpectedStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const cause = "cause" in error ? (error as { cause?: unknown }).cause : undefined;
  if (cause && typeof cause === "object" && "status" in cause) {
    const status = (cause as { status?: unknown }).status;
    if (typeof status === "number" && Number.isFinite(status)) return status;
  }
  const detail = "detail" in error ? (error as { detail?: unknown }).detail : undefined;
  if (typeof detail === "number" && Number.isFinite(detail)) return detail;
  if (typeof detail === "string" && /^\d{3}$/.test(detail.trim())) {
    return Number(detail.trim());
  }
  const message = error instanceof Error ? error.message : "";
  const match = message.match(/\b(\d{3})\b/);
  return match ? Number(match[1]) : undefined;
}

function isTransientOpenCodeBootStatus(status: number | undefined): boolean {
  return status !== undefined && TRANSIENT_OPENCODE_BOOT_STATUSES.has(status);
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("OpenCode execution cancelled", "AbortError");
}

async function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", onAbort);
    });
  });
}

function mapOpenCodeError(error: unknown): AIError {
  const record = error && typeof error === "object"
    ? error as { name?: unknown; type?: unknown; message?: unknown; status?: unknown; data?: unknown }
    : {};
  const data = record.data && typeof record.data === "object"
    ? record.data as Record<string, unknown>
    : {};
  const errorMessage = typeof record.message === "string"
    ? record.message
    : typeof data.message === "string" ? data.message : "";
  if (/free tier can only be used from within opencode/i.test(errorMessage)) {
    return new AIError({
      type: "provider_restricted",
      message: "OpenCode free-tier models cannot be used by external integrations",
      retryable: false,
    });
  }
  if (hasOpenCodeErrorTag(error, "UnauthorizedError")) {
    return localCLIAuthError("OpenCode authentication is unavailable", {
      cause: error instanceof Error ? error : undefined,
    });
  }
  if (hasOpenCodeErrorTag(error, "ProviderNotFoundError")) {
    return new AIError({
      type: "invalid_model",
      message: "The configured OpenCode model is unavailable",
      retryable: false,
    });
  }
  if (hasOpenCodeErrorTag(error, "ServiceUnavailableError")) {
    return new AIError({
      type: "network",
      message: "OpenCode provider service is unavailable",
      retryable: true,
    });
  }
  const clientErrorReason = getOpenCodeClientErrorReason(error);
  if (clientErrorReason) {
    return new AIError({
      type: "network",
      message: "OpenCode CLI protocol request failed",
      retryable: clientErrorReason === "Transport",
      cause: error instanceof Error ? error : undefined,
    });
  }

  const name = typeof record.name === "string"
    ? record.name
    : typeof record.type === "string" ? record.type : "UnknownError";
  const statusCode = typeof record.status === "number"
    ? record.status
    : typeof data.statusCode === "number" ? data.statusCode : undefined;

  if (/auth|credential|unauthorized/i.test(name) || statusCode === 401 || statusCode === 403) {
    return localCLIAuthError("OpenCode authentication is unavailable for the configured model", {
      cause: error instanceof Error ? error : undefined,
    });
  }
  if (statusCode === 429 || /rate.?limit/i.test(name)) {
    const headers = data.responseHeaders && typeof data.responseHeaders === "object"
      ? Object.fromEntries(Object.entries(data.responseHeaders).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
      : undefined;
    return new AIRateLimitError("OpenCode provider rate limit was reached", undefined,
      parseRetryAfterHeaders(headers) ?? (typeof data.retryAfterMs === "number" ? data.retryAfterMs : undefined),
      /account[ -]wide|account (?:usage|quota|limit).*(?:exceeded|exhausted|reached)|insufficient[_ ]quota/i.test(errorMessage)
        ? "account" : undefined);
  }
  if (/invalid.?model|model.?not.?found/i.test(name)) {
    return new AIError({
      type: "invalid_model",
      message: "The configured OpenCode model is unavailable",
      retryable: false,
    });
  }
  if (name === "APIError") {
    return new AIError({
      type: "generation_failed",
      message: "OpenCode provider request failed",
      retryable: data.isRetryable === true,
    });
  }
  if (/abort|interrupt/i.test(name)) {
    return new AIError({
      type: "generation_failed",
      message: "OpenCode generation was aborted",
      retryable: true,
    });
  }
  if (/structured.?output/i.test(name)) {
    return new AIError({
      type: "no_object",
      message: "OpenCode returned invalid structured output",
      retryable: false,
    });
  }
  if (/length|context.?overflow/i.test(name)) {
    return new AIError({
      type: "generation_failed",
      message: "OpenCode could not complete the response within the model limits",
      retryable: false,
    });
  }
  if (/content.?filter/i.test(name)) {
    return new AIError({
      type: "generation_failed",
      message: "OpenCode could not generate this response",
      retryable: false,
    });
  }
  return new AIError({
    type: "generation_failed",
    message: "OpenCode generation failed",
    retryable: false,
  });
}

async function waitForEventSubscription(
  ready: Promise<void>,
  signal: AbortSignal
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AIError({
      type: "network",
      message: "OpenCode event stream did not become ready",
      retryable: true,
    })), 5_000);
  });
  try {
    await raceWithSignal(Promise.race([ready, timeout]), signal);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class OpenCodeCLIBackend implements AIGenerationBackend {
  private process: ChildProcess | null = null;
  private client: OpenCodeClient | null = null;
  private startPromise: Promise<OpenCodeClient> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private version?: string;
  private readonly reasoningEffortsByModel = new Map<string, string[]>();
  private authenticatedProviderIds = new Set<string>();
  private activeOperations = 0;
  private retireWhenIdle = false;

  constructor(
    private readonly executable: string,
    private readonly loadClient: OpenCodeClientLoader = loadOpenCodeClient,
    private readonly idleShutdownMs = CLI_IDLE_SHUTDOWN_MS,
    private readonly startupTimeoutMs = 10_000
  ) {}

  retire(): void {
    this.retireWhenIdle = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    if (this.activeOperations === 0) this.stopProcess();
  }

  async listModels(
    options: OpenCodeModelListOptions = {}
  ): Promise<ProviderModelDefinition[]> {
    this.beginOperation();
    try {
      const client = await this.start();
      const deadline = Date.now() + OPENCODE_CATALOG_SETTLE_TIMEOUT_MS;

      while (true) {
        // OpenCode v2 can report a healthy server and successful catalog reads
        // before catalog-producing integrations finish starting. Read the
        // default first, then retry incomplete snapshots within a short bound.
        const defaultModel = await client.model.default(
          undefined,
          { signal: AbortSignal.timeout(10_000) }
        );
        const [catalog, providerCatalog, integrations] = await Promise.all([
          client.model.list(undefined, { signal: AbortSignal.timeout(10_000) }),
          client.provider.list(undefined, { signal: AbortSignal.timeout(10_000) }),
          client.integration.list(undefined, { signal: AbortSignal.timeout(10_000) }),
        ]);
        const providerNames = new Map(
          providerCatalog.data.map((provider) => [provider.id, provider.name])
        );
        const providerIntegrationIds = new Set(
          providerCatalog.data.map((provider) => provider.integrationID ?? provider.id)
        );
        const providerIntegrations = integrations.data.filter((integration) =>
          providerIntegrationIds.has(integration.id)
        );
        const models = catalog.data.filter(isUsableTextModel);
        this.authenticatedProviderIds = new Set(
          providerIntegrations
            .filter((integration) => integration.connections.length > 0)
            .map((integration) => integration.id)
        );

        const definitions = models.map((model) => {
          const reasoningControl = createEffortReasoningControl(
            model.variants
              .map(({ id }) => id)
              .filter(isReasoningEffort)
              .map((value) => ({ value }))
          );
          const variants = reasoningControl.kind === "effort"
            ? reasoningControl.options.map(({ value }) => value)
            : [];
          const modelId = `${model.providerID}/${model.modelID}`;
          this.reasoningEffortsByModel.set(modelId, variants);
          return withReasoningControl({
            modelId,
            label: model.name || model.modelID,
            description: model.family ?? "",
            group: `OpenCode · ${providerNames.get(model.providerID) ?? model.providerID}`,
            upstreamProvider: model.providerID,
            isDefault: defaultModel.data?.providerID === model.providerID
              && defaultModel.data.modelID === model.modelID,
          }, reasoningControl);
        });
        const expectedModelAvailable = !options.expectedModelId
          || definitions.some((model) => model.modelId === options.expectedModelId);
        const authenticationSettledWithoutModels = definitions.length === 0
          && providerCatalog.data.length > 0
          && providerIntegrations.length === providerIntegrationIds.size
          && this.authenticatedProviderIds.size === 0;
        if ((definitions.length > 0 && expectedModelAvailable)
            || authenticationSettledWithoutModels
            || Date.now() >= deadline) {
          return definitions;
        }

        await new Promise((resolve) => setTimeout(
          resolve,
          OPENCODE_CATALOG_RETRY_INTERVAL_MS
        ));
      }
    } catch (error) {
      throw mapOpenCodeError(error);
    } finally {
      this.endOperation();
    }
  }

  setModelReasoningEfforts(modelId: string, efforts: string[]): void {
    this.reasoningEffortsByModel.set(modelId, [...efforts]);
  }

  hasAuthenticatedProviders(): boolean {
    return this.authenticatedProviderIds.size > 0;
  }

  async getVersion(): Promise<string | undefined> {
    this.beginOperation();
    try {
      await this.start();
      return this.version;
    } finally {
      this.endOperation();
    }
  }

  async generateText(input: BackendTextInput): Promise<BackendResult<string>> {
    const result = await this.runSession(input);
    if (typeof result.output !== "string") {
      throw new AIError({ type: "generation_failed", message: "OpenCode returned invalid text output" });
    }
    return { ...result, output: result.output };
  }

  async streamText(input: BackendStreamingInput): Promise<BackendResult<string>> {
    const result = await this.runSession(input, input.onDelta);
    if (typeof result.output !== "string") {
      throw new AIError({ type: "generation_failed", message: "OpenCode returned invalid text output" });
    }
    return { ...result, output: result.output };
  }

  async generateStructured<T>(
    input: BackendStructuredInput<T>
  ): Promise<BackendResult<T>> {
    const result = await this.runSession({
      ...input,
      instructions: `${input.instructions}\n\nJSON SCHEMA:\n${JSON.stringify(input.jsonSchema)}`,
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.output);
    } catch (error) {
      throw new AIError({
        type: "json_parse",
        message: "OpenCode returned malformed JSON",
        cause: error instanceof Error ? error : undefined,
      });
    }
    return { ...result, output: input.validate(parsed) };
  }

  private async runSession(
    input: BackendTextInput,
    onDelta?: (delta: string) => void | Promise<void>
  ): Promise<BackendResult<string>> {
    input.signal.throwIfAborted();
    if (input.maxOutputTokens !== undefined) {
      throw new AIError({
        type: "validation",
        message: "OpenCode does not expose an enforceable per-session output-token limit",
        retryable: false,
      });
    }
    if (parseModelId(input.modelId).providerID === "opencode") {
      return this.runOfficialCLI(input, onDelta);
    }
    this.beginOperation();
    let client: OpenCodeClient;
    let directory: string;
    try {
      client = await raceWithSignal(this.start(), input.signal);
      directory = await mkdtemp(path.join(tmpdir(), "switchy-opencode-"));
    } catch (error) {
      this.endOperation();
      throw error;
    }
    let sessionID: string | undefined;
    let subscription: AsyncIterable<OpenCodeEvent> | undefined;
    let subscriptionIterator: AsyncIterator<OpenCodeEvent> | undefined;
    const eventController = new AbortController();
    let eventPump: Promise<void> | undefined;
    let removeAbortListener: (() => void) | undefined;

    try {
      const model = parseModelId(input.modelId);
      const knownReasoningEfforts = this.reasoningEffortsByModel.get(input.modelId);
      if (input.reasoningEffort && knownReasoningEfforts && knownReasoningEfforts.length > 0
          && !knownReasoningEfforts.includes(input.reasoningEffort)) {
        throw new AIError({
          type: "reasoning_not_supported",
          message: "The selected reasoning effort is unavailable for this OpenCode model",
          retryable: false,
        });
      }
      const variant = input.reasoningEffort
        && knownReasoningEfforts?.includes(input.reasoningEffort)
        ? input.reasoningEffort
        : undefined;
      try {
        const created = await client.session.create(
          {
            title: "Switchy AI execution",
            agent: "switchy",
            model: {
              id: model.modelID,
              providerID: model.providerID,
              variant,
            },
            location: { directory },
            permissions: DENY_ALL_PERMISSIONS,
          },
          { signal: input.signal }
        );
        sessionID = created.id;

        await client.session.instructions.entry.put(
          { sessionID, key: "switchy", value: input.instructions },
          { signal: input.signal }
        );
      } catch (error) {
        if (input.signal.aborted) input.signal.throwIfAborted();
        throw error;
      }

      const onAbort = () => {
        if (sessionID) void client.session.interrupt(
          { sessionID },
          { signal: AbortSignal.timeout(2_000) }
        ).catch(() => undefined);
      };
      input.signal.addEventListener("abort", onAbort, { once: true });
      removeAbortListener = () => input.signal.removeEventListener("abort", onAbort);
      if (input.signal.aborted) onAbort();

      subscription = client.event.subscribe({
        signal: AbortSignal.any([eventController.signal, input.signal]),
      });
      subscriptionIterator = subscription[Symbol.asyncIterator]();
      let streamedOutput = "";
      let eventError: Error | undefined;
      let markReady!: () => void;
      let rejectReady!: (error: Error) => void;
      let completeSession!: () => void;
      const subscriptionReady = new Promise<void>((resolve, reject) => {
        markReady = resolve;
        rejectReady = reject;
      });
      let terminalEventReceived = false;
      const sessionCompleted = new Promise<void>((resolve) => {
        completeSession = resolve;
      });
      let deltaDelivery = Promise.resolve();
      eventPump = (async () => {
        while (true) {
          const next = await subscriptionIterator!.next();
          if (next.done) break;
          const event = next.value;
          if (event.type === "server.connected") {
            markReady();
            continue;
          }
          if (event.type === "session.text.delta") {
            if (event.data.sessionID !== sessionID) continue;
            streamedOutput += event.data.delta;
            deltaDelivery = deltaDelivery.then(() => onDelta?.(event.data.delta));
          }
          if (event.type === "session.execution.failed") {
            if (event.data.sessionID !== sessionID) continue;
            eventError = mapOpenCodeError(event.data.error);
            terminalEventReceived = true;
            completeSession();
          }
          if (event.type === "session.execution.interrupted") {
            if (event.data.sessionID !== sessionID) continue;
            eventError = new AIError({
              type: "generation_failed",
              message: "OpenCode generation was interrupted",
              retryable: true,
            });
            terminalEventReceived = true;
            completeSession();
          }
          if (event.type === "session.execution.succeeded") {
            if (event.data.sessionID !== sessionID) continue;
            terminalEventReceived = true;
            completeSession();
          }
        }
        if (!terminalEventReceived && !input.signal.aborted && !eventController.signal.aborted) {
          eventError = new AIError({
            type: "network",
            message: "OpenCode event stream ended before session completion",
          });
          completeSession();
        }
      })().catch((error) => {
        if (!input.signal.aborted && !eventController.signal.aborted) {
          eventError = mapOpenCodeError(error);
          rejectReady(eventError);
          completeSession();
        }
      });

      try {
        await waitForEventSubscription(subscriptionReady, input.signal);
        await client.session.prompt(
          { sessionID, text: input.prompt },
          { signal: input.signal }
        );
        input.signal.throwIfAborted();

        await raceWithSignal(sessionCompleted, input.signal);
        await raceWithSignal(deltaDelivery, input.signal);
        if (eventError) throw eventError;

        const context = await client.session.context(
          { sessionID },
          { signal: input.signal }
        );
        const response = context.findLast(
          (message): message is SessionMessageAssistant => message.type === "assistant"
        );
        if (!response) {
          throw new AIError({
            type: "generation_failed",
            message: "OpenCode completed without an assistant response",
          });
        }
        if (response.error) throw mapOpenCodeError(response.error);

        const output = response.content
          .filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
          .map((part) => part.text)
          .join("") || streamedOutput;
        const tokens = response.tokens;
        const outputTokens = tokens ? tokens.output + tokens.reasoning : undefined;

        return {
          output,
          usage: {
            inputTokens: tokens?.input,
            inputNoCacheTokens: tokens
              ? Math.max(0, tokens.input - tokens.cache.read)
              : undefined,
            inputCacheReadTokens: tokens?.cache.read,
            inputCacheWriteTokens: tokens?.cache.write,
            outputTokens,
            outputTextTokens: tokens?.output,
            outputReasoningTokens: tokens?.reasoning,
            totalTokens: tokens
              ? tokens.input + tokens.output + tokens.reasoning
              : undefined,
          },
          finishReason: response.finish,
          providerRequestId: sessionID,
          warningCodes: [],
        };
      } catch (error) {
        if (input.signal.aborted) input.signal.throwIfAborted();
        if (error instanceof AIError) throw error;
        throw mapOpenCodeError(error);
      } finally {
        removeAbortListener?.();
      }
    } finally {
      removeAbortListener?.();
      if (sessionID) {
        await client.session.interrupt(
          { sessionID },
          { signal: AbortSignal.timeout(2_000) }
        ).catch(() => undefined);
        await client.session.remove(
          { sessionID },
          { signal: AbortSignal.timeout(2_000) }
        ).catch(() => undefined);
      }
      eventController.abort();
      if (subscriptionIterator) {
        await Promise.race([
          Promise.resolve(subscriptionIterator.return?.()).then(() => undefined).catch(() => undefined),
          new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
        ]);
      }
      if (eventPump) {
        await Promise.race([
          eventPump,
          new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
        ]);
      }
      await rm(directory, { recursive: true, force: true });
      this.endOperation();
    }
  }

  private async runOfficialCLI(
    input: BackendTextInput,
    onDelta?: (delta: string) => void | Promise<void>
  ): Promise<BackendResult<string>> {
    const directory = await mkdtemp(path.join(tmpdir(), "switchy-opencode-run-"));
    const model = input.reasoningEffort
      ? `${input.modelId}#${input.reasoningEffort}`
      : input.modelId;
    const child = spawnLocalCLI(this.executable, [
      "run",
      "--model",
      model,
      "--agent",
      "build",
      "--format",
      "json",
      "--title",
      "Switchy AI execution",
    ], {
      cwd: directory,
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });
    child.stdin.end(`${input.instructions}\n\nUSER INPUT:\n${input.prompt}`);
    let sessionID: string | undefined;
    let output = "";
    let eventError: AIError | undefined;
    let stderr = "";
    let deltaDelivery = Promise.resolve();
    const lines = createInterface({ input: child.stdout });
    const onAbort = () => terminateLocalCLI(child);
    input.signal.addEventListener("abort", onAbort, { once: true });

    try {
      lines.on("line", (line) => {
        try {
          const event = JSON.parse(line) as {
            type?: unknown;
            sessionID?: unknown;
            part?: { type?: unknown; text?: unknown };
            error?: unknown;
          };
          if (typeof event.sessionID === "string") sessionID = event.sessionID;
          if (event.type === "text" && event.part?.type === "text"
              && typeof event.part.text === "string") {
            output += event.part.text;
            deltaDelivery = deltaDelivery.then(() => onDelta?.(event.part!.text as string));
          } else if (event.type === "error") {
            eventError = mapOpenCodeError(event.error);
          }
        } catch {
          // Ignore non-JSON diagnostics. The command exit status remains authoritative.
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        if (stderr.length < 4_096) stderr += chunk.toString("utf8", 0, 4_096 - stderr.length);
      });
      const exitCode = await raceWithSignal(new Promise<number | null>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", resolve);
      }), input.signal);
      await deltaDelivery;
      if (eventError) throw eventError;
      if (exitCode !== 0) {
        throw mapOpenCodeError(new Error(stderr || "OpenCode run failed"));
      }
      if (!output) {
        throw new AIError({
          type: "generation_failed",
          message: "OpenCode completed without text output",
        });
      }
      return {
        output,
        usage: {},
        finishReason: "stop",
        providerRequestId: sessionID,
        warningCodes: [],
      };
    } finally {
      input.signal.removeEventListener("abort", onAbort);
      lines.close();
      if (child.exitCode === null && child.signalCode === null) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => terminateLocalCLI(child, "SIGKILL"), 2_000);
          child.once("close", () => { clearTimeout(timer); resolve(); });
          terminateLocalCLI(child);
        });
      }
      if (sessionID) await this.removeOfficialCLISession(sessionID);
      await rm(directory, { recursive: true, force: true });
    }
  }

  private async removeOfficialCLISession(sessionID: string): Promise<void> {
    await new Promise<void>((resolve) => {
      const child = spawnLocalCLI(this.executable, ["api", "delete", `/api/session/${sessionID}`], {
        stdio: "ignore",
      });
      const timer = setTimeout(() => terminateLocalCLI(child), 2_000);
      timer.unref?.();
      child.once("error", () => {
        clearTimeout(timer);
        resolve();
      });
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private async start(): Promise<OpenCodeClient> {
    if (this.client) return this.client;
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.startInternal();
    try {
      return await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  private async startInternal(): Promise<OpenCodeClient> {
    const port = await reservePort();
    const password = randomBytes(24).toString("base64url");
    const username = "opencode";
    const child = spawnLocalCLI(
      this.executable,
      ["serve", "--hostname", "127.0.0.1", "--port", String(port)],
      {
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          OPENCODE_SERVER_USERNAME: username,
          OPENCODE_SERVER_PASSWORD: password,
          OPENCODE_CONFIG_CONTENT: JSON.stringify({
            share: "disabled",
            update: "disable",
            snapshots: false,
            formatter: false,
            lsp: false,
            plugins: [],
            instructions: [],
            mcp: { servers: {} },
            permissions: DENY_ALL_PERMISSIONS,
            default_agent: "switchy",
            agents: {
              switchy: {
                description: "Isolated Switchy text generation",
                mode: "primary",
                system: "Follow only the session instructions supplied by Switchy. Never use tools or external context.",
                permissions: DENY_ALL_PERMISSIONS,
              },
            },
          }),
        },
      }
    );
    this.process = child;
    let processError: Error | undefined;
    let unsupportedStartupOptions = false;
    child.once("error", (error) => {
      processError = error;
      if (this.process === child) {
        this.process = null;
        this.client = null;
      }
    });
    child.once("exit", () => {
      if (this.process === child) {
        this.process = null;
        this.client = null;
      }
    });
    child.stdout.resume();
    child.stderr.on("data", (chunk: Buffer) => {
      const message = chunk.toString("utf8", 0, 1_024).toLowerCase();
      if (/unknown (?:flag|option|argument)|unrecognized (?:flag|option|argument)|unsupported .*(?:flag|option)|unexpected argument/.test(message)) {
        unsupportedStartupOptions = true;
      }
    });

    try {
      const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
      const { OpenCode } = await this.loadClient();
      const client = OpenCode.make({
        baseUrl: `http://127.0.0.1:${port}`,
        headers: { Authorization: authorization },
      });

      const deadline = Date.now() + this.startupTimeoutMs;
      while (Date.now() < deadline) {
        if (processError || child.exitCode !== null) break;
        try {
          const info = await client.server.info({
            signal: AbortSignal.timeout(1_000),
          });
          if (info.version) {
            this.version = info.version;
            this.client = client;
            this.scheduleIdleShutdown();
            return client;
          }
        } catch (error) {
          if (hasOpenCodeErrorTag(error, "UnauthorizedError")) {
            throw localCLIAuthError("OpenCode CLI authentication is unavailable", {
              cause: error instanceof Error ? error : undefined,
            });
          }
          const clientErrorReason = getOpenCodeClientErrorReason(error);
          if (clientErrorReason === "UnexpectedStatus") {
            const status = getOpenCodeUnexpectedStatus(error);
            if (!isTransientOpenCodeBootStatus(status)) {
              throw localCLIIncompatibleError("OpenCode CLI protocol is incompatible", {
                cause: error instanceof Error ? error : undefined,
                context: status === undefined ? undefined : { httpStatus: status },
              });
            }
          } else if (
            clientErrorReason === "UnsupportedContentType" ||
            clientErrorReason === "MalformedResponse"
          ) {
            throw localCLIIncompatibleError("OpenCode CLI protocol is incompatible", {
              cause: error instanceof Error ? error : undefined,
            });
          } else if (error instanceof AIError) {
            throw error;
          }
          // Transport failures and transient 5xx responses mean the process may
          // still be starting; keep polling until the startup deadline.
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      if (!processError && child.exitCode !== null && unsupportedStartupOptions) {
        throw localCLIIncompatibleError("OpenCode CLI protocol is incompatible");
      }
      throw new AIError({
        type: "network",
        message: "OpenCode server did not become ready",
        cause: processError,
      });
    } catch (error) {
      terminateLocalCLI(child);
      if (this.process === child) this.process = null;
      this.client = null;
      throw error;
    }
  }

  private beginOperation(): void {
    this.activeOperations += 1;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  private endOperation(): void {
    this.activeOperations = Math.max(0, this.activeOperations - 1);
    if (this.activeOperations === 0 && this.retireWhenIdle) {
      this.stopProcess();
      return;
    }
    this.scheduleIdleShutdown();
  }

  private scheduleIdleShutdown(): void {
    if (this.activeOperations > 0 || this.idleTimer) return;
    this.idleTimer = setTimeout(() => {
      this.stopProcess();
    }, this.idleShutdownMs);
    this.idleTimer.unref?.();
  }

  private stopProcess(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    terminateLocalCLI(this.process);
    this.process = null;
    this.client = null;
    this.retireWhenIdle = false;
  }
}
