import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createOpenAICompatible: vi.fn(),
  languageModel: {},
  chat: vi.fn(),
  createOpenRouter: vi.fn(),
}));

vi.mock("@ai-sdk/openai-compatible", () => ({
  createOpenAICompatible: mocks.createOpenAICompatible,
}));

vi.mock("@openrouter/ai-sdk-provider", () => ({
  createOpenRouter: mocks.createOpenRouter,
}));

import { ProviderModelDefinitionSchema } from "@/lib/ai/providers/model-contract";
import { nvidiaProvider } from "@/lib/ai/providers/nvidia";
import { openaiProvider } from "@/lib/ai/providers/openai";
import { OpenRouterProvider } from "@/lib/ai/providers/openrouter";
import { createEffortReasoningControl } from "@/lib/ai/providers/reasoning-controls";

const model = {
  modelId: "example/model",
  label: "Example",
  description: "",
  supportsReasoning: true,
  reasoningControl: { kind: "effort", options: [{ value: "future_v1" }], defaultValue: "future_v1" },
  supportedReasoningEfforts: ["future_v1"],
  defaultReasoningEffort: "future_v1",
};

describe("AI provider contracts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createOpenAICompatible.mockReturnValue(() => mocks.languageModel);
    mocks.chat.mockReturnValue({ modelId: "openrouter-model" });
    mocks.createOpenRouter.mockReturnValue({ chat: mocks.chat });
  });

  it("does not guess OpenAI reasoning options when the model catalog has no effort list", () => {
    expect(
      openaiProvider.getGenerationOptions(
        { modelId: "gpt-5.2", reasoningEffort: "high" },
        {}
      )
    ).toBeUndefined();
  });

  it("enables native JSON schema output for NVIDIA chat models", () => {
    expect(nvidiaProvider.createModel({
      config: { modelId: "openai/gpt-oss-120b" },
      providerConfig: { apiKey: "test-key" },
    })).toBe(mocks.languageModel);

    expect(mocks.createOpenAICompatible).toHaveBeenCalledWith({
      name: "nvidia",
      baseURL: "https://integrate.api.nvidia.com/v1",
      apiKey: "test-key",
      supportsStructuredOutputs: true,
    });
  });

  it("passes OpenRouter provider-native effort through extraBody and omits when unset", () => {
    const provider = new OpenRouterProvider();

    provider.createModel({
      config: { modelId: "provider/model", reasoningEffort: "max" },
      providerConfig: { apiKey: "sk-test" },
    });
    expect(mocks.chat).toHaveBeenCalledWith("provider/model", {
      extraBody: { reasoning: { effort: "max" } },
    });

    provider.createModel({
      config: { modelId: "provider/model" },
      providerConfig: { apiKey: "sk-test" },
    });
    expect(mocks.chat).toHaveBeenCalledWith("provider/model", undefined);
  });

  it("preserves provider-native reasoning values and validates the shared model contract", () => {
    expect(ProviderModelDefinitionSchema.parse(model)).toEqual(model);
    expect(ProviderModelDefinitionSchema.safeParse({
      ...model,
      reasoningControl: { ...model.reasoningControl, defaultValue: "unadvertised" },
      defaultReasoningEffort: "unadvertised",
    }).success).toBe(false);
    expect(ProviderModelDefinitionSchema.safeParse({
      ...model,
      supportedReasoningEfforts: ["other"],
    }).success).toBe(false);

    expect(createEffortReasoningControl([{
      value: "future_v1",
      label: "L".repeat(200),
      description: "D".repeat(700),
    }], "future_v1")).toEqual({
      kind: "effort",
      options: [{
        value: "future_v1",
        label: "L".repeat(120),
        description: "D".repeat(500),
      }],
      defaultValue: "future_v1",
    });
  });
});
