import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface ModelOption {
  /** Stable option key, `"agy:<slug>"`. */
  readonly key: string;
  readonly provider: "agy";
  readonly model: string;
  readonly label: string;
  readonly group: string;
  /** False when the Antigravity CLI is not usable from this process. */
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

/**
 * Antigravity models for a picker, from `agy models` (cached for a minute).
 * Falls back to a short built-in list when the CLI cannot be reached.
 */
export async function listModels(): Promise<ModelOption[]> {
  if (cache && Date.now() - cache.at < 60_000) return cache.models;

  const models = await agyOptions();
  cache = { at: Date.now(), models };

  return models;
}

async function agyOptions(): Promise<ModelOption[]> {
  const customCommand = process.env.AGY_ACP_COMMAND;
  const entries = customCommand ? [] : await readAgyModels();
  const pairs = entries.length > 0 ? entries : FALLBACK_AGY;
  // A custom command (a mock, or a wrapper) means the model is usable too.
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
