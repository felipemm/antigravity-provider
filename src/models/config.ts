/**
 * GenPlat configuration. Kept free of AI SDK imports so build-time code (the
 * Vite config) can read it without bundling the provider.
 */
export interface GenplatConfig {
  readonly baseURL: string;
  readonly apiKey: string;
}

export function readGenplatConfig(): GenplatConfig | undefined {
  const baseURL =
    process.env.GENPLAT_BASE_URL ??
    process.env.LITELLM_PROXY_API_BASE ??
    process.env.OPENAI_BASE_URL;
  if (!baseURL) return undefined;
  const apiKey =
    process.env.GENPLAT_API_KEY ??
    process.env.REQUESTER_TOKEN ??
    process.env.LITELLM_PROXY_API_KEY ??
    process.env.OPENAI_API_KEY ??
    "unused";
  return { baseURL, apiKey };
}

/** Models offered for GenPlat in the picker: GENPLAT_MODELS, else a default. */
export function genplatModelIds(): string[] {
  const configured = process.env.GENPLAT_MODELS?.split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (configured && configured.length > 0) return configured;
  return [process.env.GENPLAT_MODEL ?? "deepseek-v4-flash-official"];
}

/** Whether GenPlat credentials are present in this process. */
export function genplatAvailable(): boolean {
  return readGenplatConfig() !== undefined;
}
