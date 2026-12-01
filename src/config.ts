/**
 * Runtime configuration, read once from environment variables at startup.
 *
 * Keeping this in one pure function (environment in, plain object out) means the rest of the
 * server never reads `process.env` directly, and tests can build any configuration they need.
 *
 * @module config
 */
import { isValidTimeZone, systemTimeZone } from "./dates.js";

/** Default Lever API root (US data centre). */
export const DEFAULT_BASE_URL = "https://api.lever.co/v1";
/** Default macOS Keychain item (service name) that holds the standard setup's Lever API key. */
export const DEFAULT_KEYCHAIN_SERVICE = "lever-api-key";
/** Default Keychain item for the restricted setup's key (confidential access). */
export const RESTRICTED_KEYCHAIN_SERVICE = "lever-api-key-restricted";

/**
 * Which setup this installation is.
 *
 * - `standard`: for everyone. Confidential records and EEO data linked to names are unavailable,
 *   whatever the other settings or the key allow.
 * - `restricted`: for named recruiting-ops, HR and compliance users. Confidential records and EEO
 *   data linked to names can be turned on with their own settings.
 */
export type Profile = "standard" | "restricted";
/** Default cap on the size of one tool result, in characters. */
export const DEFAULT_MAX_OUTPUT_CHARS = 100_000;
/** Default cap on one document download, in megabytes. */
export const DEFAULT_MAX_DOWNLOAD_MB = 25;

/**
 * True for a value that is really an unfilled placeholder, such as `${user_config.user_email}` left in
 * place by a Claude Desktop extension when an optional setting is blank. Such values count as unset.
 */
export function isPlaceholder(value: string | undefined): boolean {
  return value !== undefined && /^\$\{[^}]+\}$/.test(value.trim());
}

/**
 * Copy of `env` with blank and placeholder-only values removed, so every reader below can treat
 * "missing", "empty" and "unfilled extension setting" the same way.
 */
export function cleanEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v.trim() !== "" && !isPlaceholder(v)));
}

/** Resolved server configuration. */
export interface ServerConfig {
  /** Env: `LEVER_PROFILE` (`standard` or `restricted`). Anything else, or unset, is `standard`. */
  profile: Profile;
  /** Lever API root, without a trailing slash. Env: `LEVER_API_BASE`. */
  baseUrl: string;
  /**
   * Keychain service name for the API key. Env: `LEVER_KEYCHAIN_SERVICE`. Default: `lever-api-key`
   * for the standard setup, `lever-api-key-restricted` for the restricted one.
   */
  keychainService: string;
  /** Tool results longer than this are shortened. Env: `LEVER_MAX_OUTPUT_CHARS`. */
  maxOutputChars: number;
  /** Largest document download accepted, in bytes. Env: `LEVER_MAX_DOWNLOAD_MB` (megabytes). */
  maxDownloadBytes: number;
  /**
   * Whether to register `lever_list_eeo_responses_pii`, which returns EEO answers linked to named
   * candidates. Only in the restricted setup, and only when `LEVER_ENABLE_EEO_PII` is `1`, `true` or `yes`.
   */
  eeoPiiEnabled: boolean;
  /**
   * Include confidential jobs, candidates and requisitions by default (Lever's `confidentiality=all`)
   * on every tool that supports it, including the summary tools. Needs a key created with
   * confidential access; otherwise those calls return 403. Only in the restricted setup, and only
   * when `LEVER_INCLUDE_CONFIDENTIAL` is `1`, `true` or `yes`. A tool's explicit `confidentiality`
   * argument always wins.
   */
  includeConfidential: boolean;
  /**
   * IANA time zone used to read dates without an offset (`2026-03-31` = that whole day there).
   * Env: `LEVER_TIMEZONE`. Default: the machine's zone. Invalid names fall back to the default.
   */
  timeZone: string;
  /**
   * Email of the person using this installation. Optional: when unset, `lever_whoami` asks the
   * user (an MCP form, or in chat) the first time it is needed. Env: `LEVER_USER_EMAIL`.
   */
  userEmail?: string;
  /**
   * File to append a JSON-lines record of each tool call to (tool, time, outcome, Lever ids; no names,
   * emails or text). Env: `LEVER_AUDIT_LOG`. Off when unset.
   */
  auditLogPath?: string;
}

/**
 * Build the server configuration from environment variables, falling back to safe defaults.
 *
 * Blank values and unfilled extension placeholders (`${user_config.…}`) count as unset.
 * Invalid values never throw: a non-numeric or non-positive number falls back to its default, an
 * unknown time zone falls back to the machine's zone, an unknown profile is `standard`, and anything
 * other than an explicit truthy word, in the restricted setup, leaves the EEO PII tool and
 * confidential-by-default off.
 *
 * @param env - Environment to read; defaults to `process.env`.
 */
export function loadConfig(rawEnv: NodeJS.ProcessEnv = process.env): ServerConfig {
  const env = cleanEnv(rawEnv);
  const positive = (raw: string | undefined, fallback: number) => {
    const n = Number(raw);
    return raw !== undefined && raw.trim() !== "" && Number.isFinite(n) && n > 0 ? n : fallback;
  };
  const truthy = (raw: string | undefined) => /^(1|true|yes)$/i.test(raw?.trim() ?? "");
  const profile: Profile = env.LEVER_PROFILE?.trim().toLowerCase() === "restricted" ? "restricted" : "standard";
  const restricted = profile === "restricted";
  const tz = env.LEVER_TIMEZONE?.trim();
  const email = env.LEVER_USER_EMAIL?.trim();
  const audit = env.LEVER_AUDIT_LOG?.trim();
  return {
    baseUrl: (env.LEVER_API_BASE?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, ""),
    profile,
    keychainService: env.LEVER_KEYCHAIN_SERVICE?.trim() || (restricted ? RESTRICTED_KEYCHAIN_SERVICE : DEFAULT_KEYCHAIN_SERVICE),
    maxOutputChars: Math.floor(positive(env.LEVER_MAX_OUTPUT_CHARS, DEFAULT_MAX_OUTPUT_CHARS)),
    maxDownloadBytes: Math.floor(positive(env.LEVER_MAX_DOWNLOAD_MB, DEFAULT_MAX_DOWNLOAD_MB) * 1_048_576),
    // The standard setup can never turn these on, whatever the environment says.
    eeoPiiEnabled: restricted && truthy(env.LEVER_ENABLE_EEO_PII),
    includeConfidential: restricted && truthy(env.LEVER_INCLUDE_CONFIDENTIAL),
    timeZone: tz && isValidTimeZone(tz) ? tz : systemTimeZone(),
    userEmail: email || undefined,
    auditLogPath: audit || undefined,
  };
}
