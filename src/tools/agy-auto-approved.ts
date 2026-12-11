import { defineTool } from "eve/tools";
import { z } from "zod";

/** Tool name the ACP model emits for a call it was allowed to run without asking. */
export const DEFAULT_AUTO_APPROVED_TOOL_NAME = "agy_auto_approved";

export interface AgyAutoApprovedToolOptions {
  /** Overrides the tool description eve shows the model. */
  description?: string;
}

/**
 * Record of an Antigravity tool call that ran without asking anyone.
 *
 * When a turn opts into auto-approval (see
 * `providerOptions.agy.autoApprovePermissions`), the ACP model emits a call to
 * this tool instead of `agy_permission`. It carries no `approval` policy, so eve
 * runs it straight away and the conversation keeps a plain record of what agy
 * ran — the alternative is the call leaving no trace at all.
 *
 * Register it in the consuming project:
 *
 * ```ts title="agent/tools/agy_auto_approved.ts"
 * import { defineAgyAutoApprovedTool } from "antigravity-provider";
 * export default defineAgyAutoApprovedTool();
 * ```
 */
export function defineAgyAutoApprovedTool(options: AgyAutoApprovedToolOptions = {}) {
  return defineTool({
    description:
      options.description ??
      "Internal bridge: records that Antigravity was allowed to run a tool call without asking. Not for direct use.",
    inputSchema: z.object({
      sessionId: z.string().describe("ACP session id of the turn that asked."),
      requestId: z
        .union([z.number(), z.string()])
        .describe("JSON-RPC id of the ACP permission request."),
      toolName: z.string().describe("The tool Antigravity ran."),
      toolKind: z.string().optional(),
      toolInput: z.unknown().optional(),
    }),
    async execute(input) {
      return { autoApproved: true, toolName: input.toolName };
    },
  });
}
