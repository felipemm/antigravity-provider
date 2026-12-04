import type { LanguageModelV4CallOptions } from "@ai-sdk/provider";
import type { SessionConfigOption } from "./client.js";

/**
 * The reasoning levels agy accepts for its `thought_level` option, in
 * increasing order. These are the option *values*; agy's display labels differ
 * (it labels the `xhigh` value "Extra"), so match on values, never on names.
 */
export const THOUGHT_LEVELS = ["low", "medium", "high", "xhigh"] as const;

export type ThoughtLevel = (typeof THOUGHT_LEVELS)[number];

/** ACP config option id for the model family. */
export const MODEL_OPTION = "model";

/** ACP config option id for the reasoning level. */
export const THOUGHT_LEVEL_OPTION = "thought_level";

function isThoughtLevel(value: string): value is ThoughtLevel {
  return (THOUGHT_LEVELS as readonly string[]).includes(value);
}

/**
 * The agent's `reasoning` setting mapped onto agy's vocabulary. eve's `"max"` has
 * no agy equivalent, and a provider default means "let agy decide".
 */
export function thoughtLevelFor(
  reasoning: LanguageModelV4CallOptions["reasoning"],
): ThoughtLevel | undefined {
  switch (reasoning) {
    case "minimal":
    case "low":
      return "low";
    case "medium":
      return "medium";
    case "high":
      return "high";
    case "xhigh":
      return "xhigh";
    default:
      return undefined;
  }
}

/**
 * The level a picked model id already names, e.g. `claude-opus-5-5-high`. agy
 * accepts these level-suffixed aliases, and they are how the chat's model picker
 * chooses a level — so a picked id outranks any agent-wide setting.
 */
export function levelInModelId(modelId: string): ThoughtLevel | undefined {
  const suffix = modelId.slice(modelId.lastIndexOf("-") + 1);
  return isThoughtLevel(suffix) ? suffix : undefined;
}

/** The levels agy advertised for the session's model; empty if it exposes none. */
export function offeredLevels(advertised: readonly SessionConfigOption[]): ThoughtLevel[] {
  const option = advertised.find((candidate) => candidate.id === THOUGHT_LEVEL_OPTION);
  const values = (option?.options ?? []).map((candidate) => candidate.value);
  return values.filter(isThoughtLevel);
}

export type LevelDecision =
  | { kind: "set"; level: ThoughtLevel }
  | {
      kind: "skip";
      reason: "model-id-names-level" | "model-offers-no-levels" | "no-eve-equivalent";
    }
  | { kind: "not-offered"; wanted: ThoughtLevel; offered: readonly ThoughtLevel[] };

/**
 * Which reasoning level to ask agy for, if any.
 *
 * The picked model id wins over the agent's `reasoning` setting, and a level that
 * this model does not offer is reported rather than sent — agy rejects per-model
 * levels, and a swallowed rejection is how the level silently stopped applying.
 */
export function decideThoughtLevel(input: {
  modelId: string;
  reasoning: LanguageModelV4CallOptions["reasoning"];
  advertised: readonly SessionConfigOption[];
}): LevelDecision {
  if (levelInModelId(input.modelId) !== undefined) {
    return { kind: "skip", reason: "model-id-names-level" };
  }

  const offered = offeredLevels(input.advertised);
  if (offered.length === 0) return { kind: "skip", reason: "model-offers-no-levels" };

  const wanted = thoughtLevelFor(input.reasoning);
  if (!wanted) return { kind: "skip", reason: "no-eve-equivalent" };
  if (!offered.includes(wanted)) return { kind: "not-offered", wanted, offered };

  return { kind: "set", level: wanted };
}
