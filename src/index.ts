/**
 * Antigravity provider for eve agents.
 *
 * The model layer runs on Google Antigravity through the local `agy` CLI over
 * the Agent Client Protocol (ACP) — no API key, no OAuth token handling — and
 * can switch to GenPlat (any OpenAI-compatible gateway) per turn.
 *
 * Two entry points beyond this one keep the browser bundle clean:
 *
 * - `antigravity-provider/selection` — the per-turn model selection contract
 *   (no Node imports), safe in a client component.
 * - `antigravity-provider/agy-permission` — the eve tool factory, for the
 *   project's `agent/tools/` file.
 */

// Antigravity over ACP
export { AgyAcpClient } from "./agy-acp/client.js";
export type {
  AgyAcpClientOptions,
  PendingPermission,
  PermissionRequest,
  SessionUpdate,
} from "./agy-acp/client.js";
export { createAgyAcpModel } from "./agy-acp/model.js";
export type { AgyAcpModel, AgyAcpModelOptions } from "./agy-acp/model.js";
export { flattenPrompt } from "./agy-acp/prompt.js";

// Per-turn router and the providers it can reach
export { createRouterModel } from "./models/router.js";
export type { RouterModel, RouterModelOptions } from "./models/router.js";
export { createGenplatModel } from "./models/genplat.js";
export {
  genplatAvailable,
  genplatModelIds,
  readGenplatConfig,
  type GenplatConfig,
} from "./models/config.js";
export { listModels, type ModelOption } from "./models/list.js";
export {
  CLIENT_CONTEXT_PREFIX,
  createModelClientContext,
  readModelSelection,
  stripClientContext,
  type ModelSelection,
} from "./models/selection.js";

// eve tool
export { DEFAULT_APPROVAL_TOOL_NAME, defineAgyPermissionTool } from "./tools/agy-permission.js";
export type { AgyPermissionToolOptions } from "./tools/agy-permission.js";
