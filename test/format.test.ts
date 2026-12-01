import { describe, expect, it } from "vitest";
import { errorResult, hintFor, okResult, toMs } from "../src/format.js";
import { LeverApiError } from "../src/lever.js";

const text = (r: { content: unknown[] }) => (r.content[0] as { text: string }).text;

describe("toMs", () => {
  it("passes through undefined and empty input", () => {
    expect(toMs(undefined)).toBeUndefined();
    expect(toMs("")).toBeUndefined();
  });
  it("keeps numbers and numeric strings as epoch ms", () => {
    expect(toMs(1_700_000_000_000)).toBe(1_700_000_000_000);
    expect(toMs("1700000000000")).toBe(1_700_000_000_000);
  });
  it("parses ISO-8601 dates and date-times", () => {
    expect(toMs("2026-03-01T00:00:00Z")).toBe(Date.UTC(2026, 2, 1));
    expect(toMs("2026-03-01T09:30:00Z")).toBe(Date.UTC(2026, 2, 1, 9, 30));
  });
  it("rejects unparseable dates with the bad value in the message", () => {
    expect(() => toMs("next tuesday")).toThrow(/Unrecognised date: "next tuesday"/);
  });
});

describe("okResult", () => {
  it("returns pretty JSON as a single text block", () => {
    const r = okResult({ a: 1 }, 1000);
    expect(r.isError).toBeUndefined();
    expect(text(r)).toBe('{\n  "a": 1\n}');
  });
  it("truncates oversized output and says how to narrow it", () => {
    const r = okResult({ big: "x".repeat(500) }, 100);
    expect(text(r).startsWith('{\n  "big": "xxxx')).toBe(true);
    expect(text(r)).toMatch(/truncated at 100 chars/);
    expect(text(r).length).toBeLessThan(250);
  });
  it("handles undefined values", () => {
    expect(text(okResult(undefined, 100))).toBe("null");
  });
});

describe("errorResult", () => {
  it.each([
    [401, /API key was rejected.*npm run save-key/],
    [403, /lacks permission/],
    [404, /not found\. Check the id/],
  ])("maps Lever %i errors with a remediation hint", (status, hint) => {
    const r = errorResult(new LeverApiError(status, "Code", "msg", "/v1/x"));
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(new RegExp(`^Lever API error ${status} Code on /v1/x: msg`));
    expect(text(r)).toMatch(hint);
  });
  it("gives no hint for other statuses", () => {
    expect(hintFor(500)).toBe("");
    expect(text(errorResult(new LeverApiError(500, "Boom", "down", "/v1/x")))).toBe("Lever API error 500 Boom on /v1/x: down");
  });
  it("wraps plain errors and non-errors without stack traces", () => {
    expect(text(errorResult(new Error("bad input")))).toBe("Error: bad input");
    expect(text(errorResult("weird"))).toBe("Error: weird");
  });
});
