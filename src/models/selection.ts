import type { LanguageModelV4Message, LanguageModelV4Prompt } from "@ai-sdk/provider";

/**
 * eve renders a turn's `clientContext` as a user message prefixed with
 * "Client context:\n". The web chat uses that to carry the model the person
 * selected, so a switch needs no server state and applies to every model call
 * in the turn.
 */
export const CLIENT_CONTEXT_PREFIX = "Client context:";

/** A type alias (not an interface) so it stays assignable to JsonObject. */
export type ModelSelection = {
  /** `"agy"` for Antigravity, `"genplat"` for the GenPlat OpenAI-compatible gateway. */
  provider: string;
  /** Provider-specific model id, e.g. `gemini-4-neon-high`. */
  model: string;
};

/** The last model selection in the prompt, if the client sent one. */
export function readModelSelection(prompt: LanguageModelV4Prompt): ModelSelection | undefined {
  for (let index = prompt.length - 1; index >= 0; index -= 1) {
    const message = prompt[index];
    if (message.role !== "user") continue;
    for (const part of message.content) {
      if (part.type !== "text") continue;
      const payload = clientContextPayload(part.text);
      if (payload === undefined) continue;
      const selection = (payload as { model?: unknown }).model;
      if (isModelSelection(selection)) return selection;
    }
  }
  return undefined;
}

/**
 * Remove `Client context:` parts so control payloads never reach the model.
 * Messages left with no content are dropped.
 */
export function stripClientContext(prompt: LanguageModelV4Prompt): LanguageModelV4Prompt {
  const kept: LanguageModelV4Message[] = [];
  for (const message of prompt) {
    if (message.role !== "user") {
      kept.push(message);
      continue;
    }
    const content = message.content.filter(
      (part) => !(part.type === "text" && clientContextPayload(part.text) !== undefined),
    );
    if (content.length > 0) kept.push({ ...message, content });
  }
  return kept;
}

function clientContextPayload(text: string): unknown {
  if (!text.startsWith(CLIENT_CONTEXT_PREFIX)) return undefined;
  const body = text.slice(CLIENT_CONTEXT_PREFIX.length).trim();
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

function isModelSelection(value: unknown): value is ModelSelection {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<ModelSelection>;
  return typeof candidate.provider === "string" && typeof candidate.model === "string";
}

/**
 * The per-turn client context that tells the router which model to use. Safe to
 * import from the browser: this module has no Node dependencies.
 */
export function createModelClientContext(
  selection: ModelSelection | null,
): { model: ModelSelection } | undefined {
  return selection ? { model: selection } : undefined;
}
