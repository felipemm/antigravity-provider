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
  /** Provider key, e.g. `"agy"` for Antigravity. */
  provider: string;
  /** Provider-specific model id, e.g. `gemini-4-neon-high`. */
  model: string;
};

/** Everything one turn's client context carries. */
export interface ClientContext {
  /** The model this turn should run on. */
  model?: ModelSelection;
  /**
   * Run agy's tool calls without asking anyone, for this turn. The client always
   * sends the field — including `false` — so switching it off overrides the
   * earlier turns whose context messages are still in the conversation.
   */
  autoApprove?: boolean;
}

/** The last value each field carries, newest first. */
export function readClientContext(prompt: LanguageModelV4Prompt): ClientContext {
  const context: ClientContext = {};

  for (const payload of clientContextPayloads(prompt)) {
    const candidate = payload as { model?: unknown; autoApprove?: unknown };
    if (context.model === undefined && isModelSelection(candidate.model)) {
      context.model = candidate.model;
    }
    if (context.autoApprove === undefined && typeof candidate.autoApprove === "boolean") {
      context.autoApprove = candidate.autoApprove;
    }
    if (context.model !== undefined && context.autoApprove !== undefined) break;
  }

  return context;
}

/** The last model selection in the prompt, if the client sent one. */
export function readModelSelection(prompt: LanguageModelV4Prompt): ModelSelection | undefined {
  return readClientContext(prompt).model;
}

/** Client context payloads, newest first. */
function* clientContextPayloads(prompt: LanguageModelV4Prompt): Generator<unknown> {
  for (let index = prompt.length - 1; index >= 0; index -= 1) {
    const message = prompt[index];
    if (message.role !== "user") continue;
    for (let part = message.content.length - 1; part >= 0; part -= 1) {
      const content = message.content[part];
      if (content.type !== "text") continue;
      const payload = clientContextPayload(content.text);
      if (payload !== undefined) yield payload;
    }
  }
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
 * The per-turn client context that tells the router which model to use and
 * whether this turn may run agy's tools without asking. Safe to import from the
 * browser: this module has no Node dependencies.
 */
export function createModelClientContext(
  selection: ModelSelection | null,
  options: { autoApprove?: boolean } = {},
): ClientContext | undefined {
  const context: ClientContext = {};
  if (selection) context.model = selection;
  if (typeof options.autoApprove === "boolean") context.autoApprove = options.autoApprove;
  return context.model === undefined && context.autoApprove === undefined ? undefined : context;
}
