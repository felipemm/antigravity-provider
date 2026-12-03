import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { readGenplatConfig } from "./config.js";

/**
 * GenPlat: iFood's internal OpenAI-compatible LLM gateway, configured from the
 * same environment the eve-agent template uses.
 */
export function createGenplatModel(modelId: string): LanguageModelV4 {
  const config = readGenplatConfig();
  if (!config) {
    throw new Error(
      "GenPlat is not configured. Set GENPLAT_BASE_URL (and GENPLAT_API_KEY) to use genplat models.",
    );
  }
  const provider = createOpenAI({
    name: "genplat",
    baseURL: config.baseURL,
    apiKey: config.apiKey,
  });
  return provider.chat(modelId);
}
