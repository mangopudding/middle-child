import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { auditEntry, auditIds, fileAuditSink } from "../src/audit.js";

describe("auditIds", () => {
  it("keeps id-shaped values of id-named arguments only", () => {
    expect(
      auditIds({
        opportunity_id: "0f6c8f1e-1111",
        posting_id: ["p1", "p2", "bad value"],
        id: "s1",
        email: "candidate@example.com",
        text: "Data Engineer",
        user_id: "../etc",
        contact_id: 42,
        stage_id: ["has space"],
      }),
    ).toEqual({ opportunity_id: "0f6c8f1e-1111", posting_id: ["p1", "p2"], id: "s1" });
  });
});

describe("auditEntry", () => {
  it("records tool, outcome, duration, argument names and ids — never free-text values", () => {
    const e = auditEntry("lever_list_opportunities", { email: "a@b.com", posting_id: "p1", limit: 5 }, true, 120, new Date(0));
    expect(e).toEqual({
      ts: "1970-01-01T00:00:00.000Z",
      tool: "lever_list_opportunities",
      ok: true,
      ms: 120,
      args: ["email", "limit", "posting_id"],
      ids: { posting_id: "p1" },
    });
    expect(JSON.stringify(e)).not.toContain("a@b.com");
  });
});

describe("fileAuditSink", () => {
  it("appends JSON lines to a private file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lever-audit-"));
    const path = join(dir, "audit.jsonl");
    const sink = fileAuditSink(path);
    await sink(auditEntry("a", {}, true, 1, new Date(0)));
    await sink(auditEntry("b", { user_id: "u1" }, false, 2, new Date(0)));
    const lines = readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => l.tool)).toEqual(["a", "b"]);
    expect(lines[1].ids).toEqual({ user_id: "u1" });
    expect(statSync(path).mode & 0o077).toBe(0);
  });

  it("warns once on stderr and never throws when the file can't be written", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const sink = fileAuditSink("/nonexistent-dir/for/sure/audit.jsonl");
    await expect(sink(auditEntry("a", {}, true, 1))).resolves.toBeUndefined();
    await sink(auditEntry("a", {}, true, 1));
    expect(err).toHaveBeenCalledTimes(1);
    expect(err.mock.calls[0][0]).toMatch(/cannot write audit log/);
    err.mockRestore();
  });
});
