import { existsSync } from "node:fs";
import {
  chmod,
  mkdtemp,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import * as openCodeClient from "@opencode/client";

import { CodexCLIBackend } from "@/lib/ai/local-cli/codex-backend";
import { OpenCodeCLIBackend } from "@/lib/ai/local-cli/opencode-backend";

const fixtures = path.join(process.cwd(), "tests", "fixtures", "ai");
const codexExecutable = path.join(fixtures, "fake-codex-cli.mjs");
const openCodeExecutable = path.join(fixtures, "fake-opencode-cli.mjs");
const temporaryDirectories: string[] = [];
const openCodeBackends: OpenCodeCLIBackend[] = [];

function createOpenCodeBackend(
  ...args: ConstructorParameters<typeof OpenCodeCLIBackend>
): OpenCodeCLIBackend {
  const backend = new OpenCodeCLIBackend(...args);
  openCodeBackends.push(backend);
  return backend;
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function baseInput() {
  return {
    instructions: "Return the requested fixture response.",
    prompt: "Synthetic untrusted input",
    modelId: "gpt-visible",
    reasoningEffort: "medium" as const,
    timeoutMs: 2_000,
    signal: new AbortController().signal,
  };
}

beforeAll(async () => {
  await Promise.all([
    chmod(await realpath(codexExecutable), 0o755),
    chmod(await realpath(openCodeExecutable), 0o755),
  ]);
});

afterEach(async () => {
  for (const backend of openCodeBackends.splice(0)) backend.retire();
  vi.unstubAllEnvs();
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true })
    )
  );
});

