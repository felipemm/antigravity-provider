# @felipemm/antigravity-provider

Run an [eve](https://github.com/vercel/eve) agent on **Google Antigravity** through
the local `agy` CLI over the Agent Client Protocol (ACP). No API key, no OAuth
token handling: `agy` keeps its own Google sign-in and the harness stays
unmodified.

```
your eve app ──▶ eve agent ──▶ @felipemm/antigravity-provider ──▶ `agy acp` over stdio
```

## Install

```bash
pnpm add @felipemm/antigravity-provider
```

`eve`, `zod`, and `@ai-sdk/provider` are optional peers: install them if you use
the tool factory (a normal eve project already has all three).

## Use it in an eve project

**1. Set the model** — `agent/agent.ts`:

```ts
import { defineAgent } from "eve";
import { createAgyAcpModel } from "@felipemm/antigravity-provider";

export default defineAgent({
  model: createAgyAcpModel({
    modelId: process.env.AGY_MODEL ?? "gemini-4-neon-high",
    // Override for a mock or a wrapper; the default is `agy acp`.
    command: process.env.AGY_ACP_COMMAND,
    args: process.env.AGY_ACP_ARGS?.split(" ").filter(Boolean),
  }),
  // agy model ids are not in eve's AI Gateway catalog.
  modelContextWindowTokens: 200_000,
  reasoning: "high",
});
```

**2. Broker agy's tool permissions** — `agent/tools/agy_permission.ts`:

```ts
import { defineAgyPermissionTool } from "@felipemm/antigravity-provider";

export default defineAgyPermissionTool();
```

Without this file, agy still runs its own tools, but nobody is asked first. With
it, every permission request pauses the turn for Approve/Deny in whatever UI your
channel exposes, and the same ACP turn resumes afterwards.

**3. List models for a picker (optional)** — `app/api/models/route.ts`:

```ts
import { listModels } from "@felipemm/antigravity-provider/models";

export async function GET() {
  return Response.json({ models: await listModels() });
}
```

`listModels()` runs `agy models` (cached for a minute) and falls back to a short
built-in list. Each entry is `{ key, provider, model, label, group, available }`.

## Choose the model per turn (optional)

The package exports the selection contract, so a picker can change models
mid-session without any server state. The client puts the choice in eve's
per-turn `clientContext`:

```ts
// client component — browser-safe entry point, no Node imports
import { createModelClientContext, type ModelSelection } from "@felipemm/antigravity-provider/selection";

await agent.send(text, { clientContext: createModelClientContext({ provider: "agy", model: slug }) });
```

On the agent side, pick the model instance from that selection before the call.
`createAgyAcpModel` instances are cheap and cached by slug:

```ts
// agent/agent.ts
import { createAgyAcpModel, readModelSelection, stripClientContext } from "@felipemm/antigravity-provider";
import type { LanguageModelV4 } from "@ai-sdk/provider";

const models = new Map<string, LanguageModelV4>();
const modelFor = (slug: string) => {
  let model = models.get(slug);
  if (!model) {
    model = createAgyAcpModel({ modelId: slug });
    models.set(slug, model);
  }
  return model;
};

export default defineAgent({
  model: {
    specificationVersion: "v4",
    provider: "agy",
    modelId: "router",
    supportedUrls: {},
    doGenerate: (call) =>
      modelFor(readModelSelection(call.prompt)?.model ?? "gemini-4-neon-high").doGenerate({
        ...call,
        prompt: stripClientContext(call.prompt),
      }),
    doStream: (call) =>
      modelFor(readModelSelection(call.prompt)?.model ?? "gemini-4-neon-high").doStream({
        ...call,
        prompt: stripClientContext(call.prompt),
      }),
  },
});
```

Other providers compose the same way: route to your own instance when the
selection names it, and delegate to Antigravity otherwise.

## Requirements

- Node 24+
- The Antigravity CLI, signed in once: `agy --version`, then `agy acp --login`

## Entry points

| Import | Contents | Safe in the browser |
| --- | --- | --- |
| `@felipemm/antigravity-provider` | `createAgyAcpModel`, `AgyAcpClient`, `flattenPrompt`, `listModels`, selection helpers, `defineAgyPermissionTool` | no |
| `@felipemm/antigravity-provider/models` | `listModels` and the selection helpers, without the eve tool | no |
| `@felipemm/antigravity-provider/selection` | `ModelSelection`, `createModelClientContext`, parsing helpers | **yes** |
| `@felipemm/antigravity-provider/agy-permission` | `defineAgyPermissionTool` | no |

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `AGY_ACP_COMMAND` | `agy` | executable to spawn |
| `AGY_ACP_ARGS` | `acp` | arguments after the executable |
| `AGY_ACP_CWD` | `process.cwd()` | `session/new.cwd` |
| `AGY_CONTEXT_WINDOW_TOKENS` | `200000` | reported to eve |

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
npm pack --dry-run   # inspect what would be published
```

Releases are wired up. Bump and push, then publish a GitHub release for that tag:

```bash
npm version patch     # or minor / major: commits and tags
git push --follow-tags
```

`.github/workflows/publish.yml` then publishes to npm from the release, with
provenance, using the `NPM_TOKEN` repository secret. Add that secret first.
