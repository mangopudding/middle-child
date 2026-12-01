import { describe, expect, it } from "vitest";
import { isValidTimeZone, systemTimeZone, timeZoneOffsetMs, toMs, zonedTimeToEpochMs } from "../src/dates.js";

const DENVER = "America/Denver"; // UTC-7 in winter, UTC-6 in summer

describe("timeZoneOffsetMs / zonedTimeToEpochMs", () => {
  it("knows standard and daylight time", () => {
    expect(timeZoneOffsetMs(Date.UTC(2026, 0, 15, 12), DENVER)).toBe(-7 * 3_600_000);
    expect(timeZoneOffsetMs(Date.UTC(2026, 6, 15, 12), DENVER)).toBe(-6 * 3_600_000);
    expect(timeZoneOffsetMs(Date.UTC(2026, 0, 15, 12), "UTC")).toBe(0);
  });
  it("converts wall-clock time to an instant", () => {
    expect(zonedTimeToEpochMs(2026, 1, 15, 0, 0, 0, 0, DENVER)).toBe(Date.UTC(2026, 0, 15, 7));
    expect(zonedTimeToEpochMs(2026, 7, 15, 0, 0, 0, 0, DENVER)).toBe(Date.UTC(2026, 6, 15, 6));
    expect(zonedTimeToEpochMs(2026, 3, 31, 23, 59, 59, 999, "UTC")).toBe(Date.UTC(2026, 2, 31, 23, 59, 59, 999));
  });
  it("handles the day daylight saving starts (2026-03-08 in the US)", () => {
    expect(zonedTimeToEpochMs(2026, 3, 8, 0, 0, 0, 0, DENVER)).toBe(Date.UTC(2026, 2, 8, 7)); // still MST at midnight
    expect(zonedTimeToEpochMs(2026, 3, 8, 23, 59, 59, 999, DENVER)).toBe(Date.UTC(2026, 2, 9, 5, 59, 59, 999)); // MDT by evening
  });
  it("handles negative epoch values (pre-1970)", () => {
    expect(timeZoneOffsetMs(-1500, "UTC")).toBe(0);
  });
});

describe("isValidTimeZone / systemTimeZone", () => {
  it("accepts IANA names and rejects junk", () => {
    expect(isValidTimeZone("Europe/London")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
  });
  it("returns a usable zone", () => {
    expect(isValidTimeZone(systemTimeZone())).toBe(true);
  });
});

describe("toMs", () => {
  it("passes through undefined and empty input", () => {
    expect(toMs(undefined)).toBeUndefined();
    expect(toMs("")).toBeUndefined();
  });
  it("keeps epoch milliseconds", () => {
    expect(toMs(1_700_000_000_000)).toBe(1_700_000_000_000);
    expect(toMs("1700000000000")).toBe(1_700_000_000_000);
  });
  it("expands a bare date to the whole day in the given zone", () => {
    expect(toMs("2026-03-31", "start", DENVER)).toBe(Date.UTC(2026, 2, 31, 6)); // MDT midnight
    expect(toMs("2026-03-31", "end", DENVER)).toBe(Date.UTC(2026, 3, 1, 5, 59, 59, 999));
    expect(toMs("2026-03-31", "end", "UTC")).toBe(Date.UTC(2026, 2, 31, 23, 59, 59, 999));
  });
  it("defaults to the start of the day", () => {
    expect(toMs("2026-03-31", undefined, "UTC")).toBe(Date.UTC(2026, 2, 31));
  });
  it("reads a date-time without an offset in the given zone", () => {
    expect(toMs("2026-01-15T09:30", "start", DENVER)).toBe(Date.UTC(2026, 0, 15, 16, 30));
    expect(toMs("2026-01-15 09:30:15.5", "end", DENVER)).toBe(Date.UTC(2026, 0, 15, 16, 30, 15, 500));
  });
  it("respects an explicit offset", () => {
    expect(toMs("2026-01-15T09:30:00Z", "start", DENVER)).toBe(Date.UTC(2026, 0, 15, 9, 30));
    expect(toMs("2026-01-15T09:30:00+02:00", "end", DENVER)).toBe(Date.UTC(2026, 0, 15, 7, 30));
  });
  it("falls back to Date.parse for other formats", () => {
    expect(toMs("March 31, 2026 00:00 UTC")).toBe(Date.UTC(2026, 2, 31));
  });
  it("rejects impossible calendar dates", () => {
    expect(() => toMs("2026-02-30", "start", "UTC")).toThrow(/no such calendar date/);
    expect(() => toMs("2026-13-01T10:00", "start", "UTC")).toThrow(/no such calendar date/);
  });
  it("rejects unparseable text with the value in the message", () => {
    expect(() => toMs("next tuesday")).toThrow(/Unrecognised date: "next tuesday"/);
  });
});