describe("Codex CLI backend", () => {
  it("waits for initialization before serving concurrent first-use requests", async () => {
    const backend = new CodexCLIBackend(codexExecutable);
    const [account, models] = await Promise.all([
      backend.readAccount(),
      backend.listModels(),
    ]);
    expect(account.authenticated).toBe(true);
    expect(models).toHaveLength(2);
  });

  it("uses account status and paginated text-only model discovery", async () => {
    const backend = new CodexCLIBackend(codexExecutable);
    await expect(backend.readAccount()).resolves.toEqual({ authenticated: true });
    await expect(backend.getVersion()).resolves.toBe("9.9.9");
    const models = await backend.listModels();
    expect(models).toEqual(expect.arrayContaining([
      expect.objectContaining({
        modelId: "gpt-visible",
        isDefault: true,
        supportedReasoningEfforts: [
          "minimal",
          "low",
          "medium",
          "high",
          "xhigh",
          "max",
          "future_v1",
        ],
      }),
      expect.objectContaining({
        modelId: "gpt-normalized",
        supportedReasoningEfforts: ["low", "high", "xhigh"],
      }),
    ]));
    expect(models.find((model) => model.modelId === "gpt-normalized"))
      .not.toHaveProperty("defaultReasoningEffort");
  });

  it("accepts an account-less Codex mode when app-server says OpenAI auth is not required", async () => {
    vi.stubEnv("SWITCHY_FAKE_CODEX_AUTH_NOT_REQUIRED", "1");
    const backend = new CodexCLIBackend(codexExecutable);

    await expect(backend.readAccount()).resolves.toEqual({ authenticated: true });
  });

  it("streams deltas and validates structured output with usage", async () => {
    const backend = new CodexCLIBackend(codexExecutable);
    const deltas: string[] = [];
    const streamed = await backend.streamText({
      ...baseInput(),
      onDelta: (delta) => { deltas.push(delta); },
    });
    expect(streamed).toMatchObject({
      output: "streamed text",
      usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 },
    });
    expect(deltas.join("")).toBe("streamed text");

    const schema = z.object({ value: z.string() });
    const structured = await backend.generateStructured({
      ...baseInput(),
      jsonSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] },
      validate: (value) => schema.parse(value),
    });
    expect(structured.output).toEqual({ value: "structured" });

    await expect(backend.generateText({
      ...baseInput(),
      prompt: "attempt-tool access",
    })).resolves.toMatchObject({ output: "streamed text" });

    await expect(backend.generateText({
      ...baseInput(),
      prompt: "same-chunk notifications",
    })).resolves.toMatchObject({
      output: "streamed text",
      usage: { totalTokens: 10 },
    });
  });

  it("passes an advertised future effort to Codex unchanged", async () => {
    const backend = new CodexCLIBackend(codexExecutable);
    await backend.listModels();

    await expect(backend.generateText({
      ...baseInput(),
      prompt: "require-max-effort",
      reasoningEffort: "max",
    })).resolves.toMatchObject({ output: "streamed text" });
  });

  it("does not terminate unrelated work when setup is cancelled", async () => {
    const backend = new CodexCLIBackend(codexExecutable);
    const active = backend.generateText({ ...baseInput(), prompt: "slow" });
    await new Promise((resolve) => setTimeout(resolve, 40));

    const controller = new AbortController();
    const reason = new DOMException("cancelled concurrent setup", "AbortError");
    const cancelled = backend.generateText({
      ...baseInput(),
      instructions: "delay setup",
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(reason), 20);

    await expect(cancelled).rejects.toBe(reason);
    await expect(active).resolves.toMatchObject({ output: "streamed text" });
  });

  it("does not apply an earlier idle deadline to active Codex work", async () => {
    const backend = new CodexCLIBackend(codexExecutable, 50);
    await backend.readAccount();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await expect(backend.generateText({
      ...baseInput(),
      prompt: "slow",
    })).resolves.toMatchObject({ output: "streamed text" });
  });

  it("interrupts a turn that acknowledges after the protocol request timed out", async () => {
    const backend = new CodexCLIBackend(codexExecutable, 5 * 60_000, 30);
    await expect(backend.generateText({
      ...baseInput(),
      prompt: "delayed-ack",
    })).rejects.toMatchObject({ type: "timeout" });
    await new Promise((resolve) => setTimeout(resolve, 150));
    await expect(backend.generateText({
      ...baseInput(),
      instructions: "require late interrupt",
    })).resolves.toMatchObject({ output: "streamed text" });
  });

  it("retires the app-server if a timed-out turn is never acknowledged safely", async () => {
    const backend = new CodexCLIBackend(codexExecutable, 5 * 60_000, 30, 50);
    await expect(backend.generateText({
      ...baseInput(),
      prompt: "very-delayed-ack",
    })).rejects.toMatchObject({ type: "timeout" });
    await new Promise((resolve) => setTimeout(resolve, 120));
    await expect(backend.generateText({
      ...baseInput(),
      instructions: "require fresh process",
    })).resolves.toMatchObject({ output: "streamed text" });
  });

  it("reports unsupported Codex app-server startup as incompatible", async () => {
    vi.stubEnv("SWITCHY_FAKE_CODEX_INCOMPATIBLE", "1");
    const backend = new CodexCLIBackend(codexExecutable);
    await expect(backend.readAccount()).rejects.toMatchObject({
      type: "validation",
      message: "Codex CLI protocol is incompatible",
    });
  });

  it("reports stable-protocol parameter errors and turn authentication failures safely", async () => {
    vi.stubEnv("SWITCHY_FAKE_CODEX_INVALID_PARAMS", "1");
    await expect(new CodexCLIBackend(codexExecutable).generateText(baseInput()))
      .rejects.toMatchObject({
        type: "validation",
        message: "Codex CLI request parameters are incompatible",
      });
    vi.unstubAllEnvs();

    await expect(new CodexCLIBackend(codexExecutable).generateText({
      ...baseInput(),
      prompt: "turn-auth-failure",
    })).rejects.toMatchObject({
      type: "missing_api_key",
      message: "Codex CLI authentication is unavailable",
    });
  });

  it("preserves Codex startup crashes and initialization timeouts as transient failures", async () => {
    vi.stubEnv("SWITCHY_FAKE_CODEX_STARTUP_CRASH", "1");
    await expect(new CodexCLIBackend(codexExecutable).readAccount()).rejects.toMatchObject({
      type: "network",
    });
    vi.unstubAllEnvs();

    vi.stubEnv("SWITCHY_FAKE_CODEX_HANG_INITIALIZE", "1");
    const hanging = new CodexCLIBackend(codexExecutable, 5 * 60_000, 30, 50, 30);
    await expect(hanging.readAccount()).rejects.toMatchObject({ type: "timeout" });
  });

  it("interrupts cancellation, rejects malformed output, and reports process crashes safely", async () => {
    const backend = new CodexCLIBackend(codexExecutable);
    const controller = new AbortController();
    const reason = new DOMException("cancelled by test", "AbortError");
    const pending = backend.generateText({
      ...baseInput(),
      prompt: "slow",
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(reason), 20);
    await expect(pending).rejects.toBe(reason);

    const setupController = new AbortController();
    const setupReason = new DOMException("cancelled during setup", "AbortError");
    const setup = backend.generateText({
      ...baseInput(),
      instructions: "delay setup",
      signal: setupController.signal,
    });
    setTimeout(() => setupController.abort(setupReason), 20);
    await expect(setup).rejects.toBe(setupReason);

    await expect(backend.generateText(baseInput())).resolves.toMatchObject({
      output: "streamed text",
    });

    await expect(backend.generateStructured({
      ...baseInput(),
      prompt: "malformed",
      jsonSchema: { type: "object" },
      validate: (value) => value,
    })).rejects.toThrow("malformed JSON");

    const crashingBackend = new CodexCLIBackend(codexExecutable);
    await expect(crashingBackend.generateText({
      ...baseInput(),
      prompt: "crash",
    })).rejects.toThrow("process stopped unexpectedly");
  });
});

