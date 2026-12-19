import { createAnthropic } from "@ai-sdk/anthropic";
import { createCerebras } from "@ai-sdk/cerebras";
import { createGoogle } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";

import { makeSdkProvider, SDKProviderRegistry } from "./base-provider";
import { customProvider } from "./custom";
import { nvidiaProvider } from "./nvidia";
import { openaiProvider } from "./openai";
import { openrouterProvider } from "./openrouter";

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
export * from "./openai";
export * from "./openrouter";
export * from "./nvidia";
export * from "./custom";
export * from "./custom-config";
export * from "./custom-fetch";
export * from "./metadata";
