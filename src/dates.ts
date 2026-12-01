/**
 * Date handling for Lever filters.
 *
 * Lever filters take epoch milliseconds. People type dates. This module converts between the two
 * so that a date means what the user meant:
 *
 * - A bare date (`2026-03-31`) is a whole day **in the configured time zone**: start-of-day for a
 *   start bound, end-of-day (23:59:59.999) for an end bound. So "created between 2026-03-01 and
 *   2026-03-31" includes all of 31 March.
 * - A date-time without an offset (`2026-03-31T09:00`) is read in the configured time zone.
 * - A date-time with `Z` or an offset, or epoch milliseconds, is exact.
 *
 * Time-zone conversion uses the platform's `Intl` data, so daylight-saving transitions are handled
 * without a date library.
 *
 * @module dates
 */

/** Which end of a range a date is for. A bare date expands to the start or end of that day. */
export type Bound = "start" | "end";

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;

/** The machine's IANA time zone, falling back to UTC. */
export function systemTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** True if `tz` is an IANA time zone this runtime understands (e.g. `America/Denver`). */
export function isValidTimeZone(tz: string): boolean {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

/**
 * Offset of `timeZone` from UTC at instant `epochMs`, in milliseconds (local minus UTC).
 * For example, `America/Denver` in winter returns -25 200 000 (-7 h).
 */
export function timeZoneOffsetMs(epochMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(epochMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  const wholeSeconds = epochMs - (((epochMs % 1000) + 1000) % 1000);
  return asUtc - wholeSeconds;
}

/**
 * Convert a wall-clock time in `timeZone` to epoch milliseconds.
 *
 * Checks the offset twice so that times next to a daylight-saving change land on the right side.
 *
 * @param month - 1-based month.
 */
export function zonedTimeToEpochMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ms: number,
  timeZone: string,
): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const first = wall - timeZoneOffsetMs(wall, timeZone);
  const second2 = wall - timeZoneOffsetMs(first, timeZone);
  return second2;
}

/** Throw unless y-m-d is a real calendar date (rejects 2026-02-30). */
function assertRealDate(value: string, y: number, m: number, d: number): void {
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) {
    throw new Error(`Unrecognised date: "${value}" (no such calendar date)`);
  }
}

/**
 * Convert a user-supplied date to epoch milliseconds for a Lever filter.
 *
 * @param value - Epoch ms (number or 10+ digit string), `YYYY-MM-DD`, `YYYY-MM-DDTHH:mm[:ss[.sss]]`,
 *   an ISO-8601 string with `Z`/offset, or any other string `Date.parse` accepts (read in the
 *   machine's local time). Empty input returns `undefined`.
 * @param bound - `"start"` or `"end"`: how a bare date expands. Default `"start"`.
 * @param timeZone - IANA zone for dates without an offset. Default: the machine's zone.
 * @throws Error naming the value when it cannot be parsed.
 */
export function toMs(
  value: string | number | undefined,
  bound: Bound = "start",
  timeZone: string = systemTimeZone(),
): number | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value === "number") return value;
  const v = value.trim();
  if (/^\d{10,}$/.test(v)) return Number(v);

  let m = DATE_ONLY.exec(v);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    assertRealDate(value, y, mo, d);
    return bound === "end"
      ? zonedTimeToEpochMs(y, mo, d, 23, 59, 59, 999, timeZone)
      : zonedTimeToEpochMs(y, mo, d, 0, 0, 0, 0, timeZone);
  }
  m = LOCAL_DATE_TIME.exec(v);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    assertRealDate(value, y, mo, d);
    const ms = m[7] ? Number(m[7].padEnd(3, "0")) : 0;
    return zonedTimeToEpochMs(y, mo, d, Number(m[4]), Number(m[5]), Number(m[6] ?? 0), ms, timeZone);
  }
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw new Error(`Unrecognised date: "${value}" (use YYYY-MM-DD, ISO-8601 or epoch ms)`);
  return t;
}
