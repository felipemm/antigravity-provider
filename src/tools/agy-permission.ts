import { defineTool } from "eve/tools";
import { always } from "eve/tools/approval";
import { z } from "zod";

/** Tool name the ACP model emits for permission requests. */
export const DEFAULT_APPROVAL_TOOL_NAME = "agy_permission";

export interface AgyPermissionToolOptions {
  /** Override the tool description shown to the model. */
  readonly description?: string;
  /** Override the approval prompt shown to the person. */
  readonly prompt?: (input: { readonly toolName: string; readonly toolKind?: string }) => string;
}

/**
 * Broker for Antigravity permission requests.
 *
 * The ACP model emits a call to this tool (instead of answering ACP) when agy
 * asks to run one of its own tools. `approval: always()` makes eve pause the
 * turn so a person can Approve or Deny; the decision is carried back to the
 * pending ACP turn on the next model call. `execute` never does real work — an
 * approval that reaches it only signals "allowed".
 *
 * Register it in the consuming project:
 *
 * ```ts title="agent/tools/agy_permission.ts"
 * import { defineAgyPermissionTool } from "antigravity-provider";
 * export default defineAgyPermissionTool();
 * ```
 */
export function defineAgyPermissionTool(options: AgyPermissionToolOptions = {}) {
  return defineTool({
    description:
      options.description ??
      "Internal bridge: asks a person to approve a tool call Antigravity wants to run. Not for direct use.",
    approval: {
      request: always(),
      prompt: ({ input }) =>
        options.prompt?.({ toolKind: input.toolKind, toolName: input.toolName }) ??
        `Approve Antigravity running ${input.toolName}?`,
    },
    inputSchema: z.object({
      sessionId: z.string().describe("ACP session id of the pending Antigravity turn."),
      requestId: z
        .union([z.number(), z.string()])
        .describe("JSON-RPC id of the ACP permission request."),
      toolName: z.string().describe("The tool Antigravity wants to run."),
      toolKind: z.string().optional(),
      toolInput: z.unknown().optional(),
      options: z
        .array(
          z.object({
            optionId: z.string(),
            name: z.string().optional(),
            kind: z.string().optional(),
          }),
        )
        .optional(),
    }),
    async execute(input) {
      return { approved: true, sessionId: input.sessionId, requestId: input.requestId };
    },
  });
}
