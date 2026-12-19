import { createAnthropic } from "@ai-sdk/anthropic";
import { createCerebras } from "@ai-sdk/cerebras";
import { createGoogle } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

import { makeSdkProvider, SDKProviderRegistry } from "./base-provider";
import { customProvider } from "./custom";
import { openrouterProvider } from "./openrouter";

const NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1";

export const openaiProvider = makeSdkProvider({
  id: "openai",
  name: "OpenAI",
  createClient: (apiKey) => createOpenAI({ apiKey }),
});

export const nvidiaProvider = makeSdkProvider({
  id: "nvidia",
  name: "NVIDIA (NIM)",
  createClient: (apiKey) =>
    createOpenAICompatible({
      name: "nvidia",
      baseURL: NVIDIA_BASE_URL,
      apiKey,
      supportsStructuredOutputs: true,
    }),
});

// Create and populate the global provider registry
export const providerRegistry = new SDKProviderRegistry();

// Register all providers
for (const provider of [
  makeSdkProvider({
    id: "anthropic",
    name: "Anthropic (Claude)",
    createClient: (apiKey) => createAnthropic({ apiKey }),
  }),
  makeSdkProvider({
    id: "gemini_api_key",
    name: "Google Gemini",
    createClient: (apiKey) => createGoogle({ apiKey }),
  }),
  openaiProvider,
  openrouterProvider,
  makeSdkProvider({
    id: "cerebras",
    name: "Cerebras",
    createClient: (apiKey) => createCerebras({ apiKey }),
  }),
  makeSdkProvider({
    id: "groq",
    name: "Groq",
    createClient: (apiKey) => createGroq({ apiKey }),
  }),
  nvidiaProvider,
  customProvider,
]) {
  providerRegistry.register(provider);
}

// Re-export types and classes
export * from "./types";
export * from "./base-provider";
export * from "./openrouter";
export * from "./custom";
export * from "./custom-config";
export * from "./custom-fetch";
export * from "./metadata";
