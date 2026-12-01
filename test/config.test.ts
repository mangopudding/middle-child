import { describe, expect, it } from "vitest";
import { DEFAULT_BASE_URL, DEFAULT_KEYCHAIN_SERVICE, DEFAULT_MAX_OUTPUT_CHARS, loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("uses safe defaults for an empty environment", () => {
    expect(loadConfig({})).toEqual({
      baseUrl: DEFAULT_BASE_URL,
      keychainService: DEFAULT_KEYCHAIN_SERVICE,
      maxOutputChars: DEFAULT_MAX_OUTPUT_CHARS,
      eeoPiiEnabled: false,
    });
  });

  it("reads overrides and strips trailing slashes from the base URL", () => {
    const c = loadConfig({
      LEVER_API_BASE: "https://api.eu.lever.co/v1//",
      LEVER_KEYCHAIN_SERVICE: "other-item",
      LEVER_MAX_OUTPUT_CHARS: "5000",
    });
    expect(c.baseUrl).toBe("https://api.eu.lever.co/v1");
    expect(c.keychainService).toBe("other-item");
    expect(c.maxOutputChars).toBe(5000);
  });

  it.each(["0", "-5", "abc", ""])("falls back to the default output limit for %j", (v) => {
    expect(loadConfig({ LEVER_MAX_OUTPUT_CHARS: v }).maxOutputChars).toBe(DEFAULT_MAX_OUTPUT_CHARS);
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
  ])("LEVER_ENABLE_EEO_PII=%j → %j", (v, expected) => {
    expect(loadConfig({ LEVER_ENABLE_EEO_PII: v }).eeoPiiEnabled).toBe(expected);
  });
});
