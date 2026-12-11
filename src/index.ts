/**
 * Antigravity provider for eve agents.
 *
 * Runs a model on Google Antigravity through the local `agy` CLI over the Agent
 * Client Protocol (ACP) — no API key, no OAuth token handling. `agy` keeps its
 * own Google sign-in and the harness stays unmodified.
 *
 * Two entry points beyond this one keep browser bundles clean:
 *
 * - `antigravity-provider/selection` — the per-turn model selection contract
 *   (no Node imports), safe in a client component.
 * - `antigravity-provider/models` — `listModels()` and the selection helpers,
 *   without the eve tool (so a Next server route can import it).
 */

export { AgyAcpClient } from "./agy-acp/client.js";
export { childEnvironment, DEFAULT_ENV_BLOCKLIST } from "./agy-acp/environment.js";
export type { ChildEnvironmentOptions } from "./agy-acp/environment.js";
export type {
  AgyAcpClientOptions,
  PendingPermission,
  PermissionRequest,
  SessionConfigOption,
  SessionUpdate,
} from "./agy-acp/client.js";
export { createAgyAcpModel } from "./agy-acp/model.js";
export type { AgyAcpModel, AgyAcpModelOptions } from "./agy-acp/model.js";
export { flattenPrompt } from "./agy-acp/prompt.js";

export { listModels, type ModelOption } from "./models/list.js";
export {
  CLIENT_CONTEXT_PREFIX,
  createModelClientContext,
  readClientContext,
  readModelSelection,
  stripClientContext,
  type ClientContext,
  type ModelSelection,
} from "./models/selection.js";

export { DEFAULT_APPROVAL_TOOL_NAME, defineAgyPermissionTool } from "./tools/agy-permission.js";
export type { AgyPermissionToolOptions } from "./tools/agy-permission.js";
export {
  DEFAULT_AUTO_APPROVED_TOOL_NAME,
  defineAgyAutoApprovedTool,
} from "./tools/agy-auto-approved.js";
export type { AgyAutoApprovedToolOptions } from "./tools/agy-auto-approved.js";
