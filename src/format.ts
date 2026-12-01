/**
 * Conversions between tool arguments, Lever values and MCP tool results.
 *
 * @module format
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { LeverApiError } from "./lever.js";

/**
 * Convert a user-supplied date to epoch milliseconds, the unit every Lever timestamp filter uses.
 *
 * Accepts a number (already ms), a numeric string of 10+ digits (ms), or anything `Date.parse`
 * understands (ISO-8601 such as `2026-03-01` or `2026-03-01T09:00:00Z`).
 * Empty input returns `undefined` so optional filters can be passed straight through.
 *
 * @throws Error naming the bad value when the string cannot be parsed.
 */
export function toMs(value: string | number | undefined): number | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value === "number") return value;
  if (/^\d{10,}$/.test(value)) return Number(value);
  const t = Date.parse(value);
  if (Number.isNaN(t)) throw new Error(`Unrecognised date: "${value}" (use ISO-8601 or epoch ms)`);
  return t;
}

/**
 * Wrap a successful value as an MCP text result containing pretty-printed JSON.
 *
 * Output longer than `maxChars` is cut and ends with a notice telling the model how to narrow the
 * query, so one broad call cannot flood the conversation.
 */
export function okResult(value: unknown, maxChars: number): CallToolResult {
  let text = JSON.stringify(value, null, 2) ?? "null";
  if (text.length > maxChars) {
    text =
      text.slice(0, maxChars) +
      `\n\n…[truncated at ${maxChars} chars — narrow the query, lower \`limit\`, or use \`fields\`]`;
  }
  return { content: [{ type: "text", text }] };
}

/** Hint appended to Lever API errors so the model (and user) know what to do next. */
export function hintFor(status: number): string {
  switch (status) {
    case 401:
      return " — the API key was rejected. Re-save it with `npm run save-key`.";
    case 403:
      return " — the key lacks permission for this endpoint (or confidential access). A Lever Super Admin can change key permissions.";
    case 404:
      return " — not found. Check the id.";
    default:
      return "";
  }
}

/**
 * Turn any thrown value into an MCP error result (`isError: true`).
 *
 * Lever API errors keep their status, code and path plus a remediation hint; other errors keep
 * only their message. Stack traces are never returned.
 */
export function errorResult(err: unknown): CallToolResult {
  const text =
    err instanceof LeverApiError
      ? `Lever API error ${err.status} ${err.code} on ${err.path}: ${err.message}${hintFor(err.status)}`
      : `Error: ${(err as Error)?.message ?? String(err)}`;
  return { content: [{ type: "text", text }], isError: true };
}