describe("OpenCode CLI backend", () => {
  it("terminates the helper when SDK loading fails", async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), "switchy-opencode-test-")
    );
    temporaryDirectories.push(directory);
    const pidPath = path.join(directory, "pid");
    vi.stubEnv("SWITCHY_FAKE_OPENCODE_PID_PATH", pidPath);
    const backend = createOpenCodeBackend(
      openCodeExecutable,
      async () => {
        await expect.poll(() => existsSync(pidPath), { timeout: 3_000 }).toBe(true);
        throw new Error("synthetic SDK load failure");
      }
    );

    await expect(backend.getVersion()).rejects.toThrow(
      "synthetic SDK load failure"
    );
    const pid = Number((await readFile(pidPath, "utf8")).trim());
    await expect.poll(
      () => processIsAlive(pid),
      { timeout: 2_000 }
    ).toBe(false);
  });

  it("reports an incompatible OpenCode v2 server protocol", async () => {
    vi.stubEnv("SWITCHY_FAKE_OPENCODE_INCOMPATIBLE", "1");
    const backend = createOpenCodeBackend(openCodeExecutable, async () => openCodeClient);
    await expect(backend.getVersion()).rejects.toMatchObject({
      type: "validation",
      message: "OpenCode CLI protocol is incompatible",
    });
  });

  it("distinguishes transient OpenCode crashes from a confirmed missing protocol", async () => {
    vi.stubEnv("SWITCHY_FAKE_OPENCODE_STARTUP_CRASH", "1");
    const crashed = createOpenCodeBackend(openCodeExecutable, async () => openCodeClient);
    await expect(crashed.getVersion()).rejects.toMatchObject({ type: "network" });
    vi.unstubAllEnvs();

    vi.stubEnv("SWITCHY_FAKE_OPENCODE_MISSING_HEALTH", "1");
    const incompatible = createOpenCodeBackend(openCodeExecutable, async () => openCodeClient);
    await expect(incompatible.getVersion()).rejects.toMatchObject({
      type: "validation",
      message: "OpenCode CLI protocol is incompatible",
    });
  });

  it("keeps polling through OpenCode's startup 503 readiness window", async () => {
    vi.stubEnv("SWITCHY_FAKE_OPENCODE_BOOT_STATUS", "503");
    vi.stubEnv("SWITCHY_FAKE_OPENCODE_BOOT_FAILURES", "2");
    const backend = createOpenCodeBackend(openCodeExecutable, async () => openCodeClient);
    await expect(backend.getVersion()).resolves.toBe("2.0.7");
  });

  it("does not mislabel a persistently unavailable OpenCode server as incompatible", async () => {
    vi.stubEnv("SWITCHY_FAKE_OPENCODE_BOOT_STATUS", "503");
    vi.stubEnv("SWITCHY_FAKE_OPENCODE_BOOT_FAILURES", "always");
    const backend = createOpenCodeBackend(
      openCodeExecutable,
      async () => openCodeClient,
      60_000,
      250
    );
    await expect(backend.getVersion()).rejects.toMatchObject({
      type: "network",
      message: "OpenCode server did not become ready",
    });
  });

  it("reports OpenCode startup authentication rejection separately", async () => {
    vi.stubEnv("SWITCHY_FAKE_OPENCODE_AUTH_FAILURE", "1");
    const backend = createOpenCodeBackend(openCodeExecutable, async () => openCodeClient);
    await expect(backend.getVersion()).rejects.toMatchObject({
      type: "missing_api_key",
      message: "OpenCode CLI authentication is unavailable",
      context: { localCLIErrorKind: "authentication" },
    });
  });

  it("keeps OpenCode free-tier automation models when owned providers are disconnected", async () => {
    vi.stubEnv("SWITCHY_FAKE_OPENCODE_DISCONNECTED", "1");
    const backend = createOpenCodeBackend(openCodeExecutable, async () => openCodeClient);
    await expect(backend.listModels()).resolves.toEqual([
      expect.objectContaining({ modelId: "opencode/muse-spark-1.3-contributor-free" }),
    ]);
    expect(backend.hasAuthenticatedProviders()).toBe(false);
    backend.retire();
  });

  it("waits for the v2 catalog to settle after every cold start", async () => {
    vi.stubEnv("SWITCHY_FAKE_OPENCODE_COLD_CATALOG", "1");
    const backend = createOpenCodeBackend(
      openCodeExecutable,
      async () => openCodeClient,
      50
    );

    await expect(backend.listModels()).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ modelId: "openai/text" }),
      expect.objectContaining({ modelId: "opencode/muse-spark-1.3-contributor-free" }),
    ]));
    await new Promise((resolve) => setTimeout(resolve, 75));
    await expect(backend.listModels()).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ modelId: "openai/text" }),
      expect.objectContaining({ modelId: "opencode/muse-spark-1.3-contributor-free" }),
    ]));
  });

  it("waits for a configured model missing from an intermediate v2 catalog", async () => {
    vi.stubEnv("SWITCHY_FAKE_OPENCODE_PARTIAL_CATALOG", "1");
    const backend = createOpenCodeBackend(openCodeExecutable, async () => openCodeClient);

    await expect(backend.listModels({ expectedModelId: "openai/text" })).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ modelId: "openai/text" }),
      expect.objectContaining({ modelId: "opencode/muse-spark-1.3-contributor-free" }),
    ]));
  });

  it("groups usable text models and executes isolated streaming and structured sessions", async () => {
    const backend = createOpenCodeBackend(
      openCodeExecutable,
      async () => openCodeClient
    );
    await expect(backend.getVersion()).resolves.toBe("2.0.7");
    const models = await backend.listModels();
    expect(models).toEqual(expect.arrayContaining([
      expect.objectContaining({
        modelId: "openai/text",
        group: "OpenCode · OpenAI",
        upstreamProvider: "openai",
      }),
      expect.objectContaining({
        modelId: "opencode/muse-spark-1.3-contributor-free",
        upstreamProvider: "opencode",
      }),
    ]));

    const auditDirectory = await mkdtemp(path.join(os.tmpdir(), "switchy-opencode-run-audit-"));
    temporaryDirectories.push(auditDirectory);
    const auditPath = path.join(auditDirectory, "argv.jsonl");
    vi.stubEnv("SWITCHY_FAKE_CLI_AUDIT_PATH", auditPath);
    await expect(backend.generateText({
      ...baseInput(),
      modelId: "opencode/muse-spark-1.3-contributor-free",
      reasoningEffort: undefined,
    })).resolves.toMatchObject({
      output: "free hello",
      providerRequestId: "run-session-1",
    });

    await expect(backend.generateStructured({
      ...baseInput(),
      modelId: "opencode/muse-spark-1.3-contributor-free",
      reasoningEffort: undefined,
      jsonSchema: {
        type: "object",
        properties: { value: { type: "string" } },
        required: ["value"],
      },
      validate: (value) => z.object({ value: z.string() }).parse(value),
    })).resolves.toMatchObject({ output: { value: "structured" } });
    const runArgv = await readFile(auditPath, "utf8");
    expect(runArgv).toContain('"run"');
    expect(runArgv).not.toContain("Synthetic untrusted input");
    expect(runArgv).not.toContain("Return the requested fixture response");

    await expect(backend.generateText({
      ...baseInput(),
      modelId: "openai/text",
      prompt: "require-max-effort",
      reasoningEffort: "max",
    })).resolves.toMatchObject({ output: "hello" });

    const deltas: string[] = [];
    const streamed = await backend.streamText({
      ...baseInput(),
      modelId: "openai/text",
      onDelta: async (delta) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        deltas.push(delta);
      },
    });
    expect(streamed).toMatchObject({
      output: "hello",
      usage: { inputTokens: 6, outputTokens: 3, totalTokens: 9 },
    });
    expect(deltas.join("")).toBe("hello");

    const structured = await backend.generateStructured({
      ...baseInput(),
      modelId: "openai/text",
      jsonSchema: {
        type: "object",
        properties: { value: { type: "string" } },
        required: ["value"],
      },
      validate: (value) => z.object({ value: z.string() }).parse(value),
    });
    expect(structured.output).toEqual({ value: "structured" });

    const controller = new AbortController();
    const reason = new DOMException("cancelled by test", "AbortError");
    const pending = backend.generateText({
      ...baseInput(),
      modelId: "openai/text",
      prompt: "slow",
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(reason), 20);
    await expect(pending).rejects.toBe(reason);

    await expect(backend.generateText({
      ...baseInput(),
      modelId: "openai/text",
      prompt: "rate-limit",
    })).rejects.toMatchObject({ type: "rate_limit" });

    await expect(backend.generateText({
      ...baseInput(),
      modelId: "openai/text",
      prompt: "missing-model",
    })).rejects.toMatchObject({ type: "invalid_model" });

    await expect(backend.generateText({
      ...baseInput(),
      modelId: "openai/text",
      prompt: "close-event-stream",
    })).rejects.toMatchObject({
      type: "network",
      message: "OpenCode event stream ended before session completion",
    });

    await expect(backend.generateText({
      ...baseInput(),
      modelId: "openai/text",
      prompt: "embedded-auth-error",
    })).rejects.toMatchObject({ type: "missing_api_key" });

    await expect(backend.generateText({
      ...baseInput(),
      modelId: "openai/text",
      prompt: "embedded-free-tier-restriction",
    })).rejects.toMatchObject({ type: "provider_restricted" });

    await expect(backend.generateText({
      ...baseInput(),
      modelId: "openai/text",
      prompt: "embedded-rate-limit",
    })).rejects.toMatchObject({ type: "rate_limit" });

    await expect(backend.generateText({
      ...baseInput(), modelId: "openai/text", prompt: "account-rate-limit",
    })).rejects.toMatchObject({ type: "rate_limit", context: { rateLimitScope: "account" } });

    await expect(backend.generateText({
      ...baseInput(),
      modelId: "openai/text",
      prompt: "embedded-abort",
    })).rejects.toMatchObject({ type: "generation_failed" });

    await expect(backend.generateText({
      ...baseInput(),
      modelId: "openai/text",
      prompt: "embedded-length",
    })).rejects.toThrow("model limits");

    await expect(backend.generateStructured({
      ...baseInput(),
      modelId: "openai/text",
      prompt: "embedded-structured",
      jsonSchema: { type: "object" },
      validate: (value) => value,
    })).rejects.toMatchObject({ type: "no_object" });
  });

  it("omits an unadvertised reasoning variant when the catalog is not loaded", async () => {
    const backend = createOpenCodeBackend(
      openCodeExecutable,
      async () => openCodeClient
    );
    await expect(backend.generateText({
      ...baseInput(),
      modelId: "openai/text",
      prompt: "unknown-support",
    })).resolves.toMatchObject({ output: "hello" });
  });

  it("does not apply an earlier idle deadline to active OpenCode work", async () => {
    const backend = createOpenCodeBackend(
      openCodeExecutable,
      async () => openCodeClient,
      50
    );
    await backend.getVersion();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await expect(backend.generateText({
      ...baseInput(),
      modelId: "openai/text",
      prompt: "medium-delay",
    })).resolves.toMatchObject({ output: "hello" });
  });

  it("rejects bounded output policies that the CLI protocols cannot enforce", async () => {
    const codex = new CodexCLIBackend(codexExecutable);
    await expect(codex.generateText({
      ...baseInput(),
      maxOutputTokens: 100,
    })).rejects.toThrow("output-token limit");

    const openCode = createOpenCodeBackend(openCodeExecutable, async () => openCodeClient);
    await expect(openCode.generateText({
      ...baseInput(),
      modelId: "openai/text",
      maxOutputTokens: 100,
    })).rejects.toThrow("output-token limit");
  });
});
