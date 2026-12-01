import { describe, expect, it } from "vitest";
import {
  filterInterviews,
  postingIdsOf,
  stageIdOf,
  summarizePipeline,
  summarizeStageDurations,
  type OpportunityLike,
} from "../src/insights.js";

const DAY = 86_400_000;
const stages = new Map([
  ["s1", "New applicant"],
  ["s2", "Phone screen"],
  ["s3", "Onsite"],
]);

describe("stageIdOf / postingIdsOf", () => {
  it("reads stage ids whether or not stage was expanded", () => {
    expect(stageIdOf({ id: "o", stage: "s1" })).toBe("s1");
    expect(stageIdOf({ id: "o", stage: { id: "s2" } })).toBe("s2");
    expect(stageIdOf({ id: "o", stage: null })).toBeUndefined();
  });
  it("collects unique posting ids from expanded applications", () => {
    expect(postingIdsOf({ id: "o", applications: [{ posting: "p1" }, { posting: "p1" }, { posting: null }, "a-id", { posting: "p2" }] })).toEqual([
      "p1",
      "p2",
    ]);
    expect(postingIdsOf({ id: "o" })).toEqual([]);
  });
});

describe("summarizePipeline", () => {
  const opps: OpportunityLike[] = [
    { id: "1", stage: "s2", applications: [{ posting: "p1" }] },
    { id: "2", stage: "s1", applications: [{ posting: "p1" }] },
    { id: "3", stage: "s1", applications: [{ posting: "p2" }] },
    { id: "4", stage: "s9", applications: [] },
    { id: "5", stage: "s3", applications: [{ posting: "p1" }, { posting: "p2" }] },
  ];
  const s = summarizePipeline(opps, stages, new Map([["p1", "Data Engineer"]]));

  it("counts overall by stage in pipeline order, unknown stages last", () => {
    expect(s.opportunities).toBe(5);
    expect(s.byStage).toEqual([
      { stageId: "s1", stage: "New applicant", count: 2 },
      { stageId: "s2", stage: "Phone screen", count: 1 },
      { stageId: "s3", stage: "Onsite", count: 1 },
      { stageId: "s9", stage: "Unknown stage s9", count: 1 },
    ]);
  });

  it("counts per posting, largest first, with titles where known", () => {
    expect(s.byPosting).toEqual([
      { postingId: "p1", title: "Data Engineer", total: 3, byStage: { "New applicant": 1, "Phone screen": 1, Onsite: 1 } },
      { postingId: "p2", title: "Posting p2", total: 2, byStage: { "New applicant": 1, Onsite: 1 } },
      { postingId: null, title: "No posting", total: 1, byStage: { "Unknown stage s9": 1 } },
    ]);
  });

  it("labels opportunities with no stage", () => {
    expect(summarizePipeline([{ id: "x" }], stages, new Map()).byStage).toEqual([{ stageId: "", stage: "No stage", count: 1 }]);
  });
});

describe("summarizeStageDurations", () => {
  const now = 100 * DAY;
  const opps: OpportunityLike[] = [
    // s1 for 2 days, s2 for 4 days, now in s3 for 10 days
    { id: "a", archived: null, stageChanges: [{ toStageId: "s1", updatedAt: 84 * DAY }, { toStageId: "s2", updatedAt: 86 * DAY }, { toStageId: "s3", updatedAt: 90 * DAY }] },
    // s1 for 4 days, then archived while in s2 (open-ended stay ignored); out of order input
    { id: "b", archived: { reason: "x" }, stageChanges: [{ toStageId: "s2", updatedAt: 54 * DAY }, { toStageId: "s1", updatedAt: 50 * DAY }] },
    // currently in s1 for 1 day
    { id: "c", stageChanges: [{ toStageId: "s1", updatedAt: 99 * DAY }] },
    { id: "d" },
  ];
  const rows = summarizeStageDurations(opps, stages, now);
  const by = Object.fromEntries(rows.map((r) => [r.stageId, r]));

  it("averages completed stays per stage", () => {
    expect(by.s1).toMatchObject({ stage: "New applicant", completed: 2, avgDays: 3, medianDays: 3, maxDays: 4 });
    expect(by.s2).toMatchObject({ completed: 1, avgDays: 4, medianDays: 4, maxDays: 4 });
  });

  it("reports current waits for active candidates only", () => {
    expect(by.s1).toMatchObject({ current: 1, currentAvgDays: 1, currentMaxDays: 1 });
    expect(by.s3).toMatchObject({ completed: 0, avgDays: null, medianDays: null, current: 1, currentAvgDays: 10 });
    expect(by.s2.current).toBe(0);
  });

  it("lists stages in pipeline order", () => {
    expect(rows.map((r) => r.stageId)).toEqual(["s1", "s2", "s3"]);
  });

  it("computes an odd-count median and names unknown stages", () => {
    const r = summarizeStageDurations(
      [1, 2, 9].map((d, i) => ({ id: `${i}`, stageChanges: [{ toStageId: "sx", updatedAt: 0 }, { toStageId: "s1", updatedAt: d * DAY }] })),
      stages,
      now,
    );
    expect(r.find((x) => x.stageId === "sx")).toMatchObject({ stage: "Unknown stage sx", medianDays: 2, avgDays: 4 });
  });
});

describe("filterInterviews", () => {
  const ivs = [
    { id: "3", date: 300, interviewers: [{ email: "Bo@x.com" }] },
    { id: "1", date: 100, interviewers: [{ email: "al@x.com" }] },
    { id: "2", date: 200, canceledAt: 150, interviewers: [{ email: "al@x.com" }] },
    { id: "4", date: 900 },
    { id: "5" },
  ];
  it("keeps the window, drops cancelled, sorts by date", () => {
    expect(filterInterviews(ivs, { start: 100, end: 300 }).map((i) => i.id)).toEqual(["1", "3"]);
  });
  it("can include cancelled", () => {
    expect(filterInterviews(ivs, { start: 100, end: 300, includeCanceled: true }).map((i) => i.id)).toEqual(["1", "2", "3"]);
  });
  it("matches interviewer email case-insensitively", () => {
    expect(filterInterviews(ivs, { start: 0, end: 1000, interviewerEmail: "bo@X.com" }).map((i) => i.id)).toEqual(["3"]);
  });
});
