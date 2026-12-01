/**
 * Tool-layer tests: each tool is called through a real MCP client/server pair (in memory) against a
 * recording Lever stub, so these cover schema validation, argument mapping and result formatting.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { LeverApiError } from "../src/lever.js";
import { SERVER_INSTRUCTIONS, SERVER_NAME } from "../src/server.js";
import type { ElicitRequest, ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import type { ToolOptions } from "../src/tools.js";
import { connect, StubLever } from "./helpers.js";

const OPP = "0f6c8f1e-1111-4a5b-9c2d-123456789abc";
const T0 = Date.UTC(2026, 0, 1);
const T1 = Date.UTC(2026, 0, 15);

let ctx: Awaited<ReturnType<typeof connect>>;
let lever: StubLever;
async function setup(options: ToolOptions = {}) {
  lever = new StubLever();
  ctx = await connect(lever, { timeZone: "America/Denver", ...options });
  return ctx;
}
afterEach(async () => ctx?.close());

describe("server", () => {
  it("identifies itself and sends model instructions", async () => {
    await setup();
    expect(ctx.client.getServerVersion()?.name).toBe(SERVER_NAME);
    expect(ctx.client.getInstructions()?.startsWith(SERVER_INSTRUCTIONS)).toBe(true);
    expect(ctx.client.getInstructions()).toMatch(/This is the standard setup/);
  });

  it("registers 21 tools, all annotated read-only and non-destructive", async () => {
    await setup();
    const { tools } = await ctx.client.listTools();
    expect(tools).toHaveLength(21);
    for (const t of tools) {
      expect(t.name).toMatch(/^lever_/);
      expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
      expect(t.description?.length).toBeGreaterThan(20);
    }
    expect(tools.map((t) => t.name)).not.toContain("lever_list_eeo_responses_pii");
  });

  it("adds the EEO PII tool only when enabled", async () => {
    await setup({ profile: "restricted", eeoPiiEnabled: true });
    const { tools } = await ctx.client.listTools();
    expect(tools).toHaveLength(22);
    expect(tools.map((t) => t.name)).toContain("lever_list_eeo_responses_pii");
  });

  it("no tool name suggests a write operation", async () => {
    await setup({ profile: "restricted", eeoPiiEnabled: true });
    const { tools } = await ctx.client.listTools();
    for (const t of tools) {
      expect(t.name).toMatch(/^lever_/);
      expect(t.name).not.toMatch(/_(create|update|delete|add|remove|move|archive|send|set|post|put|patch|write|edit)(_|$)/);
    }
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
    await setup({ profile: "restricted" });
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
    expect(ctx.text(r).length).toBeLessThanOrEqual(200);
    expect(JSON.parse(ctx.text(r))).toMatchObject({ truncated: true });
  });
});

describe("opportunities", () => {
  it("lever_list_opportunities maps filters, converts dates, and passes arrays", async () => {
    await setup({ profile: "restricted" });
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
    await setup({ profile: "restricted", eeoPiiEnabled: true });
    await ctx.json("lever_list_eeo_responses_pii", { created_at_start: T0, expand: ["contact"], limit: 2 });
    expect(lever.only()).toMatchObject({ method: "list", path: "/eeo/responses/pii", query: { created_at_start: T0, expand: ["contact"], limit: 2 } });
  });
});

describe("dates in tools", () => {
  it("expands bare dates to whole days in the configured zone", async () => {
    await setup({ timeZone: "America/Denver" });
    await ctx.json("lever_list_opportunities", { created_at_start: "2026-01-15", created_at_end: "2026-01-15" });
    expect(lever.only().query).toMatchObject({
      created_at_start: Date.UTC(2026, 0, 15, 7),
      created_at_end: Date.UTC(2026, 0, 16, 6, 59, 59, 999),
    });
  });
});

describe("fields", () => {
  it("projects list records", async () => {
    await setup();
    lever.respond = () => ({ data: [{ id: "o1", name: "A", emails: ["a@x"], phones: [] }], hasNext: false });
    const r = await ctx.json("lever_list_opportunities", { fields: ["name"] });
    expect(r.data).toEqual([{ id: "o1", name: "A" }]);
  });
  it("projects single-record envelopes", async () => {
    await setup();
    lever.respond = () => ({ data: { id: "u1", name: "B", email: "b@x", photo: "…" } });
    expect(await ctx.json("lever_get_user", { user_id: "u1", fields: ["name"] })).toEqual({ data: { id: "u1", name: "B" } });
  });
});

describe("lever_whoami", () => {
  const ME = { id: "u1", name: "Me", email: "me@x.com", accessRole: "admin", photo: "p", linkedContactIds: [] };
  const usersOnly = (users: Record<string, unknown>[]) => (c: { path: string; query?: Record<string, unknown> }) =>
    c.path === "/users" ? { data: users.filter((u) => u.email === c.query?.email) } : { data: [], hasNext: false };

  it("uses the LEVER_USER_EMAIL setting without asking", async () => {
    await setup({ userEmail: "me@x.com" });
    lever.respond = usersOnly([ME]);
    const r = await ctx.json("lever_whoami");
    expect(r).toMatchObject({
      identified: true,
      source: "setting",
      role: null,
      user: { id: "u1", name: "Me", email: "me@x.com", accessRole: "admin" },
    });
    expect(r.user.photo).toBeUndefined();
    expect(lever.only()).toMatchObject({ path: "/users", query: { email: "me@x.com", limit: 1 } });
  });

  it("without a setting or form support, tells Claude to ask in chat", async () => {
    await setup();
    const r = await ctx.json("lever_whoami");
    expect(r.identified).toBe(false);
    expect(r.setup).toBe("standard");
    expect(r.note).toMatch(/Ask them for their Lever email.*role/);
    expect(lever.calls).toHaveLength(0);
  });

  it("accepts an email and role given in chat, then remembers them for the session", async () => {
    await setup();
    lever.respond = usersOnly([ME]);
    const first = await ctx.json("lever_whoami", { email: "me@x.com", role: "recruiter" });
    expect(first).toMatchObject({ identified: true, source: "provided", role: "Recruiter" });
    expect(first.hint).toMatch(/owner_id = user\.id/);
    const again = await ctx.json("lever_whoami");
    expect(again).toMatchObject({ identified: true, source: "provided", user: { id: "u1" } });
    expect(lever.calls).toHaveLength(1);
  });

  it("updates the role without another lookup", async () => {
    await setup();
    lever.respond = usersOnly([ME]);
    await ctx.json("lever_whoami", { email: "me@x.com" });
    const r = await ctx.json("lever_whoami", { role: "hiring_manager" });
    expect(r.role).toBe("Hiring manager");
    expect(r.hint).toMatch(/hiring_manager_id = user\.id/);
    const same = await ctx.json("lever_whoami", { email: "ME@x.com", role: "hr" });
    expect(same.role).toBe("HR / People team");
    expect(lever.calls).toHaveLength(1);
  });

  it("rejects text that is not an email", async () => {
    await setup();
    const r = await ctx.call("lever_whoami", { email: "simon" });
    expect(r.isError).toBe(true);
    expect(lever.calls).toHaveLength(0);
  });

  it("does not remember an email that matches no Lever user", async () => {
    await setup();
    lever.respond = usersOnly([]);
    expect(await ctx.json("lever_whoami", { email: "ghost@x.com" })).toMatchObject({ identified: false });
    expect((await ctx.json("lever_whoami")).identified).toBe(false);
  });

  describe("with a client that can show forms", () => {
    async function setupWithForm(answer: ElicitResult) {
      const asked: ElicitRequest["params"][] = [];
      lever = new StubLever();
      lever.respond = usersOnly([ME]);
      ctx = await connect(lever, { timeZone: "UTC" }, (req) => {
        asked.push(req);
        return answer;
      });
      return asked;
    }

    it("asks once with an email field and a role pick-list, then remembers the answer", async () => {
      const asked = await setupWithForm({ action: "accept", content: { email: "me@x.com", role: "hiring_manager" } });
      const r = await ctx.json("lever_whoami");
      expect(r).toMatchObject({ identified: true, source: "form", role: "Hiring manager", user: { id: "u1" } });
      expect(asked).toHaveLength(1);
      const schema = (asked[0] as { requestedSchema: { properties: Record<string, { format?: string; oneOf?: { const: string }[] }>; required: string[] } })
        .requestedSchema;
      expect(schema.required).toEqual(["email", "role"]);
      expect(schema.properties.email.format).toBe("email");
      expect(schema.properties.role.oneOf?.map((o) => o.const)).toEqual(["recruiter", "hiring_manager", "hr"]);
      expect(asked[0].message).toMatch(/Who are you in Lever/);

      await ctx.json("lever_whoami");
      expect(asked).toHaveLength(1);
    });

    it("does not ask when the setting is present", async () => {
      const asked: unknown[] = [];
      lever = new StubLever();
      lever.respond = usersOnly([ME]);
      ctx = await connect(lever, { userEmail: "me@x.com" }, (req) => {
        asked.push(req);
        return { action: "cancel" };
      });
      expect((await ctx.json("lever_whoami")).source).toBe("setting");
      expect(asked).toHaveLength(0);
    });

    it.each<[string, ElicitResult]>([
      ["declined", { action: "decline" }],
      ["cancelled", { action: "cancel" }],
      ["answered with a non-email", { action: "accept", content: { email: "nope", role: "hr" } }],
    ])("falls back to asking in chat when the form is %s", async (_label, answer) => {
      await setupWithForm(answer);
      const r = await ctx.json("lever_whoami");
      expect(r.identified).toBe(false);
      expect(lever.calls).toHaveLength(0);
    });

    it("treats an answer outside the role list as unanswered (the SDK validates it)", async () => {
      await setupWithForm({ action: "accept", content: { email: "me@x.com", role: "ceo" } });
      expect((await ctx.json("lever_whoami")).identified).toBe(false);
    });
  });

  it("mine=true uses the session identity once known", async () => {
    await setup();
    lever.respond = (c) =>
      c.path === "/users"
        ? { data: [ME] }
        : c.path === "/opportunities"
          ? { data: [{ id: "o1", name: "Ann" }], hasNext: false }
          : c.path === "/opportunities/o1/interviews"
            ? { data: [{ id: "i1", date: Date.UTC(2026, 0, 15, 17), interviewers: [{ email: "me@x.com" }] }, { id: "i2", date: Date.UTC(2026, 0, 15, 18), interviewers: [{ email: "o@x.com" }] }] }
            : { data: [] };
    const before = await ctx.call("lever_list_interviews", { start: "2026-01-15", end: "2026-01-15", mine: true });
    expect(before.isError).toBe(true);
    expect(ctx.text(before)).toMatch(/call lever_whoami first/);
    await ctx.json("lever_whoami", { email: "me@x.com" });
    const r = await ctx.json("lever_list_interviews", { start: "2026-01-15", end: "2026-01-15", mine: true });
    expect(r.interviews.map((i: { id: string }) => i.id)).toEqual(["i1"]);
  });
});

describe("client-side filters", () => {
  it("lever_list_opportunities owner_id keeps matching owners (id or expanded)", async () => {
    await setup();
    lever.respond = () => ({ data: [{ id: "1", owner: "u1" }, { id: "2", owner: { id: "u1" } }, { id: "3", owner: "u2" }], hasNext: true, next: "c" });
    const r = await ctx.json("lever_list_opportunities", { owner_id: "u1" });
    expect(r.data.map((o: { id: string }) => o.id)).toEqual(["1", "2"]);
    expect(r).toMatchObject({ scanned: 3, hasNext: true, next: "c" });
    expect(lever.only().query?.owner_id).toBeUndefined();
  });

  it("lever_list_postings drops descriptions unless content is requested, and filters by title, owner and hiring manager", async () => {
    await setup();
    const postings = [
      { id: "p1", text: "Senior Data Engineer", owner: "u1", hiringManager: "h1", content: { description: "long" } },
      { id: "p2", text: "Designer", owner: "u1", hiringManager: "h2", content: {} },
      { id: "p3", text: "Data Analyst", owner: "u2", hiringManager: "h1", content: {} },
    ];
    lever.respond = () => ({ data: postings, hasNext: false });
    const all = await ctx.json("lever_list_postings");
    expect(all.data.every((p: object) => !("content" in p))).toBe(true);
    const withContent = await ctx.json("lever_list_postings", { include: ["content"] });
    expect(withContent.data[0].content).toEqual({ description: "long" });
    const r = await ctx.json("lever_list_postings", { text: "data", hiring_manager_id: "h1", owner_id: "u1" });
    expect(r.data.map((p: { id: string }) => p.id)).toEqual(["p1"]);
    expect(r.scanned).toBe(3);
  });

  it("lever_list_users name filter", async () => {
    await setup();
    lever.respond = () => ({ data: [{ id: "1", name: "Priya Shah" }, { id: "2", name: "Sam Lee" }, { id: "3" }] });
    const r = await ctx.json("lever_list_users", { name: "priya" });
    expect(r.data).toEqual([{ id: "1", name: "Priya Shah" }]);
  });
});

describe("secret notes", () => {
  const notes = { data: [{ id: "n1", value: "ok" }, { id: "n2", value: "private", secret: true }], hasNext: false };

  it("hides secret notes by default and says how many", async () => {
    await setup();
    lever.respond = () => notes;
    const r = await ctx.json("lever_get_opportunity_records", { opportunity_id: OPP, kind: "notes" });
    expect(r.data).toEqual([{ id: "n1", value: "ok" }]);
    expect(r.secretNotesHidden).toBe(1);
  });

  it("includes them when asked", async () => {
    await setup();
    lever.respond = () => notes;
    const r = await ctx.json("lever_get_opportunity_records", { opportunity_id: OPP, kind: "notes", include_secret_notes: true });
    expect(r.data).toHaveLength(2);
    expect(r.secretNotesHidden).toBeUndefined();
  });

  it("hides a single secret note's content", async () => {
    await setup();
    lever.respond = () => ({ data: { id: "n2", value: "private", secret: true } });
    const r = await ctx.json("lever_get_opportunity_records", { opportunity_id: OPP, kind: "notes", record_id: "n2" });
    expect(r.data).toEqual({ id: "n2", secret: true, hidden: true });
    expect(JSON.stringify(r)).not.toContain("private");
  });

  it("does not filter other record kinds", async () => {
    await setup();
    lever.respond = () => ({ data: [{ id: "f1", secret: true }] });
    const r = await ctx.json("lever_get_opportunity_records", { opportunity_id: OPP, kind: "feedback" });
    expect(r.data).toHaveLength(1);
  });
});

describe("summary tools", () => {
  const DAY = 86_400_000;
  const NOW = Date.UTC(2026, 5, 1);
  const routes = (extra: Record<string, unknown> = {}) => (c: { path: string; query?: Record<string, unknown> }) => {
    if (c.path in extra) return extra[c.path];
    if (c.path === "/stages") return { data: [{ id: "s1", text: "Applied" }, { id: "s2", text: "Screen" }], hasNext: false };
    if (c.path === "/opportunities")
      return {
        data: [
          { id: "o1", name: "Ann", stage: "s1", applications: [{ posting: "p1" }], stageChanges: [{ toStageId: "s1", updatedAt: NOW - 3 * DAY }] },
          { id: "o2", name: "Ben", stage: "s2", applications: [{ posting: "p1" }], stageChanges: [{ toStageId: "s1", updatedAt: NOW - 10 * DAY }, { toStageId: "s2", updatedAt: NOW - 4 * DAY }] },
        ],
        hasNext: false,
      };
    if (c.path === "/postings/p1") return { data: { id: "p1", text: "Data Engineer" } };
    return { data: [], hasNext: false };
  };

  it("lever_pipeline_summary counts by stage and posting with titles", async () => {
    await setup();
    lever.respond = routes();
    const r = await ctx.json("lever_pipeline_summary", { posting_id: "p1" });
    expect(r).toMatchObject({ scanned: 2, capped: false, opportunities: 2 });
    expect(r.byStage).toEqual([
      { stageId: "s1", stage: "Applied", count: 1 },
      { stageId: "s2", stage: "Screen", count: 1 },
    ]);
    expect(r.byPosting).toEqual([{ postingId: "p1", title: "Data Engineer", total: 2, byStage: { Applied: 1, Screen: 1 } }]);
    const opp = lever.calls.find((c) => c.path === "/opportunities");
    expect(opp).toMatchObject({ query: { posting_id: "p1", archived: false, expand: ["applications"], limit: 100 }, maxPages: 10 });
  });

  it("lever_pipeline_summary reports the cap and survives a missing posting title", async () => {
    await setup();
    lever.respond = routes({
      "/opportunities": { data: [{ id: "o1", stage: "s1", applications: [{ posting: "p9" }] }, { id: "o2", stage: "s1" }], hasNext: true, next: "c" },
      "/postings/p9": undefined,
    });
    const orig = lever.respond;
    lever.respond = (c) => {
      if (c.path === "/postings/p9") throw new Error("gone");
      return orig(c);
    };
    const r = await ctx.json("lever_pipeline_summary", { max_opportunities: 1 });
    expect(r).toMatchObject({ scanned: 1, capped: true });
    expect(r.byPosting[0]).toMatchObject({ postingId: "p9", title: "Posting p9" });
  });

  it("lever_stage_durations computes days per stage", async () => {
    await setup({ now: () => NOW });
    lever.respond = routes();
    const r = await ctx.json("lever_stage_durations", { created_at_start: "2026-01-01" });
    expect(r.stages).toEqual([
      expect.objectContaining({ stage: "Applied", completed: 1, avgDays: 6, current: 1, currentAvgDays: 3 }),
      expect.objectContaining({ stage: "Screen", completed: 0, current: 1, currentAvgDays: 4 }),
    ]);
    expect(lever.calls.find((c) => c.path === "/opportunities")?.query).toMatchObject({ created_at_start: Date.UTC(2026, 0, 1, 7) });
  });

  describe("lever_list_interviews", () => {
    const interviews = {
      "/opportunities/o1/interviews": {
        data: [
          { id: "i1", subject: "Screen", date: Date.UTC(2026, 0, 15, 17), duration: 30, interviewers: [{ name: "Me", email: "me@x.com" }] },
          { id: "i2", subject: "Old", date: Date.UTC(2025, 11, 1), interviewers: [{ email: "me@x.com" }] },
        ],
      },
      "/opportunities/o2/interviews": {
        data: [
          { id: "i3", subject: "Onsite", date: Date.UTC(2026, 0, 15, 15), interviewers: [{ name: "Other", email: "o@x.com" }] },
          { id: "i4", subject: "Cancelled", date: Date.UTC(2026, 0, 15, 16), canceledAt: 1, interviewers: [{ email: "me@x.com" }] },
        ],
      },
    };

    it("finds interviews in the window across candidates, sorted, without cancelled ones", async () => {
      await setup();
      lever.respond = routes(interviews);
      const r = await ctx.json("lever_list_interviews", { start: "2026-01-15", end: "2026-01-15" });
      expect(r.scannedOpportunities).toBe(2);
      expect(r.interviews.map((i: { id: string }) => i.id)).toEqual(["i3", "i1"]);
      expect(r.interviews[1]).toMatchObject({
        opportunityId: "o1",
        candidate: "Ann",
        subject: "Screen",
        start: "2026-01-15T17:00:00.000Z",
        durationMinutes: 30,
        canceled: false,
        interviewers: [{ name: "Me", email: "me@x.com" }],
      });
      expect(lever.calls.find((c) => c.path === "/opportunities")?.query).toMatchObject({ archived: false, limit: 100 });
    });

    it("mine=true uses the configured email", async () => {
      await setup({ userEmail: "me@x.com" });
      lever.respond = routes(interviews);
      const r = await ctx.json("lever_list_interviews", { start: "2026-01-01", end: "2026-01-31", mine: true, include_canceled: true });
      expect(r.interviews.map((i: { id: string }) => i.id)).toEqual(["i4", "i1"]);
    });

    it("mine=true without a known user is an error", async () => {
      await setup();
      const r = await ctx.call("lever_list_interviews", { start: "2026-01-01", end: "2026-01-31", mine: true });
      expect(r.isError).toBe(true);
      expect(ctx.text(r)).toMatch(/lever_whoami/);
    });

    it("include_archived scans archived candidates too", async () => {
      await setup();
      lever.respond = routes(interviews);
      await ctx.json("lever_list_interviews", { start: "2026-01-01", end: "2026-01-31", include_archived: true, interviewer_email: "o@x.com" });
      expect(lever.calls.find((c) => c.path === "/opportunities")?.query?.archived).toBeUndefined();
    });

    it("requires both bounds", async () => {
      await setup();
      const r = await ctx.call("lever_list_interviews", { start: "", end: "2026-01-31" });
      expect(r.isError).toBe(true);
    });
  });
});

describe("audit sink", () => {
  it("records each call with ids only, and survives a failing sink", async () => {
    const entries: unknown[] = [];
    await setup({ audit: (e) => void entries.push(e) });
    await ctx.json("lever_list_opportunities", { email: "secret@x.com", posting_id: "p1" });
    await ctx.call("lever_get_opportunity", { opportunity_id: OPP });
    lever.respond = () => {
      throw new LeverApiError(404, "NotFound", "nope", "/v1/x");
    };
    await ctx.call("lever_get_user", { user_id: "u1" });
    expect(entries).toEqual([
      expect.objectContaining({ tool: "lever_list_opportunities", ok: true, args: ["email", "posting_id"], ids: { posting_id: "p1" } }),
      expect.objectContaining({ tool: "lever_get_opportunity", ok: true, ids: { opportunity_id: OPP } }),
      expect.objectContaining({ tool: "lever_get_user", ok: false, ids: { user_id: "u1" } }),
    ]);
    expect(JSON.stringify(entries)).not.toContain("secret@x.com");
  });

  it("a throwing sink never breaks the tool", async () => {
    await setup({
      audit: () => {
        throw new Error("disk full");
      },
    });
    const r = await ctx.call("lever_list_postings");
    expect(r.isError).toBeFalsy();
  });
});

describe("prompts", () => {
  it("lists the workflow prompts", async () => {
    await setup();
    const { prompts } = await ctx.client.listPrompts();
    expect(prompts.map((p) => p.name).sort()).toEqual(["candidate_debrief", "interview_prep", "job_health_check", "monday_briefing", "pipeline_report"]);
  });

  it("fills in arguments", async () => {
    await setup();
    const r = await ctx.client.getPrompt({ name: "interview_prep", arguments: { candidate: "ann@example.com" } });
    const msg = r.messages[0];
    expect(msg.role).toBe("user");
    expect((msg.content as { text: string }).text).toMatch(/interview with ann@example\.com/);
  });

  it("supports optional arguments", async () => {
    await setup();
    const all = await ctx.client.getPrompt({ name: "pipeline_report", arguments: {} });
    expect((all.messages[0].content as { text: string }).text).toMatch(/all published jobs/);
    const one = await ctx.client.getPrompt({ name: "pipeline_report", arguments: { job: "Data Engineer" } });
    expect((one.messages[0].content as { text: string }).text).toMatch(/"Data Engineer"/);
    const brief = await ctx.client.getPrompt({ name: "monday_briefing" });
    expect((brief.messages[0].content as { text: string }).text).toMatch(/lever_whoami/);
  });

  it("every prompt only refers to tools that exist", async () => {
    await setup();
    const names = new Set((await ctx.client.listTools()).tools.map((t) => t.name));
    const { PROMPTS } = await import("../src/prompts.js");
    for (const p of PROMPTS) {
      for (const ref of p.text({ candidate: "x", job: "y" }).match(/lever_[a-z_]+/g) ?? []) expect(names).toContain(ref);
    }
  });
});

describe("server version", () => {
  it("comes from package.json", async () => {
    await setup();
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(ctx.client.getServerVersion()?.version).toBe(pkg.version);
  });
});

describe("confidential records by default (LEVER_INCLUDE_CONFIDENTIAL)", () => {
  const cases: [string, Record<string, unknown>, string][] = [
    ["lever_list_opportunities", {}, "/opportunities"],
    ["lever_list_postings", {}, "/postings"],
    ["lever_list_requisitions", {}, "/requisitions"],
    ["lever_pipeline_summary", {}, "/opportunities"],
    ["lever_stage_durations", {}, "/opportunities"],
    ["lever_list_interviews", { start: "2026-01-01", end: "2026-01-31" }, "/opportunities"],
  ];
  const sent = (path: string) => lever.calls.find((c) => c.path === path)?.query?.confidentiality;

  it.each(cases)("%s leaves confidentiality to Lever's default when the setting is off", async (name, args, path) => {
    await setup({ profile: "restricted" });
    await ctx.json(name, args);
    expect(sent(path)).toBeUndefined();
  });

  it.each(cases)("%s sends confidentiality=all when the setting is on", async (name, args, path) => {
    await setup({ profile: "restricted", includeConfidential: true });
    await ctx.json(name, args);
    expect(sent(path)).toBe("all");
  });

  it.each(cases)("%s lets an explicit confidentiality argument win", async (name, args, path) => {
    await setup({ profile: "restricted", includeConfidential: true });
    await ctx.json(name, { ...args, confidentiality: "non-confidential" });
    expect(sent(path)).toBe("non-confidential");
  });

  it("describes the effective default to the model", async () => {
    await setup({ profile: "restricted", includeConfidential: true });
    const t = (await ctx.client.listTools()).tools.find((x) => x.name === "lever_list_opportunities");
    const props = (t?.inputSchema.properties ?? {}) as Record<string, { description?: string }>;
    const prop = props.confidentiality;
    expect(prop.description).toMatch(/Default 'all'/);
  });
});

describe("setups (LEVER_PROFILE)", () => {
  const confTools: [string, Record<string, unknown>, string][] = [
    ["lever_list_opportunities", {}, "/opportunities"],
    ["lever_list_postings", {}, "/postings"],
    ["lever_list_requisitions", {}, "/requisitions"],
    ["lever_pipeline_summary", {}, "/opportunities"],
    ["lever_stage_durations", {}, "/opportunities"],
    ["lever_list_interviews", { start: "2026-01-01", end: "2026-01-31" }, "/opportunities"],
  ];
  const sent = (path: string) => lever.calls.find((c) => c.path === path)?.query?.confidentiality;

  describe("standard (the default)", () => {
    it("never registers the EEO-with-names tool, even if asked to", async () => {
      await setup({ eeoPiiEnabled: true, includeConfidential: true });
      const names = (await ctx.client.listTools()).tools.map((t) => t.name);
      expect(names).toHaveLength(21);
      expect(names).not.toContain("lever_list_eeo_responses_pii");
    });

    it.each(confTools)("%s ignores includeConfidential and sends no confidentiality", async (name, args, path) => {
      await setup({ profile: "standard", includeConfidential: true });
      await ctx.json(name, args);
      expect(sent(path)).toBeUndefined();
    });

    it.each(["all", "confidential"])("rejects confidentiality=%s before calling Lever", async (value) => {
      await setup({ includeConfidential: true });
      const r = await ctx.call("lever_list_opportunities", { confidentiality: value });
      expect(r.isError).toBe(true);
      expect(ctx.text(r)).toMatch(/standard setup: confidential records are not available/);
      expect(lever.calls).toHaveLength(0);
    });

    it("still allows asking for non-confidential explicitly", async () => {
      await setup();
      await ctx.json("lever_list_postings", { confidentiality: "non-confidential" });
      expect(sent("/postings")).toBe("non-confidential");
    });

    it("tells the model and the user which setup this is", async () => {
      await setup();
      const desc = ((await ctx.client.listTools()).tools.find((t) => t.name === "lever_list_opportunities")?.inputSchema.properties ?? {}) as Record<
        string,
        { description?: string }
      >;
      expect(desc.confidentiality.description).toMatch(/Not available in this setup/);
      lever.respond = () => ({ data: [{ id: "u1", email: "me@x.com" }] });
      expect((await ctx.json("lever_whoami", { email: "me@x.com" })).setup).toBe("standard");
    });
  });

  describe("restricted", () => {
    it("registers the EEO-with-names tool only when its switch is on", async () => {
      await setup({ profile: "restricted" });
      expect((await ctx.client.listTools()).tools).toHaveLength(21);
      await ctx.close();
      await setup({ profile: "restricted", eeoPiiEnabled: true });
      expect((await ctx.client.listTools()).tools).toHaveLength(22);
    });

    it("allows confidentiality=all on request", async () => {
      await setup({ profile: "restricted" });
      await ctx.json("lever_list_opportunities", { confidentiality: "all" });
      expect(sent("/opportunities")).toBe("all");
    });

    it("describes its limits to the model", async () => {
      await setup({ profile: "restricted", includeConfidential: true, eeoPiiEnabled: true });
      const text = ctx.client.getInstructions();
      expect(text).toMatch(/restricted setup.*confidential records are included by default.*EEO data linked to names is available for its approved purpose only/);
      lever.respond = () => ({ data: [{ id: "u1", email: "me@x.com" }] });
      expect((await ctx.json("lever_whoami", { email: "me@x.com" })).setup).toBe("restricted");
    });

    it("plain restricted instructions mention neither sensitive feature", async () => {
      await setup({ profile: "restricted" });
      expect(ctx.client.getInstructions()).toMatch(/This is the restricted setup for named recruiting-ops, HR and compliance users\.$/);
    });
  });
});
