# antigravity-provider

Run an [eve](https://github.com/vercel/eve) agent on **Google Antigravity** through
the local `agy` CLI over the Agent Client Protocol (ACP) — no API key, no OAuth
token handling — or on **GenPlat** (any OpenAI-compatible gateway), switchable per
turn from your own UI.

```
your eve app ──▶ eve agent ──▶ model router ──┬─ agy-acp  → `agy acp` over stdio
                                              └─ genplat  → OpenAI-compatible gateway
```

## Install

```bash
pnpm add antigravity-provider
```

`eve`, `zod`, and `@ai-sdk/provider` are optional peers: install them if you use
the tool factory or the providers' types (a normal eve project already has all
three).

## Wire it into an eve project

**1. Use the model** — `agent/agent.ts`:

```ts
import { defineAgent } from "eve";
import { createRouterModel } from "antigravity-provider";

export default defineAgent({
  model: createRouterModel({
    agy: {
      modelId: process.env.AGY_MODEL ?? "gemini-4-neon-high",
      // Override for a mock or a wrapper; default is `agy acp`.
      command: process.env.AGY_ACP_COMMAND,
      args: process.env.AGY_ACP_ARGS?.split(" ").filter(Boolean),
    },
    // Optional: which provider serves turns that carry no selection.
    // defaultSelection: { provider: "genplat", model: "your-model" },
  }),
  // agy model ids are not in eve's AI Gateway catalog.
  modelContextWindowTokens: 200_000,
  reasoning: "high",
});
```

**2. Broker agy's tool permissions** — `agent/tools/agy_permission.ts`:

```ts
import { defineAgyPermissionTool } from "antigravity-provider";

export default defineAgyPermissionTool();
```

Without this file, agy still runs its own tools, but nobody gets asked first. With
it, every permission request pauses the turn for Approve/Deny in whatever UI your
channel exposes.

**3. Offer a model picker (optional)** — the client puts the chosen model in eve's
per-turn `clientContext`, and the router reads it back:

```ts
// client component — browser-safe entry point, no Node imports
import { createModelClientContext, type ModelSelection } from "antigravity-provider/selection";

await agent.send(text, { clientContext: createModelClientContext(selection) });
```

```ts
// server route, e.g. app/api/models/route.ts — models-only entry point
import { listModels } from "antigravity-provider/models";

export async function GET() {
  return Response.json({ models: await listModels() });
}
```

`listModels()` runs `agy models` (cached for a minute) and adds the GenPlat models
from `GENPLAT_MODELS`. Each entry is `{ key, provider, model, label, group, available }`.
The selection is stripped before it reaches a model.

## Requirements

- Node 24+
- The Antigravity CLI, signed in once: `agy --version`, `agy acp --login`
- For GenPlat (optional): `GENPLAT_BASE_URL` (or `OPENAI_BASE_URL` /
  `LITELLM_PROXY_API_BASE`) and `GENPLAT_API_KEY` (or `REQUESTER_TOKEN` /
  `LITELLM_PROXY_API_KEY`)

## Entry points

| Import | Contents | Safe in the browser |
| --- | --- | --- |
| `antigravity-provider` | everything: model, router, providers, tool factory | no |
| `antigravity-provider/models` | `listModels`, router, provider config | no |
| `antigravity-provider/selection` | `ModelSelection`, `createModelClientContext`, parsing helpers | **yes** |
| `antigravity-provider/agy-permission` | `defineAgyPermissionTool` | no |

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `AGY_ACP_COMMAND` | `agy` | executable to spawn |
| `AGY_ACP_ARGS` | `acp` | arguments after the executable |
| `AGY_ACP_CWD` | `process.cwd()` | `session/new.cwd` |
| `AGY_CONTEXT_WINDOW_TOKENS` | `200000` | reported to eve |
| `GENPLAT_MODELS` | — | comma-separated ids for `listModels()` |

## Notes

- **One Antigravity sign-in per person.** Don't serve several people from a single
  subscription, and don't deploy this as a shared multi-tenant model.
- Driving the unmodified `agy` harness over ACP is the permitted path in Google's
  Antigravity terms; extracting or pooling OAuth tokens is not. This package never
  reads or replays the token — `agy` owns it.
- `agy` is itself an agent loop, so this is "agy as the brain": it uses its own
  tools rather than your eve tools. `defineAgyPermissionTool` is how you gate them.

## Development

```bash
npm install          # runs prepare -> builds dist
npm test             # node --test against the built dist
npm run build
npm pack --dry-run   # inspect what would be published
```

Releases are wired up. Bump and push, then publish a GitHub release for that tag:

```bash
npm version patch     # or minor / major: commits and tags
git push --follow-tags
```

`.github/workflows/publish.yml` then publishes to npm from the release, with
provenance, using the `NPM_TOKEN` repository secret. Add that secret first
(npm → Access Tokens → Automation, or Granular with publish access).
