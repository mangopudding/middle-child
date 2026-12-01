import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { extractDocumentText } from "./documents.js";
import { LeverApiError, type LeverClient, type Query } from "./lever.js";

const MAX_OUTPUT_CHARS = Number(process.env.LEVER_MAX_OUTPUT_CHARS ?? 100_000);
const EEO_PII_ENABLED = /^(1|true|yes)$/i.test(process.env.LEVER_ENABLE_EEO_PII ?? "");

// ---------- shared schema pieces ----------

/** Lever ids are UUIDs; restricting the charset also prevents path injection into the URL. */
const id = (what: string) =>
  z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, `invalid ${what} id`).describe(`Lever ${what} id (UUID)`);

/** Accept ISO-8601 dates or epoch milliseconds; Lever wants epoch ms. */
const when = (desc: string) =>
  z.union([z.string(), z.number()]).optional().describe(`${desc}. ISO-8601 date/time or epoch milliseconds.`);

const multi = (desc: string) =>
  z.union([z.string(), z.array(z.string())]).optional().describe(`${desc} (one value or an array; multiple values are OR-ed)`);

const paging = {
  limit: z.number().int().min(1).max(100).optional().describe("Page size, 1-100 (Lever default 100)"),
  offset: z.string().optional().describe("Opaque cursor: pass the `next` value from a previous response"),
  max_pages: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe("Follow `next` automatically for up to this many pages (default 1)"),
};

function toMs(v: string | number | undefined): number | undefined {
  if (v === undefined || v === "") return undefined;
  if (typeof v === "number") return v;
  if (/^\d{10,}$/.test(v)) return Number(v);
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw new Error(`Unrecognised date: "${v}" (use ISO-8601 or epoch ms)`);
  return t;
}

// ---------- result helpers ----------

function ok(value: unknown): CallToolResult {
  let text = JSON.stringify(value, null, 2);
  if (text.length > MAX_OUTPUT_CHARS) {
    text =
      text.slice(0, MAX_OUTPUT_CHARS) +
      `\n\n…[truncated at ${MAX_OUTPUT_CHARS} chars — narrow the query, lower \`limit\`, or use \`fields\`]`;
  }
  return { content: [{ type: "text", text }] };
}

