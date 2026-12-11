import type { LanguageModelV4Prompt } from "@ai-sdk/provider";

export interface FlattenPromptOptions {
  /**
   * Tool names whose calls and results are left out. The approval broker is
   * eve-internal plumbing: replaying it would hand agy a transcript of a
   * permission dialogue it never had.
   */
  omitToolNames?: readonly string[];
}

/**
 * agy is itself an agent, not a raw chat endpoint: ACP takes a flat list of
 * content blocks per turn. We therefore flatten the AI SDK prompt (which may
 * include system, assistant tool calls, and tool results) into one text turn.
 */
export function flattenPrompt(
  prompt: LanguageModelV4Prompt,
  options: FlattenPromptOptions = {},
): string {
  const omit = new Set(options.omitToolNames ?? []);
  const sections: string[] = [];
  for (const message of prompt) {
    const label =
      message.role === "system"
        ? "System"
        : message.role === "user"
          ? "User"
          : message.role === "assistant"
            ? "Assistant"
            : "Tool result";
    const body = contentToText(message.content, omit);
    if (body.trim().length > 0) sections.push(`${label}:\n${body}`);
  }
  return sections.join("\n\n");
}

function contentToText(content: unknown, omit: ReadonlySet<string>): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const raw of content) {
    if (typeof raw !== "object" || raw === null) continue;
    const part = raw as Record<string, unknown>;
    switch (part.type) {
      case "text":
        parts.push(String(part.text ?? ""));
        break;
      case "reasoning":
        break; // agy regenerates its own reasoning; don't replay ours
      case "file":
        parts.push(`[file: ${String(part.mediaType ?? "unknown")}]`);
        break;
      case "tool-call":
        if (omit.has(String(part.toolName))) break;
        parts.push(`[tool call ${String(part.toolName)}(${String(part.input)})]`);
        break;
      case "tool-result":
        if (omit.has(String(part.toolName))) break;
        parts.push(`[tool result ${String(part.toolName)}: ${safeJson(part.result)}]`);
        break;
      default:
        break;
    }
  }
  return parts.join("\n");
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
