import { describe, expect, it } from "vitest";
import { errorResult, hintFor, isListEnvelope, okResult, pickFields, projectFields } from "../src/format.js";
import { DownloadTooLargeError, LeverApiError } from "../src/lever.js";

const text = (r: { content: unknown[] }) => (r.content[0] as { text: string }).text;

describe("field selection", () => {
  it("pickFields keeps id plus the requested fields", () => {
    expect(pickFields({ id: "1", name: "A", email: "a@x", phones: [] }, ["name"])).toEqual({ id: "1", name: "A" });
    expect(pickFields({ name: "A" }, ["name", "missing"])).toEqual({ name: "A" });
    expect(pickFields("text", ["x"])).toBe("text");
    expect(pickFields([1, 2], ["x"])).toEqual([1, 2]);
  });
  it("projectFields works on list envelopes, single-record envelopes and bare records", () => {
    const list = { data: [{ id: "1", a: 1, b: 2 }], hasNext: true, next: "c" };
    expect(projectFields(list, ["a"])).toEqual({ data: [{ id: "1", a: 1 }], hasNext: true, next: "c" });
    expect(projectFields({ data: { id: "1", a: 1, b: 2 } }, ["b"])).toEqual({ data: { id: "1", b: 2 } });
    expect(projectFields({ id: "1", a: 1, b: 2 }, ["a"])).toEqual({ id: "1", a: 1 });
  });
  it("leaves values alone without fields", () => {
    const v = { data: [{ a: 1 }] };
    expect(projectFields(v, undefined)).toBe(v);
    expect(projectFields(v, [])).toBe(v);
  });
  it("isListEnvelope", () => {
    expect(isListEnvelope({ data: [] })).toBe(true);
    expect(isListEnvelope({ data: {} })).toBe(false);
    expect(isListEnvelope(null)).toBe(false);
  });
});

describe("okResult", () => {
  it("returns pretty JSON as a single text block", () => {
    const r = okResult({ a: 1 }, 1000);
    expect(r.isError).toBeUndefined();
    expect(text(r)).toBe('{\n  "a": 1\n}');
  });

  it("handles undefined values", () => {
    expect(text(okResult(undefined, 100))).toBe("null");
  });

  it("drops whole records from a list to fit, keeping valid JSON and the cursor", () => {
    const data = Array.from({ length: 50 }, (_, i) => ({ id: `r${i}`, text: "x".repeat(100) }));
    const r = okResult({ data, next: "c2", hasNext: true }, 2000);
    const out = JSON.parse(text(r));
    expect(text(r).length).toBeLessThanOrEqual(2000);
    expect(out.data.length).toBeGreaterThan(0);
    expect(out.data.length).toBeLessThan(50);
    expect(out.data[0]).toEqual(data[0]);
    expect(out.next).toBe("c2");
    expect(out.truncated).toMatchObject({ returned: out.data.length, omitted: 50 - out.data.length });
    expect(out.truncated.note).toMatch(/smaller `limit`.*`fields`/);
  });

  it("returns the largest number of records that fits", () => {
    const data = Array.from({ length: 30 }, (_, i) => ({ id: `r${i}`, text: "y".repeat(60) }));
    const limit = 1500;
    const out = JSON.parse(text(okResult({ data }, limit)));
    const plusOne = JSON.stringify({ data: data.slice(0, out.data.length + 1), truncated: out.truncated }, null, 2);
    expect(plusOne.length).toBeGreaterThan(limit - 50);
  });

  it("falls back to a preview when even one record is too big", () => {
    const r = okResult({ data: [{ id: "1", text: "z".repeat(5000) }] }, 800);
    const out = JSON.parse(text(r));
    expect(out.truncated).toBe(true);
    expect(out.preview.startsWith("{\n")).toBe(true);
    expect(text(r).length).toBeLessThanOrEqual(800);
  });

  it("previews non-list values as valid JSON within the limit", () => {
    const r = okResult({ big: '"quoted"'.repeat(400) }, 600);
    const out = JSON.parse(text(r));
    expect(out).toMatchObject({ truncated: true });
    expect(out.note).toMatch(/Output limit of 600/);
    expect(text(r).length).toBeLessThanOrEqual(600);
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
  it("explains oversized downloads", () => {
    expect(text(errorResult(new DownloadTooLargeError(1_048_576, 3_145_728)))).toBe(
      "Error: File is 3.0 MB, over the 1.0 MB download limit (LEVER_MAX_DOWNLOAD_MB).",
    );
  });
  it("wraps plain errors and non-errors without stack traces", () => {
    expect(text(errorResult(new Error("bad input")))).toBe("Error: bad input");
    expect(text(errorResult("weird"))).toBe("Error: weird");
  });
});
