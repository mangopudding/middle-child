/**
 * Tool-layer tests: each tool is called through a real MCP client/server pair (in memory) against a
 * recording Lever stub, so these cover schema validation, argument mapping and result formatting.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { LeverApiError } from "../src/lever.js";
import { SERVER_INSTRUCTIONS, SERVER_NAME } from "../src/server.js";
import { connect, StubLever } from "./helpers.js";

const OPP = "0f6c8f1e-1111-4a5b-9c2d-123456789abc";
const T0 = Date.UTC(2026, 0, 1);
const T1 = Date.UTC(2026, 0, 15);

let ctx: Awaited<ReturnType<typeof connect>>;
let lever: StubLever;
async function setup(options = {}) {
  lever = new StubLever();
  ctx = await connect(lever, options);
  return ctx;
}
afterEach(async () => ctx?.close());

describe("server", () => {
  it("identifies itself and sends model instructions", async () => {
    await setup();
    expect(ctx.client.getServerVersion()?.name).toBe(SERVER_NAME);
    expect(ctx.client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
  });

  it("registers 17 tools, all annotated read-only and non-destructive", async () => {
    await setup();
    const { tools } = await ctx.client.listTools();
    expect(tools).toHaveLength(17);
    for (const t of tools) {
      expect(t.name).toMatch(/^lever_/);
      expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
      expect(t.description?.length).toBeGreaterThan(20);
    }
    expect(tools.map((t) => t.name)).not.toContain("lever_list_eeo_responses_pii");
  });

  it("adds the EEO PII tool only when enabled", async () => {
    await setup({ eeoPiiEnabled: true });
    const { tools } = await ctx.client.listTools();
    expect(tools).toHaveLength(18);
    expect(tools.map((t) => t.name)).toContain("lever_list_eeo_responses_pii");
  });

  it("no tool name suggests a write operation", async () => {
    await setup({ eeoPiiEnabled: true });
    const { tools } = await ctx.client.listTools();
    for (const t of tools) expect(t.name).toMatch(/^lever_(get|list|read)_/);
  });
});

describe("input validation", () => {
  it.each(["../users", "a/b", "id?x=1", "x".repeat(65), ""])("rejects unsafe id %j before calling Lever", async (bad) => {
    await setup();
    const r = await ctx.call("lever_get_opportunity", { opportunity_id: bad });
    expect(r.isError).toBe(true);
    expect(ctx.text(r)).toMatch(/invalid opportunity id|Input validation/);
    expect(lever.calls).toHaveLength(0);
  });

  it("rejects out-of-range limits", async () => {
    await setup();
    const r = await ctx.call("lever_list_postings", { limit: 500 });
    expect(r.isError).toBe(true);
    expect(lever.calls).toHaveLength(0);
  });

  it("returns unparseable dates as a tool error", async () => {
    await setup();
    const r = await ctx.call("lever_list_opportunities", { created_at_start: "someday" });
    expect(r.isError).toBe(true);
    expect(ctx.text(r)).toMatch(/Unrecognised date/);
  });
});

describe("result handling", () => {
  it("turns Lever API errors into isError results with hints", async () => {
    await setup();
    lever.respond = () => {
      throw new LeverApiError(403, "NotAuthorized", "no confidential access", "/v1/postings");
    };
    const r = await ctx.call("lever_list_postings", { confidentiality: "all" });
    expect(r.isError).toBe(true);
    expect(ctx.text(r)).toMatch(/^Lever API error 403 NotAuthorized on \/v1\/postings: no confidential access — the key lacks permission/);
  });

  it("truncates large results to the configured limit", async () => {
    await setup({ maxOutputChars: 200 });
    lever.respond = () => ({ data: [{ text: "x".repeat(1000) }] });
    const r = await ctx.call("lever_list_postings");
    expect(r.isError).toBeFalsy();
    expect(ctx.text(r)).toMatch(/truncated at 200 chars/);
  });
});

describe("opportunities", () => {
  it("lever_list_opportunities maps filters, converts dates, and passes arrays", async () => {
    await setup();
    await ctx.json("lever_list_opportunities", {
      email: "a@x.com",
      stage_id: ["s1", "s2"],
      tag: "t",
      archived: false,
      confidentiality: "all",
      created_at_start: "2026-01-01T00:00:00Z",
      updated_at_end: T1,
      expand: ["stage", "contact"],
      limit: 10,
      offset: "cur",
      max_pages: 3,
    });
    const c = lever.only();
    expect(c).toMatchObject({ method: "list", path: "/opportunities", maxPages: 3 });
    expect(c.query).toMatchObject({
      email: "a@x.com",
      stage_id: ["s1", "s2"],
      tag: "t",
      archived: false,
      confidentiality: "all",
      created_at_start: T0,
      updated_at_end: T1,
      expand: ["stage", "contact"],
      limit: 10,
      offset: "cur",
    });
  });

  it("lever_get_opportunity", async () => {
    await setup();
    await ctx.json("lever_get_opportunity", { opportunity_id: OPP, expand: ["owner"] });
    expect(lever.only()).toMatchObject({ method: "get", path: `/opportunities/${OPP}`, query: { expand: ["owner"] } });
  });

  it("lever_list_deleted_opportunities", async () => {
    await setup();
    await ctx.json("lever_list_deleted_opportunities", { deleted_at_start: T0 });
    expect(lever.only()).toMatchObject({ method: "list", path: "/opportunities/deleted", query: { deleted_at_start: T0 } });
  });

  it("lever_get_contact", async () => {
    await setup();
    await ctx.json("lever_get_contact", { contact_id: OPP });
    expect(lever.only()).toMatchObject({ method: "get", path: `/contacts/${OPP}` });
  });
});

describe("lever_get_opportunity_records", () => {
  it.each(["interviews", "panels", "feedback", "notes", "offers", "forms", "referrals"])("lists %s with paging", async (kind) => {
    await setup();
    await ctx.json("lever_get_opportunity_records", { opportunity_id: OPP, kind, limit: 5, expand: ["user"] });
    expect(lever.only()).toMatchObject({
      method: "list",
      path: `/opportunities/${OPP}/${kind}`,
      query: { limit: 5, expand: ["user"] },
    });
  });

  it.each(["resumes", "files"])("fetches %s unpaged with an uploaded_at window", async (kind) => {
    await setup();
    await ctx.json("lever_get_opportunity_records", { opportunity_id: OPP, kind, start: T0, end: T1, limit: 5 });
    const c = lever.only();
    expect(c).toMatchObject({ method: "get", path: `/opportunities/${OPP}/${kind}` });
    expect(c.query).toEqual({ uploaded_at_start: T0, uploaded_at_end: T1, expand: undefined });
  });

  it("maps the window to occurred_at for file_actions", async () => {
    await setup();
    await ctx.json("lever_get_opportunity_records", { opportunity_id: OPP, kind: "file_actions", start: T0 });
    expect(lever.only().query).toMatchObject({ occurred_at_start: T0 });
  });

  it("fetches a single record by id", async () => {
    await setup();
    await ctx.json("lever_get_opportunity_records", { opportunity_id: OPP, kind: "feedback", record_id: "fb1" });
    expect(lever.only()).toMatchObject({ method: "get", path: `/opportunities/${OPP}/feedback/fb1` });
  });

  it("rejects record_id for file_actions", async () => {
    await setup();
    const r = await ctx.call("lever_get_opportunity_records", { opportunity_id: OPP, kind: "file_actions", record_id: "x" });
    expect(r.isError).toBe(true);
    expect(lever.calls).toHaveLength(0);
  });
});

describe("lever_read_document", () => {
  const pdf = readFileSync(new URL("./fixtures/sample-resume.pdf", import.meta.url));

  it.each([
    ["resume", "resumes"],
    ["file", "files"],
  ])("downloads a %s and returns its text", async (kind, seg) => {
    await setup();
    lever.respond = () => ({ bytes: pdf, contentType: "application/pdf", filename: "cv.pdf" });
    const r = await ctx.json("lever_read_document", { opportunity_id: OPP, kind, document_id: "d1" });
    expect(lever.only()).toMatchObject({ method: "download", path: `/opportunities/${OPP}/${seg}/d1/download`, query: undefined });
    expect(r.text).toContain("Jane Test");
  });

  it("passes the offer status for offers", async () => {
    await setup();
    lever.respond = () => ({ bytes: Buffer.from("Offer: 100k"), contentType: "text/plain" });
    const r = await ctx.json("lever_read_document", { opportunity_id: OPP, kind: "offer", document_id: "o1", offer_status: "signed" });
    expect(lever.only()).toMatchObject({ path: `/opportunities/${OPP}/offers/o1/download`, query: { status: "signed" } });
    expect(r.text).toBe("Offer: 100k");
  });

  it("honours max_chars", async () => {
    await setup();
    lever.respond = () => ({ bytes: Buffer.from("y".repeat(2000)), contentType: "text/plain" });
    const r = await ctx.json("lever_read_document", { opportunity_id: OPP, kind: "file", document_id: "d1", max_chars: 500 });
    expect(r.text).toHaveLength(500);
    expect(r.truncated).toBe(true);
  });
});

describe("deleted applications and postings", () => {
  it.each([
    ["lever_list_deleted_applications", "/applications/deleted"],
    ["lever_list_deleted_postings", "/postings/deleted"],
  ])("%s requires both window bounds", async (name, path) => {
    await setup();
    const r = await ctx.call(name, { deleted_at_start: T0 });
    expect(r.isError).toBe(true);
    expect(ctx.text(r)).toMatch(/both required/);
    await ctx.json(name, { deleted_at_start: "2026-01-01T00:00:00Z", deleted_at_end: T1, limit: 10 });
    expect(lever.only()).toMatchObject({ method: "list", path, query: { deleted_at_start: T0, deleted_at_end: T1, limit: 10 } });
  });
});

describe("postings", () => {
  it("lever_list_postings maps distribution_channel to distributionChannel", async () => {
    await setup();
    await ctx.json("lever_list_postings", { state: ["published", "internal"], distribution_channel: "public", team: "Eng", updated_at_start: T0 });
    expect(lever.only().query).toMatchObject({ state: ["published", "internal"], distributionChannel: "public", team: "Eng", updated_at_start: T0 });
  });

  it("lever_get_posting returns just the posting by default", async () => {
    await setup();
    const r = await ctx.json("lever_get_posting", { posting_id: "p1", distribution: "external" });
    expect(lever.only()).toMatchObject({ method: "get", path: "/postings/p1", query: { distribution: "external" } });
    expect(r).toEqual({ ok: true, path: "/postings/p1" });
  });

  it("lever_get_posting adds the application form and access lists on request", async () => {
    await setup();
    const r = await ctx.json("lever_get_posting", { posting_id: "p1", include_application_form: true, include_access: true });
    expect(lever.calls.map((c) => c.path).sort()).toEqual(["/postings/p1", "/postings/p1/apply", "/postings/p1/users"]);
    expect(Object.keys(r)).toEqual(["posting", "applicationForm", "access"]);
  });
});

describe("requisitions and users", () => {
  it("lever_list_requisitions", async () => {
    await setup();
    await ctx.json("lever_list_requisitions", { status: "open", requisition_code: "R-1", created_at_start: T0 });
    expect(lever.only()).toMatchObject({ path: "/requisitions", query: { status: "open", requisition_code: "R-1", created_at_start: T0 } });
  });
  it("lever_get_requisition", async () => {
    await setup();
    await ctx.json("lever_get_requisition", { requisition_id: "r1" });
    expect(lever.only()).toMatchObject({ method: "get", path: "/requisitions/r1" });
  });
  it("lever_list_users maps include_deactivated to includeDeactivated", async () => {
    await setup();
    await ctx.json("lever_list_users", { email: "a@x.com", access_role: "interviewer", include_deactivated: true });
    expect(lever.only().query).toMatchObject({ email: "a@x.com", access_role: "interviewer", includeDeactivated: true });
  });
  it("lever_get_user", async () => {
    await setup();
    await ctx.json("lever_get_user", { user_id: "u1" });
    expect(lever.only()).toMatchObject({ method: "get", path: "/users/u1" });
  });
});

describe("lever_get_reference_data", () => {
  it("lists a kind, following up to 5 pages by default", async () => {
    await setup();
    await ctx.json("lever_get_reference_data", { kind: "tags" });
    expect(lever.only()).toMatchObject({ method: "list", path: "/tags", maxPages: 5 });
  });
  it("filters archive reasons by type", async () => {
    await setup();
    await ctx.json("lever_get_reference_data", { kind: "archive_reasons", archive_reason_type: "hired" });
    expect(lever.only().query).toMatchObject({ type: "hired" });
  });
  it("ignores archive_reason_type for other kinds", async () => {
    await setup();
    await ctx.json("lever_get_reference_data", { kind: "stages", archive_reason_type: "hired" });
    expect(lever.only().query?.type).toBeUndefined();
  });
  it("fetches disposition stages unpaged", async () => {
    await setup();
    await ctx.json("lever_get_reference_data", { kind: "disposition_stages" });
    expect(lever.only()).toMatchObject({ method: "get", path: "/disposition_stages" });
  });
  it("fetches one item for kinds that support it", async () => {
    await setup();
    await ctx.json("lever_get_reference_data", { kind: "stages", id: "s1" });
    expect(lever.only()).toMatchObject({ method: "get", path: "/stages/s1" });
  });
  it("refuses an id for kinds without single-item endpoints", async () => {
    await setup();
    const r = await ctx.call("lever_get_reference_data", { kind: "tags", id: "t1" });
    expect(r.isError).toBe(true);
    expect(lever.calls).toHaveLength(0);
  });
});

describe("audit and EEO", () => {
  it("lever_list_audit_events", async () => {
    await setup();
    await ctx.json("lever_list_audit_events", { type: "export", user_id: "null", created_at_start: T0 });
    expect(lever.only()).toMatchObject({ path: "/audit_events", query: { type: "export", user_id: "null", created_at_start: T0 } });
  });
  it("lever_list_eeo_responses converts the date window", async () => {
    await setup();
    await ctx.json("lever_list_eeo_responses", { from_date: "2026-01-01T00:00:00Z", to_date: T1 });
    expect(lever.only()).toMatchObject({ method: "get", path: "/eeo/responses", query: { fromDate: T0, toDate: T1 } });
  });
  it("lever_list_eeo_responses_pii (when enabled)", async () => {
    await setup({ eeoPiiEnabled: true });
    await ctx.json("lever_list_eeo_responses_pii", { created_at_start: T0, expand: ["contact"], limit: 2 });
    expect(lever.only()).toMatchObject({ method: "list", path: "/eeo/responses/pii", query: { created_at_start: T0, expand: ["contact"], limit: 2 } });
  });
});
