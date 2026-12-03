import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { genplatAvailable, genplatModelIds } from "./config.js";

const run = promisify(execFile);

export interface ModelOption {
  /** Stable option key, `"<provider>:<model>"`. */
  readonly key: string;
  readonly provider: "agy" | "genplat";
  readonly model: string;
  readonly label: string;
  readonly group: string;
  /** False when the provider has no credentials configured. */
  readonly available: boolean;
}

const FALLBACK_AGY: ReadonlyArray<readonly [string, string]> = [
  ["gemini-4-neon-high", "Gemini 4 Neon (High)"],
  ["gemini-4-carbon-high", "Gemini 4 Carbon (High)"],
  ["gemini-4-hydrogen-high", "Gemini 4 Hydrogen (High)"],
  ["gemini-3.8-flash-high", "Gemini 3.8 Flash (High)"],
  ["gemini-3.1-pro-high", "Gemini 3.1 Pro (High)"],
];

let cache: { at: number; models: ModelOption[] } | undefined;

/** Agy + GenPlat models for the chat picker. `agy models` is cached for a minute. */
export async function listModels(): Promise<ModelOption[]> {
  if (cache && Date.now() - cache.at < 60_000) return cache.models;
  const models = [...(await agyOptions()), ...genplatOptions()];
  cache = { at: Date.now(), models };
  return models;
}

async function agyOptions(): Promise<ModelOption[]> {
  const customCommand = process.env.AGY_ACP_COMMAND;
  const entries = customCommand ? [] : await readAgyModels();
  const pairs = entries.length > 0 ? entries : FALLBACK_AGY;
  // A custom command (the mock in scripts/) means the model is usable too.
  const available = Boolean(customCommand) || entries.length > 0;
  return pairs.map(([slug, label]) => ({
    key: `agy:${slug}`,
    provider: "agy" as const,
    model: slug,
    label,
    group: "Antigravity",
    available,
  }));
}

async function readAgyModels(): Promise<Array<[string, string]>> {
  try {
    const { stdout } = await run("agy", ["models"], { timeout: 15_000 });
    const parsed: Array<[string, string]> = [];
    for (const line of stdout.split("\n")) {
      const match = /^([a-z0-9][a-z0-9.\-_]*)\s+(.+?)\s*$/.exec(line.trim());
      if (match?.[1] && match[2]) parsed.push([match[1], match[2]]);
    }
    return parsed;
  } catch {
    return [];
  }
}

function genplatOptions(): ModelOption[] {
  const configured = genplatAvailable();
  return genplatModelIds().map((model) => ({
    key: `genplat:${model}`,
    provider: "genplat" as const,
    model,
    label: model,
    group: "GenPlat",
    available: configured,
  }));
}
