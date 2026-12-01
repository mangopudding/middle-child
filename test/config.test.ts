import { describe, expect, it } from "vitest";
import {
  DEFAULT_BASE_URL,
  DEFAULT_KEYCHAIN_SERVICE,
  DEFAULT_MAX_DOWNLOAD_MB,
  DEFAULT_MAX_OUTPUT_CHARS,
  loadConfig,
  RESTRICTED_KEYCHAIN_SERVICE,
  cleanEnv,
  isPlaceholder,
} from "../src/config.js";
import { systemTimeZone } from "../src/dates.js";

describe("loadConfig", () => {
  it("uses safe defaults for an empty environment", () => {
    expect(loadConfig({})).toEqual({
      profile: "standard",
      baseUrl: DEFAULT_BASE_URL,
      keychainService: DEFAULT_KEYCHAIN_SERVICE,
      maxOutputChars: DEFAULT_MAX_OUTPUT_CHARS,
      maxDownloadBytes: DEFAULT_MAX_DOWNLOAD_MB * 1_048_576,
      eeoPiiEnabled: false,
      includeConfidential: false,
      timeZone: systemTimeZone(),
      userEmail: undefined,
      auditLogPath: undefined,
    });
  });

  it("reads overrides and strips trailing slashes from the base URL", () => {
    const c = loadConfig({
      LEVER_API_BASE: "https://api.eu.lever.co/v1//",
      LEVER_KEYCHAIN_SERVICE: "other-item",
      LEVER_MAX_OUTPUT_CHARS: "5000",
      LEVER_MAX_DOWNLOAD_MB: "2.5",
      LEVER_TIMEZONE: "Europe/London",
      LEVER_USER_EMAIL: "  me@example.com ",
      LEVER_AUDIT_LOG: "/tmp/audit.jsonl",
    });
    expect(c).toMatchObject({
      baseUrl: "https://api.eu.lever.co/v1",
      keychainService: "other-item",
      maxOutputChars: 5000,
      maxDownloadBytes: 2_621_440,
      timeZone: "Europe/London",
      userEmail: "me@example.com",
      auditLogPath: "/tmp/audit.jsonl",
    });
  });

  it.each(["0", "-5", "abc", "", " "])("falls back to default limits for %j", (v) => {
    const c = loadConfig({ LEVER_MAX_OUTPUT_CHARS: v, LEVER_MAX_DOWNLOAD_MB: v });
    expect(c.maxOutputChars).toBe(DEFAULT_MAX_OUTPUT_CHARS);
    expect(c.maxDownloadBytes).toBe(DEFAULT_MAX_DOWNLOAD_MB * 1_048_576);
  });

  it("ignores an unknown time zone and empty optional values", () => {
    const c = loadConfig({ LEVER_TIMEZONE: "Not/AZone", LEVER_USER_EMAIL: " ", LEVER_AUDIT_LOG: "" });
    expect(c.timeZone).toBe(systemTimeZone());
    expect(c.userEmail).toBeUndefined();
    expect(c.auditLogPath).toBeUndefined();
  });

  it.each([
    ["true", true],
    ["TRUE", true],
    ["1", true],
    ["yes", true],
    ["false", false],
    ["0", false],
    ["on", false],
    [undefined, false],
  ])("restricted setup: LEVER_ENABLE_EEO_PII and LEVER_INCLUDE_CONFIDENTIAL=%j → %j", (v, expected) => {
    expect(loadConfig({ LEVER_PROFILE: "restricted", LEVER_ENABLE_EEO_PII: v }).eeoPiiEnabled).toBe(expected);
    expect(loadConfig({ LEVER_PROFILE: "restricted", LEVER_INCLUDE_CONFIDENTIAL: v }).includeConfidential).toBe(expected);
  });

  it("the standard setup ignores the sensitive switches", () => {
    const c = loadConfig({ LEVER_ENABLE_EEO_PII: "true", LEVER_INCLUDE_CONFIDENTIAL: "true" });
    expect(c).toMatchObject({ profile: "standard", eeoPiiEnabled: false, includeConfidential: false });
  });

  it.each([
    ["restricted", "restricted"],
    [" RESTRICTED ", "restricted"],
    ["standard", "standard"],
    ["admin", "standard"],
    ["", "standard"],
  ])("LEVER_PROFILE=%j → %s", (v, expected) => {
    expect(loadConfig({ LEVER_PROFILE: v }).profile).toBe(expected);
  });

  it("uses a separate Keychain item per setup unless one is named", () => {
    expect(loadConfig({}).keychainService).toBe(DEFAULT_KEYCHAIN_SERVICE);
    expect(loadConfig({ LEVER_PROFILE: "restricted" }).keychainService).toBe(RESTRICTED_KEYCHAIN_SERVICE);
    expect(loadConfig({ LEVER_PROFILE: "restricted", LEVER_KEYCHAIN_SERVICE: "x" }).keychainService).toBe("x");
  });
});

describe("extension placeholders", () => {
  it("recognises unfilled ${...} placeholders", () => {
    expect(isPlaceholder("${user_config.user_email}")).toBe(true);
    expect(isPlaceholder(" ${user_config.x} ")).toBe(true);
    expect(isPlaceholder("me@x.com")).toBe(false);
    expect(isPlaceholder("${a} and ${b}")).toBe(false);
    expect(isPlaceholder(undefined)).toBe(false);
  });
  it("cleanEnv drops blank and placeholder values", () => {
    expect(cleanEnv({ A: "1", B: "", C: "  ", D: "${user_config.d}", E: undefined })).toEqual({ A: "1" });
  });
  it("treats unfilled optional extension settings as unset", () => {
    const c = loadConfig({
      LEVER_PROFILE: "restricted",
      LEVER_USER_EMAIL: "${user_config.user_email}",
      LEVER_TIMEZONE: "${user_config.time_zone}",
      LEVER_INCLUDE_CONFIDENTIAL: "${user_config.include_confidential}",
    });
    expect(c).toMatchObject({ profile: "restricted", userEmail: undefined, timeZone: systemTimeZone(), includeConfidential: false });
  });
  it("an unfilled profile placeholder falls back to standard", () => {
    expect(loadConfig({ LEVER_PROFILE: "${user_config.profile}" }).profile).toBe("standard");
  });
});
