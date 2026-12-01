/**
 * Shaping tool output: field selection, size limits, and MCP result/error wrapping.
 *
 * Every result is valid JSON, even when it had to be shortened, so the model never has to read a
 * record that was cut in half.
 *
 * @module format
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { LeverApiError } from "./lever.js";

type Json = Record<string, unknown>;

/** True for Lever's list envelope `{ data: [...] }`. */
export function isListEnvelope(value: unknown): value is { data: unknown[] } & Json {
  return !!value && typeof value === "object" && Array.isArray((value as Json).data);
}

/** Copy only `fields` (plus `id`, always kept) from a record. Non-objects pass through. */
export function pickFields(record: unknown, fields: readonly string[]): unknown {
  if (!record || typeof record !== "object" || Array.isArray(record)) return record;
  const src = record as Json;
  const out: Json = {};
  for (const f of ["id", ...fields]) if (f in src) out[f] = src[f];
  return out;
}

/**
 * Apply a `fields` selection to a tool result: to each record of a list envelope (`{data: [...]}`),
 * to the record inside a single-record envelope (`{data: {...}}`, Lever's shape for single GETs),
 * or to a bare record. With no fields, the value is returned unchanged.
 */
export function projectFields(value: unknown, fields: readonly string[] | undefined): unknown {
  if (!fields?.length) return value;
  if (isListEnvelope(value)) return { ...value, data: value.data.map((r) => pickFields(r, fields)) };
  const data = (value as Json | null)?.data;
  if (data && typeof data === "object") return { ...(value as Json), data: pickFields(data, fields) };
  return pickFields(value, fields);
}

const pretty = (v: unknown) => JSON.stringify(v, null, 2) ?? "null";

/**
 * Wrap a successful value as an MCP text result containing pretty-printed JSON, within `maxChars`.
 *
 * When the JSON is too long:
 * - **List envelopes** keep as many whole records as fit and add a `truncated` object saying how many
 *   were left out and how to get them (smaller `limit`, or `fields`).
 * - **Anything else** becomes `{ truncated: true, note, preview }`, where `preview` is the start of
 *   the original JSON as a string.
 *
 * Either way the output is valid JSON.
 */
export function okResult(value: unknown, maxChars: number): CallToolResult {
  const full = pretty(value);
  if (full.length <= maxChars) return text(full);

  if (isListEnvelope(value)) {
    const total = value.data.length;
    const build = (k: number) =>
      pretty({
        ...value,
        data: value.data.slice(0, k),
        truncated: {
          returned: k,
          omitted: total - k,
          note:
            `Output limit of ${maxChars} characters reached, so ${total - k} of ${total} records were left out. ` +
            `Ask again with a smaller \`limit\` (about ${Math.max(1, k)}) or with \`fields\` to return fewer fields per record. ` +
            "The `next` cursor continues after the left-out records, not from them.",
        },
      });
    // Largest k whose output fits (binary search; output length grows with k).
    let lo = 0;
    let hi = total;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (build(mid).length <= maxChars) lo = mid;
      else hi = mid - 1;
    }
    if (lo > 0) return text(build(lo));
  }

  const note =
    `Output limit of ${maxChars} characters reached; showing the start of the result only. ` +
    "Narrow the request (filters, smaller `limit`, or `fields`).";
  let previewLen = Math.max(0, maxChars - note.length - 100);
  let out = pretty({ truncated: true, note, preview: full.slice(0, previewLen) });
  while (out.length > maxChars && previewLen > 0) {
    previewLen = Math.floor(previewLen * 0.8);
    out = pretty({ truncated: true, note, preview: full.slice(0, previewLen) });
  }
  return text(out);
}

const text = (t: string): CallToolResult => ({ content: [{ type: "text", text: t }] });

/** Hint appended to Lever API errors so the model (and user) know what to do next. */
export function hintFor(status: number): string {
  switch (status) {
    case 401:
      return " — the API key was rejected. Re-save it with `npm run save-key`.";
    case 403:
      return (
        " — the key lacks permission for this endpoint, or confidential access. A Lever Super Admin can change endpoint " +
        "permissions; confidential access needs a new key. If LEVER_INCLUDE_CONFIDENTIAL is on, retry with confidentiality='non-confidential'."
      );
    case 404:
      return " — not found. Check the id.";
    default:
      return "";
  }
}

/**
 * Turn any thrown value into an MCP error result (`isError: true`).
 *
 * Lever API errors keep their status, code and path plus a remediation hint; oversized downloads
 * say what the limit is; other errors keep only their message. Stack traces are never returned.
 */
export function errorResult(err: unknown): CallToolResult {
  let t: string;
  if (err instanceof LeverApiError) {
    t = `Lever API error ${err.status} ${err.code} on ${err.path}: ${err.message}${hintFor(err.status)}`;
  } else {
    t = `Error: ${(err as Error)?.message ?? String(err)}`;
  }
  return { content: [{ type: "text", text: t }], isError: true };
}