function fail(err: unknown): CallToolResult {
  let text: string;
  if (err instanceof LeverApiError) {
    const hint =
      err.status === 401
        ? " — the API key was rejected. Check the key stored in the Keychain (service lever-api-key)."
        : err.status === 403
          ? " — the key lacks permission for this endpoint (or confidential access). A Lever Super Admin can change key permissions."
          : err.status === 404
            ? " — not found. Check the id."
            : "";
    text = `Lever API error ${err.status} ${err.code} on ${err.path}: ${err.message}${hint}`;
  } else {
    text = `Error: ${(err as Error)?.message ?? String(err)}`;
  }
  return { content: [{ type: "text", text }], isError: true };
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

// ---------- registration ----------

export function registerTools(server: McpServer, lever: LeverClient): void {
  const tool = <S extends z.ZodRawShape>(
    name: string,
    title: string,
    description: string,
    inputSchema: S,
    run: (args: z.infer<z.ZodObject<S>>) => Promise<unknown>,
  ) =>
    server.registerTool(
      name,
      { title, description, inputSchema, annotations: { title, ...READ_ONLY } },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (async (args: any) => {
        try {
          return ok(await run(args));
        } catch (err) {
          return fail(err);
        }
      }) as never,
    );

  // ===== Opportunities (candidates) =====

  tool(
    "lever_list_opportunities",
    "List / search opportunities",
    "List candidate opportunities (Lever's core candidate-in-a-pipeline record) with filters. " +
      "Use `email` to find a person, `posting_id` for a job's pipeline, `stage_id` for a stage. " +
      "Set confidentiality='all' to include confidential records. Returns {data, next, hasNext}.",
    {
      email: z.string().optional().describe("Candidate email address"),
      contact_id: multi("Contact id"),
      posting_id: multi("Posting id the opportunity applied to"),
      archived_posting_id: multi("Posting id of archived applications"),
      stage_id: multi("Pipeline stage id"),
      tag: multi("Tag (case-sensitive)"),
      source: multi("Source name"),
      origin: multi("Origin: agency, applied, internal, referred, sourced, university"),
      archive_reason_id: multi("Archive reason id"),
      archived: z.boolean().optional().describe("true = only archived, false = only active, omit = both"),
      snoozed: z.boolean().optional(),
      confidentiality: z.enum(["confidential", "non-confidential", "all"]).optional().describe("Default non-confidential"),
      created_at_start: when("Created on/after"),
      created_at_end: when("Created on/before"),
      updated_at_start: when("Any change on/after (tracks all changes, not the updatedAt field)"),
      updated_at_end: when("Any change on/before"),
      advanced_at_start: when("Advanced stage on/after"),
      advanced_at_end: when("Advanced stage on/before"),
      archived_at_start: when("Archived on/after"),
      archived_at_end: when("Archived on/before"),
      expand: z
        .array(z.enum(["applications", "stage", "owner", "followers", "sourcedBy", "contact"]))
        .optional()
        .describe("Inline related objects"),
      ...paging,
    },
    (a) =>
      lever.list(
        "/opportunities",
        {
          email: a.email,
          contact_id: a.contact_id,
          posting_id: a.posting_id,
          archived_posting_id: a.archived_posting_id,
          stage_id: a.stage_id,
          tag: a.tag,
          source: a.source,
          origin: a.origin,
          archive_reason_id: a.archive_reason_id,
          archived: a.archived,
          snoozed: a.snoozed,
          confidentiality: a.confidentiality,
          created_at_start: toMs(a.created_at_start),
          created_at_end: toMs(a.created_at_end),
          updated_at_start: toMs(a.updated_at_start),
          updated_at_end: toMs(a.updated_at_end),
          advanced_at_start: toMs(a.advanced_at_start),
          advanced_at_end: toMs(a.advanced_at_end),
          archived_at_start: toMs(a.archived_at_start),
          archived_at_end: toMs(a.archived_at_end),
          expand: a.expand,
          limit: a.limit,
          offset: a.offset,
        } as Query,
        a.max_pages,
      ),
  );

  tool(
    "lever_get_opportunity",
    "Get an opportunity",
    "Get one opportunity by id. Use `expand` to inline applications, stage, owner, followers, sourcedBy or contact.",
    {
      opportunity_id: id("opportunity"),
      expand: z.array(z.enum(["applications", "stage", "owner", "followers", "sourcedBy", "contact"])).optional(),
    },
    (a) => lever.get(`/opportunities/${a.opportunity_id}`, { expand: a.expand }),
  );

  tool(
    "lever_list_deleted_opportunities",
    "List deleted opportunities",
    "List opportunities that were deleted, optionally within a deletion time window.",
    { deleted_at_start: when("Deleted on/after"), deleted_at_end: when("Deleted before"), ...paging },
    (a) =>
      lever.list(
        "/opportunities/deleted",
        {
          deleted_at_start: toMs(a.deleted_at_start),
          deleted_at_end: toMs(a.deleted_at_end),
          limit: a.limit,
          offset: a.offset,
        },
        a.max_pages,
      ),
  );

  tool(
    "lever_get_contact",
    "Get a contact",
    "Get a contact: the person record (name, emails, phones, location) shared across all of their opportunities. " +
      "To list a contact's opportunities use lever_list_opportunities with contact_id.",
    { contact_id: id("contact") },
    (a) => lever.get(`/contacts/${a.contact_id}`),
  );

  const RECORD_KINDS = [
    "interviews",
    "panels",
    "feedback",
    "notes",
    "offers",
    "forms",
    "referrals",
    "resumes",
    "files",
    "file_actions",
  ] as const;
  const UNPAGED_RECORD_KINDS = new Set<string>(["resumes", "files"]); // verified live: 400 on limit/offset

  tool(
    "lever_get_opportunity_records",
    "Get records attached to an opportunity",
    "List (or get one of) the records attached to an opportunity: interviews, panels, feedback (scorecards), " +
      "notes, offers, forms (profile forms), referrals, resumes, files, or file_actions (upload/removal history). " +
      "Pass record_id to fetch a single record. To read a resume/file/offer's text use lever_read_document.",
    {
      opportunity_id: id("opportunity"),
      kind: z.enum(RECORD_KINDS),
      record_id: id("record").optional().describe("Fetch a single record of this kind (not valid for file_actions)"),
      expand: z.array(z.string()).optional().describe("e.g. user, stage, postings, feedbackForms, creator"),
      start: when("Window start: uploaded_at for resumes/files, occurred_at for file_actions"),
      end: when("Window end (same field as start)"),
      ...paging,
    },
    async (a) => {
      const base = `/opportunities/${a.opportunity_id}/${a.kind}`;
      if (a.record_id) {
        if (a.kind === "file_actions") throw new Error("record_id is not supported for file_actions");
        return lever.get(`${base}/${a.record_id}`, { expand: a.expand });
      }
      const window: Query =
        a.kind === "file_actions"
          ? { occurred_at_start: toMs(a.start), occurred_at_end: toMs(a.end) }
          : a.kind === "resumes" || a.kind === "files"
            ? { uploaded_at_start: toMs(a.start), uploaded_at_end: toMs(a.end) }
            : {};
      // Lever rejects limit/offset on these endpoints ("pagination is not supported"): one unpaged GET.
      if (UNPAGED_RECORD_KINDS.has(a.kind)) return lever.get(base, { ...window, expand: a.expand });
      return lever.list(base, { ...window, expand: a.expand, limit: a.limit, offset: a.offset }, a.max_pages);
    },
  );

  tool(
    "lever_read_document",
    "Read a resume, file or offer document",
    "Download a resume, attached file, or offer document for an opportunity and return its extracted text " +
      "(PDF, DOCX, plain text/HTML). Contains candidate PII; offers contain compensation.",
    {
      opportunity_id: id("opportunity"),
      kind: z.enum(["resume", "file", "offer"]),
      document_id: id("resume/file/offer"),
      offer_status: z
        .enum(["sent", "signed"])
        .optional()
        .describe("Offers only: which version (default: signed if it exists, else sent)"),
      max_chars: z.number().int().min(500).max(200_000).optional().describe("Max text characters returned (default 40000)"),
    },
    async (a) => {
      const seg = { resume: "resumes", file: "files", offer: "offers" }[a.kind];
      const { bytes, contentType, filename } = await lever.download(
        `/opportunities/${a.opportunity_id}/${seg}/${a.document_id}/download`,
        a.kind === "offer" ? { status: a.offer_status } : undefined,
      );
      return extractDocumentText(bytes, contentType, filename, a.max_chars ?? 40_000);
    },
  );

  tool(
    "lever_list_deleted_applications",
    "List deleted applications",
    "List applications deleted within a window (both bounds required, max 30 days apart).",
    { deleted_at_start: when("Deleted on/after (required)"), deleted_at_end: when("Deleted before (required)"), ...paging },
    (a) => {
      const s = toMs(a.deleted_at_start);
      const e = toMs(a.deleted_at_end);
      if (s === undefined || e === undefined) throw new Error("deleted_at_start and deleted_at_end are both required");
      return lever.list(
        "/applications/deleted",
        { deleted_at_start: s, deleted_at_end: e, limit: a.limit, offset: a.offset },
        a.max_pages,
      );
    },
  );

  // ===== Postings =====

  tool(
    "lever_list_postings",
    "List job postings",
    "List job postings with filters (state, team, department, location, commitment, tag). " +
      "Note: Lever only allows updated_at_* to be combined with confidentiality.",
    {
      state: multi("published, internal, closed, draft, pending, rejected"),
      distribution_channel: multi("public, internal"),
      team: multi("Team (case-sensitive)"),
      department: multi("Department (case-sensitive)"),
      location: multi("Location (case-sensitive)"),
      commitment: multi("Commitment, e.g. Full-time (case-sensitive)"),
      group: z.string().optional().describe("Group results by: location, commitment, team, department"),
      tag: multi("Tag (case-sensitive)"),
      confidentiality: z.enum(["confidential", "non-confidential", "all"]).optional(),
      updated_at_start: when("Updated on/after"),
      updated_at_end: when("Updated on/before"),
      include: z.array(z.enum(["content", "followers"])).optional().describe("Add the full description/content or followers"),
      expand: z.array(z.enum(["user", "owner", "hiringManager", "followers"])).optional(),
      ...paging,
    },
    (a) =>
      lever.list(
        "/postings",
        {
          state: a.state,
          distributionChannel: a.distribution_channel,
          team: a.team,
          department: a.department,
          location: a.location,
          commitment: a.commitment,
          group: a.group,
          tag: a.tag,
          confidentiality: a.confidentiality,
          updated_at_start: toMs(a.updated_at_start),
          updated_at_end: toMs(a.updated_at_end),
          include: a.include,
          expand: a.expand,
          limit: a.limit,
          offset: a.offset,
        } as Query,
        a.max_pages,
      ),
  );

  tool(
    "lever_get_posting",
    "Get a job posting",
    "Get one posting. Optionally also return its application form questions and/or which users and roles can access it.",
    {
      posting_id: id("posting"),
      distribution: z.enum(["internal", "external"]).optional().describe("Filter custom application questions"),
      expand: z.array(z.enum(["user", "owner", "hiringManager", "followers"])).optional(),
      include_application_form: z.boolean().optional().describe("Also fetch /postings/:id/apply"),
      include_access: z.boolean().optional().describe("Also fetch /postings/:id/users"),
    },
    async (a) => {
      const [posting, applicationForm, access] = await Promise.all([
        lever.get(`/postings/${a.posting_id}`, { distribution: a.distribution, expand: a.expand }),
        a.include_application_form ? lever.get(`/postings/${a.posting_id}/apply`) : undefined,
        a.include_access ? lever.get(`/postings/${a.posting_id}/users`) : undefined,
      ]);
      if (!a.include_application_form && !a.include_access) return posting;
      return { posting, applicationForm, access };
    },
  );

  tool(
    "lever_list_deleted_postings",
    "List deleted postings",
    "List postings deleted within a window (both bounds required, max 30 days apart).",
    { deleted_at_start: when("Deleted on/after (required)"), deleted_at_end: when("Deleted before (required)"), ...paging },
    (a) => {
      const s = toMs(a.deleted_at_start);
      const e = toMs(a.deleted_at_end);
      if (s === undefined || e === undefined) throw new Error("deleted_at_start and deleted_at_end are both required");
      return lever.list(
        "/postings/deleted",
        { deleted_at_start: s, deleted_at_end: e, limit: a.limit, offset: a.offset },
        a.max_pages,
      );
    },
  );

  // ===== Requisitions =====

  tool(
    "lever_list_requisitions",
    "List requisitions",
    "List requisitions (headcount approvals), optionally filtered by code, status or creation date.",
    {
      requisition_code: z.string().optional(),
      status: z.enum(["open", "onHold", "closed", "draft"]).optional(),
      confidentiality: z.enum(["confidential", "non-confidential", "all"]).optional(),
      created_at_start: when("Created on/after"),
      created_at_end: when("Created on/before"),
      ...paging,
    },
    (a) =>
      lever.list(
        "/requisitions",
        {
          requisition_code: a.requisition_code,
          status: a.status,
          confidentiality: a.confidentiality,
          created_at_start: toMs(a.created_at_start),
          created_at_end: toMs(a.created_at_end),
          limit: a.limit,
          offset: a.offset,
        },
        a.max_pages,
      ),
  );

  tool(
    "lever_get_requisition",
    "Get a requisition",
    "Get one requisition by id.",
    { requisition_id: id("requisition") },
    (a) => lever.get(`/requisitions/${a.requisition_id}`),
  );

  // ===== Users =====

  tool(
    "lever_list_users",
    "List users",
    "List Lever users (recruiters, hiring managers, interviewers). Filter by email or access role.",
    {
      email: z.string().optional(),
      access_role: z.enum(["super admin", "admin", "team member", "limited team member", "interviewer"]).optional(),
      include_deactivated: z.boolean().optional(),
      ...paging,
    },
    (a) =>
      lever.list(
        "/users",
        {
          email: a.email,
          access_role: a.access_role,
          includeDeactivated: a.include_deactivated,
          limit: a.limit,
          offset: a.offset,
        },
        a.max_pages,
      ),
  );

  tool(
    "lever_get_user",
    "Get a user",
    "Get one Lever user by id.",
    { user_id: id("user") },
    (a) => lever.get(`/users/${a.user_id}`),
  );

  // ===== Reference / configuration data =====

  const REF_KINDS = {
    stages: "/stages",
    tags: "/tags",
    sources: "/sources",
    archive_reasons: "/archive_reasons",
    disposition_stages: "/disposition_stages",
    requisition_fields: "/requisition_fields",
    feedback_templates: "/feedback_templates",
    form_templates: "/form_templates",
  } as const;
  const SINGLE_OK = new Set(["stages", "archive_reasons", "requisition_fields", "feedback_templates", "form_templates"]);
  const UNPAGED = new Set(["disposition_stages"]);

  tool(
    "lever_get_reference_data",
    "Get account configuration / reference data",
    "Look up account configuration used to interpret other records: pipeline stages, tags, sources, " +
      "archive reasons, disposition stages, requisition custom fields, feedback (scorecard) templates, " +
      "and profile form templates. Pass id to fetch one item.",
    {
      kind: z.enum(Object.keys(REF_KINDS) as [keyof typeof REF_KINDS, ...(keyof typeof REF_KINDS)[]]),
      id: id("item").optional().describe("Fetch one item (stages, archive_reasons, requisition_fields, feedback_templates, form_templates)"),
      archive_reason_type: z.enum(["hired", "non-hired"]).optional().describe("archive_reasons only"),
      ...paging,
    },
    (a) => {
      const path = REF_KINDS[a.kind];
      if (a.id) {
        if (!SINGLE_OK.has(a.kind)) throw new Error(`Fetching a single item is not supported for ${a.kind}`);
        return lever.get(`${path}/${a.id}`);
      }
      if (UNPAGED.has(a.kind)) return lever.get(path);
      return lever.list(
        path,
        { type: a.kind === "archive_reasons" ? a.archive_reason_type : undefined, limit: a.limit, offset: a.offset },
        a.max_pages ?? 5,
      );
    },
  );

  // ===== Audit events (paid add-on) =====

  tool(
    "lever_list_audit_events",
    "List audit events",
    "List account audit events (exports, logins, key changes, etc.), newest first. Requires Lever's paid audit add-on.",
    {
      type: z.string().optional().describe("Event type"),
      user_id: z.string().optional().describe('Actor user id, or "null" for events with no user'),
      target_type: z.string().optional(),
      target_id: z.string().optional().describe("Requires target_type"),
      created_at_start: when("On/after"),
      created_at_end: when("On/before"),
      ...paging,
    },
    (a) =>
      lever.list(
        "/audit_events",
        {
          type: a.type,
          user_id: a.user_id,
          target_type: a.target_type,
          target_id: a.target_id,
          created_at_start: toMs(a.created_at_start),
          created_at_end: toMs(a.created_at_end),
          limit: a.limit,
          offset: a.offset,
        },
        a.max_pages,
      ),
  );

  // ===== EEO =====

  tool(
    "lever_list_eeo_responses",
    "List anonymous EEO responses",
    "List anonymised EEO survey responses (no names/contact details) in a date window (default: last 7 days). " +
      "Sensitive demographic data — use for aggregate reporting only.",
    { from_date: when("From"), to_date: when("To") },
    (a) => lever.get("/eeo/responses", { fromDate: toMs(a.from_date), toDate: toMs(a.to_date) }),
  );

  if (EEO_PII_ENABLED) {
    tool(
      "lever_list_eeo_responses_pii",
      "List EEO responses WITH PII",
      "List EEO responses joined to identifiable candidates (gender, race, veteran and disability status with contact ids). " +
        "Highly sensitive special-category data: only use when there is a specific, legitimate need.",
      {
        created_at_start: when("On/after (default: 7 days ago)"),
        created_at_end: when("On/before (default: now)"),
        expand: z.array(z.enum(["contact", "hiringManager", "posting"])).optional(),
        ...paging,
      },
      (a) =>
        lever.list(
          "/eeo/responses/pii",
          {
            created_at_start: toMs(a.created_at_start),
            created_at_end: toMs(a.created_at_end),
            expand: a.expand,
            limit: a.limit,
            offset: a.offset,
          },
          a.max_pages,
        ),
    );
  }
}
