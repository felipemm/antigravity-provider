/**
 * The environment we hand to the `agy acp` child process.
 *
 * Inheriting the parent environment wholesale is how a vendor CLI silently uses a
 * credential nobody configured: `agy` prefers `GEMINI_API_KEY` / `GOOGLE_*` from the
 * environment over the sign-in it was told to use, so a stale export shadows the
 * real one. We therefore start from the host environment minus a blocklist, and
 * callers add back exactly what they mean through `env`.
 *
 * The names below follow the sequence the Antigravity CLI itself documents for a
 * headless session (verified against t3code's `antigravityAuthSupport`).
 */
export const DEFAULT_ENV_BLOCKLIST: readonly string[] = [
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "AGY_ACP_CCPA_PROJECT",
  "AGY_ACP_ENABLE_OAUTH",
  "AGY_ACP_FORCE_FILE_STORAGE",
  "AGY_CLI_DISABLE_AUTO_UPDATE",
  "GEMINI_HOME",
];

/** How the child environment should be built. */
export interface ChildEnvironmentOptions {
  /**
   * Extra variables for the child. A string sets one; `undefined` removes one that
   * survived the blocklist. Entries here win over both the host environment and the
   * defaults below, so this is the escape hatch for a setup that really does
   * authenticate through the environment.
   */
  env?: Record<string, string | undefined>;
  /**
   * Names removed from the inherited environment. Defaults to
   * {@link DEFAULT_ENV_BLOCKLIST}; pass `[]` to inherit everything.
   */
  envBlocklist?: readonly string[];
  /**
   * agy keeps Google sign-ins in one OS keyring entry per user unless it is told
   * otherwise, so a separate profile needs a separate home and file-backed storage.
   * Sets `GEMINI_HOME`.
   */
  geminiHome?: string;
  /** Set `AGY_CLI_DISABLE_AUTO_UPDATE`; defaults to `true` so a turn cannot update mid-run. */
  disableAutoUpdate?: boolean;
}

/**
 * Build the child environment: host environment, minus the blocklist, plus our
 * defaults, plus whatever the caller asked for.
 */
export function childEnvironment(
  host: NodeJS.ProcessEnv,
  options: ChildEnvironmentOptions = {},
): NodeJS.ProcessEnv {
  const blocked = new Set(
    (options.envBlocklist ?? DEFAULT_ENV_BLOCKLIST).map((name) => name.toUpperCase()),
  );

  const environment: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(host)) {
    // Windows compares environment keys case-insensitively, so match the same way.
    if (value === undefined || blocked.has(name.toUpperCase())) continue;
    environment[name] = value;
  }

  // A brand-new profile otherwise lands in the machine-wide keyring, where a second
  // account would share (and then overwrite) the first one's sign-in.
  if (options.geminiHome !== undefined) environment.GEMINI_HOME = options.geminiHome;

  if (options.disableAutoUpdate !== false) environment.AGY_CLI_DISABLE_AUTO_UPDATE = "true";

  for (const [name, value] of Object.entries(options.env ?? {})) {
    if (value === undefined) delete environment[name];
    else environment[name] = value;
  }

  return environment;
}
