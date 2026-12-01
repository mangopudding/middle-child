/**
 * Optional local audit log of tool calls.
 *
 * The server shares one Lever API key between everyone who uses an installation, so Lever's own
 * audit log cannot say *who asked what through the assistant*. When `LEVER_AUDIT_LOG` is set, each
 * tool call appends one JSON line to that file:
 *
 * ```json
 * {"ts":"2026-11-30T17:00:00.000Z","tool":"lever_get_opportunity","ok":true,"ms":182,"args":["opportunity_id"],"ids":{"opportunity_id":"0f6c…"}}
 * ```
 *
 * Only argument **names** and **Lever ids** are recorded. Free-text values such as emails, names,
 * search text and dates are never written. Lever ids are pseudonymous (they identify a record only to
 * someone with Lever access), so protect the file accordingly; it is created with mode 0600.
 *
 * @module audit
 */
import { appendFile } from "node:fs/promises";

/** One audit record. */
export interface AuditEntry {
  ts: string;
  tool: string;
  ok: boolean;
  ms: number;
  /** Names of the arguments supplied. */
  args: string[];
  /** Id arguments (`*_id`, `id`) whose values look like Lever ids. */
  ids: Record<string, string | string[]>;
}

/** Receives audit entries. */
export type AuditSink = (entry: AuditEntry) => void | Promise<void>;

const ID_VALUE = /^[A-Za-z0-9_-]{1,64}$/;
const isIdKey = (k: string) => k === "id" || k.endsWith("_id");

/** Keep only id-shaped values of id-named arguments. Everything else is dropped. */
export function auditIds(args: Record<string, unknown>): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(args)) {
    if (!isIdKey(k)) continue;
    if (typeof v === "string" && ID_VALUE.test(v)) out[k] = v;
    else if (Array.isArray(v)) {
      const ids = v.filter((x): x is string => typeof x === "string" && ID_VALUE.test(x));
      if (ids.length) out[k] = ids;
    }
  }
  return out;
}

/** Build an audit entry for one tool call. */
export function auditEntry(tool: string, args: Record<string, unknown>, ok: boolean, ms: number, now = new Date()): AuditEntry {
  return { ts: now.toISOString(), tool, ok, ms, args: Object.keys(args).sort(), ids: auditIds(args) };
}

/**
 * A sink that appends JSON lines to `path`. Write failures are reported once on stderr and never
 * break the tool call.
 */
export function fileAuditSink(path: string): AuditSink {
  let warned = false;
  return async (entry) => {
    try {
      await appendFile(path, JSON.stringify(entry) + "\n", { encoding: "utf8", mode: 0o600 });
    } catch (err) {
      if (!warned) {
        warned = true;
        console.error(`lever-readonly: cannot write audit log ${path}: ${(err as Error).message}`);
      }
    }
  };
}
