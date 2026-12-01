/**
 * Runtime configuration, read once from environment variables at startup.
 *
 * Keeping this in one pure function (environment in, plain object out) means the rest of the
 * server never reads `process.env` directly, and tests can build any configuration they need.
 *
 * @module config
 */

/** Default Lever API root (US data centre). */
export const DEFAULT_BASE_URL = "https://api.lever.co/v1";
/** Default macOS Keychain item (service name) that holds the Lever API key. */
export const DEFAULT_KEYCHAIN_SERVICE = "lever-api-key";
/** Default cap on the size of one tool result, in characters. */
export const DEFAULT_MAX_OUTPUT_CHARS = 100_000;

/** Resolved server configuration. */
export interface ServerConfig {
  /** Lever API root, without a trailing slash. Env: `LEVER_API_BASE`. */
  baseUrl: string;
  /** Keychain service name for the API key. Env: `LEVER_KEYCHAIN_SERVICE`. */
  keychainService: string;
  /** Tool results longer than this are truncated with a notice. Env: `LEVER_MAX_OUTPUT_CHARS`. */
  maxOutputChars: number;
  /**
   * Whether to register `lever_list_eeo_responses_pii`, which returns EEO answers linked to named
   * candidates. Off unless `LEVER_ENABLE_EEO_PII` is `1`, `true` or `yes`.
   */
  eeoPiiEnabled: boolean;
}

/**
 * Build the server configuration from environment variables, falling back to safe defaults.
 *
 * Invalid values never throw: a non-numeric or non-positive `LEVER_MAX_OUTPUT_CHARS` falls back
 * to the default, and anything other than an explicit truthy word leaves the EEO PII tool off.
 *
 * @param env - Environment to read; defaults to `process.env`.
 * @returns The resolved configuration.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const max = Number(env.LEVER_MAX_OUTPUT_CHARS);
  return {
    baseUrl: (env.LEVER_API_BASE?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, ""),
    keychainService: env.LEVER_KEYCHAIN_SERVICE?.trim() || DEFAULT_KEYCHAIN_SERVICE,
    maxOutputChars: Number.isFinite(max) && max > 0 ? Math.floor(max) : DEFAULT_MAX_OUTPUT_CHARS,
    eeoPiiEnabled: /^(1|true|yes)$/i.test(env.LEVER_ENABLE_EEO_PII?.trim() ?? ""),
  };
}
