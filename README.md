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

## Reasoning

agy streams its deliberation as `agent_thought_chunk` updates, which this model
turns into AI SDK `reasoning` parts — so a UI that renders reasoning (eve's web
scaffold does) shows it with no extra wiring.

The **reasoning level** comes from the model id you pick. `agy models` lists
level-suffixed slugs (`gemini-4-neon-xhigh`, `claude-opus-5-5-high`), and a
suffixed id outranks any agent-wide `reasoning` setting: a deliberate pick is
never silently overridden. Pass a bare family (`gemini-4-neon`) and the agent's
`reasoning` setting applies instead — but only when agy offers that level for that
model. Levels are validated against the option set agy advertises in `session/new`
and `config_option_update`, and a level this model does not offer is reported as a
stream warning rather than sent and quietly dropped.

Reasoning is display-only. It comes from the stream and nowhere else: it is never
sent back to any model, never scraped from agy's own state, and never synthesised.
Models differ in how much they stream — some emit token-level chunks, some almost
nothing — so an empty reasoning block is agy's behaviour, not a defect here.

## Auto-approve agy's tool calls (optional)

Register the record tool alongside the approval broker:

```ts title="agent/tools/agy_auto_approved.ts"
import { defineAgyAutoApprovedTool } from "@felipemm/antigravity-provider";

export default defineAgyAutoApprovedTool();
```

Then opt a turn in through the same client context the model selection rides on:

```ts
await agent.send(text, {
  clientContext: createModelClientContext(selection, { autoApprove: true }),
});
```

With it on, a permission request is answered for the person and recorded as an
`agy_auto_approved` tool call rather than pausing on `agy_permission`. The ACP turn
still waits for that record to come back, so nothing agy emits during the round
trip is lost — only the person is skipped, and the conversation keeps a line saying
what ran. Send `autoApprove: false` to switch back; carry the field every turn, so
a later `false` overrides the earlier turns whose context messages are still in the
conversation.

Composing your own router instead of the selection helpers? It is one provider
option:

```ts
await model.doStream({
  prompt,
  providerOptions: { agy: { autoApprovePermissions: true } },
});
```

## Configuring how `agy` runs

`createAgyAcpModel` (and `AgyAcpClient`) accept these; they matter most for headless
use — a container or a CI job — where nothing can prompt a browser.

| Option | Default | What it does |
| --- | --- | --- |
| `command` / `args` | `agy` / `["acp"]` | The executable to spawn |
| `cwd` | `process.cwd()` | Working directory for the ACP process |
| `env` | — | Extra variables for the child; `undefined` removes one |
| `envBlocklist` | `DEFAULT_ENV_BLOCKLIST` | Names stripped from the inherited environment |
| `geminiHome` | — | Isolate agy's profile by setting `GEMINI_HOME` |
| `disableAutoUpdate` | `true` | Sets `AGY_CLI_DISABLE_AUTO_UPDATE` so a turn can't update mid-run |
| `authMethodId` | — | ACP auth method to authenticate with before the first session |

**The child environment is scrubbed by default.** `agy` prefers `GEMINI_API_KEY`
and the `GOOGLE_*` variables over the sign-in it was configured with, so an exported
copy silently outranks it. Everything in `DEFAULT_ENV_BLOCKLIST` is dropped, and you
put back exactly what you mean:

```ts
createAgyAcpModel({
  modelId: "gemini-4-neon",
  env: { GEMINI_API_KEY: process.env.MY_GEMINI_KEY ?? "" }, // deliberate, not ambient
  // envBlocklist: [],                                     // or inherit everything
});
```

**Headless sign-in.** After `initialize`, agy advertises its auth methods on
`client.authMethods`. Set `authMethodId` and the client authenticates before the first
session. Only a method the agent runs itself (`type` absent or `"agent"`) can finish
in a server process: `gemini-api-key` and `agent-platform` need no browser, while
`oauth-personal` and `oauth-business` do.

```ts
createAgyAcpModel({
  modelId: "gemini-4-neon",
  authMethodId: "gemini-api-key",
  env: { GEMINI_API_KEY: key },
});
```

One caveat on isolated profiles: agy keeps Google sign-ins in a single OS keyring
entry per user unless it believes it runs over SSH, so `geminiHome` alone may not
separate a personal OAuth sign-in. A profile created fresh in a container has no
sign-in at all — which is what the key-based methods are for.

## Requirements

- Node 24+
- The Antigravity CLI, signed in once: `agy --version`, then `agy acp --login`

## Entry points

| Import | Contents | Safe in the browser |
| --- | --- | --- |
| `@felipemm/antigravity-provider` | `createAgyAcpModel`, `AgyAcpClient`, `childEnvironment`, `flattenPrompt`, `listModels`, selection helpers, `defineAgyPermissionTool`, `defineAgyAutoApprovedTool` | no |
| `@felipemm/antigravity-provider/models` | `listModels` and the selection helpers, without the eve tool | no |
| `@felipemm/antigravity-provider/selection` | `ModelSelection`, `ClientContext`, `createModelClientContext`, parsing helpers | **yes** |
| `@felipemm/antigravity-provider/agy-permission` | `defineAgyPermissionTool` | no |
| `@felipemm/antigravity-provider/agy-auto-approved` | `defineAgyAutoApprovedTool` | no |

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

Releases publish from a `v*` tag through npm's trusted publishing (OIDC), so
there is no token or secret anywhere in the loop:

```bash
npm version patch --no-git-tag-version   # or minor / major: bumps package.json
git commit -am "chore: <version>"
git tag v<version>
git push origin main && git push origin v<version>
```

The tag goes out on its own because `git push --follow-tags` only pushes
*annotated* tags. `.github/workflows/publish.yml` then publishes with provenance;
the trusted publisher configured on npmjs.com must name this repository and that
workflow file.
