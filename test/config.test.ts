import { describe, expect, it } from "vitest";
import {
  DEFAULT_BASE_URL,
  DEFAULT_KEYCHAIN_SERVICE,
  DEFAULT_MAX_DOWNLOAD_MB,
  DEFAULT_MAX_OUTPUT_CHARS,
  loadConfig,
} from "../src/config.js";
import { systemTimeZone } from "../src/dates.js";

describe("loadConfig", () => {
  it("uses safe defaults for an empty environment", () => {
    expect(loadConfig({})).toEqual({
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
  ])("LEVER_ENABLE_EEO_PII and LEVER_INCLUDE_CONFIDENTIAL=%j → %j", (v, expected) => {
    expect(loadConfig({ LEVER_ENABLE_EEO_PII: v }).eeoPiiEnabled).toBe(expected);
    expect(loadConfig({ LEVER_INCLUDE_CONFIDENTIAL: v }).includeConfidential).toBe(expected);
  });
});
