/**
 * MCP tool definitions: maps each read-only Lever capability to a named tool with a validated
 * input schema, a description written for the model, and read-only annotations.
 *
 * Design rules every tool follows:
 * - **Read-only.** Tools only call {@link LeverReader} methods, which only issue GETs, and every
 *   tool is annotated `readOnlyHint: true`, `destructiveHint: false`.
 * - **Validated ids.** Ids that become URL path segments must match `[A-Za-z0-9_-]{1,64}`, so a
 *   value like `../users` is rejected before any request is made.
 * - **Dates mean what people mean.** Date filters accept `YYYY-MM-DD`, ISO-8601 or epoch ms. A bare
 *   date covers that whole day in the configured time zone ({@link toMs}).
 * - **Bounded, valid output.** Results can be narrowed with `fields` and pass through
 *   {@link okResult}, which shortens oversized output while keeping it valid JSON.
 * - **Errors are results.** Failures become `isError` results via {@link errorResult}; tools never throw.
 * - **Optional audit.** Each call can be recorded (tool, outcome, ids only) via {@link AuditSink}.
 * - **Identity on request.** `lever_whoami` learns who the user is from a setting, from chat, or by
 *   asking with an MCP form (elicitation), and keeps it in memory for the session only.
 *
 * @module tools
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { auditEntry, type AuditSink } from "./audit.js";
import { DEFAULT_MAX_OUTPUT_CHARS } from "./config.js";
import { systemTimeZone, toMs } from "./dates.js";
import { extractDocumentText } from "./documents.js";
import { errorResult, okResult, projectFields } from "./format.js";
import {
  filterInterviews,
  summarizePipeline,
  summarizeStageDurations,
  type InterviewLike,
  type OpportunityLike,
} from "./insights.js";
import type { Profile } from "./config.js";
import type { LeverReader, ListPage, Query } from "./lever.js";

/** Options that change which tools are registered and how they behave. */
export interface ToolOptions {
  /**
   * Which setup this is. Only `restricted` may use confidential records or EEO data linked to names;
   * anything else (including unset) behaves as `standard` and ignores `eeoPiiEnabled` and
   * `includeConfidential`.
   */
  profile?: Profile;
  /** Maximum characters per tool result. Default {@link DEFAULT_MAX_OUTPUT_CHARS}. */
  maxOutputChars?: number;
  /** Register `lever_list_eeo_responses_pii` (identifiable EEO data). Default `false`. */
  eeoPiiEnabled?: boolean;
  /** Default `confidentiality` to `all` where supported (needs a confidential-access key). Default `false`. */
  includeConfidential?: boolean;
  /** IANA time zone for dates without an offset. Default: the machine's zone. */
  timeZone?: string;
  /** Email of the person using this installation. When unset, `lever_whoami` asks the user. */
  userEmail?: string;
  /** Receives one audit entry per tool call. */
  audit?: AuditSink;
  /** Clock, for stage-duration calculations. Default `Date.now`. */
  now?: () => number;
}

// ---------- shared schema pieces ----------

/** Pattern every Lever id must match. Lever ids are UUIDs; this also blocks path injection. */
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Schema for a Lever id used as a URL path segment. */
const id = (what: string) => z.string().regex(ID_PATTERN, `invalid ${what} id`).describe(`Lever ${what} id (UUID)`);

/** Schema for an optional date filter. */
const when = (desc: string) =>
  z
    .union([z.string(), z.number()])
    .optional()
    .describe(`${desc}. YYYY-MM-DD (whole day, local time), ISO-8601 date-time, or epoch milliseconds.`);

/** Schema for a filter Lever accepts several times (values are OR-ed by Lever). */
const multi = (desc: string) =>
  z.union([z.string(), z.array(z.string())]).optional().describe(`${desc} (one value or an array; multiple values are OR-ed)`);

/** Shared paging arguments for list tools. */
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

/** Field selection, applied to each returned record. */
const fields = {
  fields: z
    .array(z.string())
    .optional()
    .describe("Return only these top-level fields of each record (id is always kept). Use to keep large results small."),
};

/** Cap on opportunities scanned by summary tools. */
const maxOpps = (dflt: number, max: number) =>
  z
    .number()
    .int()
    .min(1)
    .max(max)
    .optional()
    .describe(`Most opportunities to scan (default ${dflt}, max ${max}). The result says if the cap was reached.`);

/** MCP annotations shared by every tool. */
export const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

/** Record kinds served under `/opportunities/:id/<kind>` by `lever_get_opportunity_records`. */
export const RECORD_KINDS = [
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

/** Record kinds whose list endpoint rejects `limit`/`offset` (verified live: HTTP 400). */
export const UNPAGED_RECORD_KINDS: ReadonlySet<string> = new Set(["resumes", "files"]);

/** Endpoints served by `lever_get_reference_data`. */
export const REFERENCE_KINDS = {
  stages: "/stages",
  tags: "/tags",
  sources: "/sources",
  archive_reasons: "/archive_reasons",
  disposition_stages: "/disposition_stages",
  requisition_fields: "/requisition_fields",
  feedback_templates: "/feedback_templates",
  form_templates: "/form_templates",
} as const;
type ReferenceKind = keyof typeof REFERENCE_KINDS;

/** Reference kinds that support fetching a single item by id. */
const REFERENCE_SINGLE_OK: ReadonlySet<string> = new Set([
  "stages",
  "archive_reasons",
  "requisition_fields",
  "feedback_templates",
  "form_templates",
]);
/** Values of Lever's `confidentiality` filter. */
const CONFIDENTIALITY = ["confidential", "non-confidential", "all"] as const;
type Confidentiality = (typeof CONFIDENTIALITY)[number];

/** Reference kinds that return one object instead of a paged list. */
const REFERENCE_UNPAGED: ReadonlySet<string> = new Set(["disposition_stages"]);

/** Fields kept when `lever_whoami` returns the user's record. */
const WHOAMI_FIELDS = ["id", "name", "email", "accessRole", "jobTitle", "deactivatedAt"] as const;

/** Roles a user can pick. They shape defaults ("my jobs"); they grant no permissions. */
export const USER_ROLES = {
  recruiter: "Recruiter",
  hiring_manager: "Hiring manager",
  hr: "HR / People team",
} as const;
/** A role key: `recruiter`, `hiring_manager` or `hr`. */
export type UserRole = keyof typeof USER_ROLES;

/** Simple email shape check; Lever does the real match. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Who is using this server process, once known. Held in memory only, never written to disk. */
interface SessionIdentity {
  email: string;
  role?: UserRole;
  source: "setting" | "provided" | "form";
  user: Record<string, unknown>;
}

/**
 * Keep only records matching `keep`, recording how many were looked at. Used for filters Lever
 * does not support server-side, so they apply to the pages fetched, not the whole account.
 */
function filterPage<T>(page: ListPage<T>, keep: (r: T) => boolean): ListPage<T> & { scanned: number } {
  return { ...page, data: page.data.filter(keep), scanned: page.data.length };
}

const lower = (s: unknown) => (typeof s === "string" ? s.toLowerCase() : "");
const idOf = (v: unknown) => (v && typeof v === "object" ? (v as { id?: string }).id : v);

// ---------- registration ----------

/**
 * Register every Lever tool on an MCP server.
 *
 * @param server - The MCP server to register on.
 * @param lever - Read-only Lever access (the real client, or a stub in tests).
 * @param options - Output limit, time zone, identity, audit sink and the EEO-with-PII switch.
 */
export function registerTools(server: McpServer, lever: LeverReader, options: ToolOptions = {}): void {
  const maxChars = options.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;
  const tz = options.timeZone ?? systemTimeZone();
  const now = options.now ?? Date.now;
  let identity: SessionIdentity | undefined;
  /** Only the restricted setup may reach confidential records or EEO data linked to names. */
  const restricted = options.profile === "restricted";
  /** Lever's `confidentiality` value to send when the caller didn't choose one. */
  const defaultConfidentiality: Confidentiality | undefined = restricted && options.includeConfidential ? "all" : undefined;
  /**
   * The `confidentiality` value to send. In the standard setup nothing but `non-confidential` ever
   * leaves the server, so a key with confidential access still can't expose confidential records.
   */
  const conf = (explicit: Confidentiality | undefined) =>
    restricted ? (explicit ?? defaultConfidentiality) : explicit === "non-confidential" ? explicit : undefined;
  /** Schema for a `confidentiality` argument, describing what this setup allows. */
  const confidentialitySchema = restricted
    ? z
        .enum(CONFIDENTIALITY)
        .optional()
        .describe(
          options.includeConfidential
            ? "Default 'all' (confidential records included). Set 'non-confidential' to leave them out."
            : "Default non-confidential. 'all' includes confidential records if the API key has confidential access.",
        )
    : z
        .enum(CONFIDENTIALITY)
        .refine((v) => v === "non-confidential", {
          message: "This is the standard setup: confidential records are not available. Leave confidentiality out.",
        })
        .optional()
        .describe("Not available in this setup: confidential records are always left out.");
  const start = (v: string | number | undefined) => toMs(v, "start", tz);
  const end = (v: string | number | undefined) => toMs(v, "end", tz);

  /** Register one tool with shared annotations, field selection, result formatting, errors and audit. */
  const tool = <S extends z.ZodRawShape>(
    name: string,
    title: string,
    description: string,
    inputSchema: S,
    run: (args: z.infer<z.ZodObject<S>>) => Promise<unknown>,
  ) =>
    server.registerTool(
      name,
      { title, description, inputSchema, annotations: { title, ...READ_ONLY_ANNOTATIONS } },
      // The SDK's generic callback type is too deep for TS to infer here; inputs are already
      // validated against `inputSchema` by the SDK before this runs.
      (async (args: z.infer<z.ZodObject<S>>) => {
        const t0 = now();
        let ok = false;
        try {
          const value = await run(args);
          ok = true;
          return okResult(projectFields(value, (args as { fields?: string[] }).fields), maxChars);
        } catch (err) {
          return errorResult(err);
        } finally {
          if (options.audit) {
            try {
              await options.audit(auditEntry(name, (args ?? {}) as Record<string, unknown>, ok, now() - t0));
            } catch {
              /* auditing must never break a tool call */
            }
          }
        }
      }) as never,
    );

  /** Ordered stage id → name map. */
  const stageNames = async () => {
    const page = await lever.list<{ id: string; text: string }>("/stages", {}, 5);
    return new Map(page.data.map((s) => [s.id, s.text]));
  };

  /** Fetch up to `max` opportunities matching `query`. */
  const scanOpportunities = async (query: Query, max: number) => {
    const page = await lever.list<OpportunityLike>("/opportunities", { ...query, limit: 100 }, Math.ceil(max / 100));
    return { opps: page.data.slice(0, max), capped: page.data.length > max || !!page.hasNext };
  };

  // ===== Identity =====

  /** Look up a Lever user by email; undefined when there is no such user. */
  const findUser = async (email: string) => {
    const page = await lever.list<Record<string, unknown>>("/users", { email, limit: 1 });
    const user = page.data[0];
    return user ? Object.fromEntries(WHOAMI_FIELDS.filter((f) => f in user).map((f) => [f, user[f]])) : undefined;
  };

  /**
   * Ask the user for their email and role with an MCP form. Undefined if the client can't show
   * forms, or the user declines, cancels or gives an answer that fails the form's own checks (the
   * SDK validates answers against the schema and throws on a mismatch).
   */
  const askUser = async (): Promise<{ email: string; role?: UserRole } | undefined> => {
    if (!server.server.getClientCapabilities()?.elicitation) return undefined;
    let res;
    try {
      res = await server.server.elicitInput({
      mode: "form",
      message:
        "Who are you in Lever? This lets the assistant answer questions about your jobs, candidates and interviews. " +
        "It is kept only until Claude is closed.",
      requestedSchema: {
        type: "object",
        properties: {
          email: { type: "string", title: "Your Lever email", format: "email" },
          role: {
            type: "string",
            title: "Your role",
            oneOf: Object.entries(USER_ROLES).map(([value, title]) => ({ const: value, title })),
          },
        },
        required: ["email", "role"],
      },
      });
    } catch {
      return undefined;
    }
    if (res.action !== "accept" || !res.content) return undefined;
    const email = String(res.content.email ?? "").trim();
    const role = String(res.content.role ?? "") as UserRole;
    return EMAIL.test(email) ? { email, role: role in USER_ROLES ? role : undefined } : undefined;
  };

  /** What "my jobs" means for a role. */
  const myJobsHint = (role?: UserRole) =>
    role === "hiring_manager"
      ? "For 'my jobs', use lever_list_postings with hiring_manager_id = user.id."
      : role === "recruiter"
        ? "For 'my jobs', use lever_list_postings with owner_id = user.id; for 'my candidates', lever_list_opportunities with owner_id = user.id."
        : "For 'my jobs', check postings where user.id is the owner or the hiring manager.";

  const describe = (who: SessionIdentity) => ({
    identified: true,
    setup: restricted ? "restricted" : "standard",
    source: who.source,
    role: who.role ? USER_ROLES[who.role] : null,
    user: who.user,
    hint: myJobsHint(who.role) + " For interviews, use lever_list_interviews with mine=true.",
  });

  // ===== Identity =====

  tool(
    "lever_whoami",
    "Who am I in Lever",
    "Identify the person using this assistant. Call this first whenever the user says 'my', 'me' or 'I' (my jobs, my " +
      "candidates, my interviews). It uses, in order: the LEVER_USER_EMAIL setting, an identity already given in this " +
      "session, or a short form asking the user for their Lever email and role. If the user's app can't show forms, ask " +
      "the user for their Lever email and role in chat and call this again with `email` and `role`. The identity is a " +
      "convenience for filtering, not a permission.",
    {
      email: z.string().optional().describe("The user's Lever email, when they have told you it in chat"),
      role: z.enum(Object.keys(USER_ROLES) as [UserRole, ...UserRole[]]).optional().describe("recruiter, hiring_manager or hr"),
    },
    async (a) => {
      const provided = a.email?.trim();
      if (provided && !EMAIL.test(provided)) throw new Error(`"${provided}" is not an email address`);

      let email: string | undefined;
      let role = a.role ?? identity?.role;
      let source: SessionIdentity["source"];
      if (options.userEmail) {
        email = options.userEmail;
        source = "setting";
      } else if (provided) {
        email = provided;
        source = "provided";
      } else if (identity) {
        if (a.role && a.role !== identity.role) identity = { ...identity, role: a.role };
        return describe(identity);
      } else {
        const answer = await askUser();
        if (!answer) {
          return {
            identified: false,
            setup: restricted ? "restricted" : "standard",
            note:
              "I don't know who the user is yet. Ask them for their Lever email address and whether they are a recruiter, " +
              "hiring manager or HR, then call lever_whoami again with `email` and `role`.",
          };
        }
        email = answer.email;
        role = answer.role ?? role;
        source = "form";
      }

      if (identity && identity.email.toLowerCase() === email.toLowerCase()) {
        identity = { ...identity, role, source };
        return describe(identity);
      }
      const user = await findUser(email);
      if (!user) {
        return { identified: false, setup: restricted ? "restricted" : "standard", note: `No Lever user has the email ${email}. Check the spelling, or ask the user for the email they sign in to Lever with.` };
      }
      identity = { email, role, source, user };
      return describe(identity);
    },
  );

  // ===== Opportunities (candidates) =====

  tool(
    "lever_list_opportunities",
    "List / search opportunities",
    "List candidate opportunities (Lever's core candidate-in-a-pipeline record) with filters. " +
      "Use `email` to find a person, `posting_id` for a job's pipeline, `stage_id` for a stage, `owner_id` for one " +
      "recruiter's candidates. `confidentiality` controls confidential records. For counts per stage use " +
      "lever_pipeline_summary instead. Returns {data, next, hasNext}.",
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
      owner_id: z
        .string()
        .optional()
        .describe("Only opportunities owned by this user id. Applied to the fetched pages (raise max_pages to cover more)."),
      archived: z.boolean().optional().describe("true = only archived, false = only active, omit = both"),
      snoozed: z.boolean().optional(),
      confidentiality: confidentialitySchema,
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
      ...fields,
    },
    async (a) => {
      const page = await lever.list<Record<string, unknown>>(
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
          confidentiality: conf(a.confidentiality),
          created_at_start: start(a.created_at_start),
          created_at_end: end(a.created_at_end),
          updated_at_start: start(a.updated_at_start),
          updated_at_end: end(a.updated_at_end),
          advanced_at_start: start(a.advanced_at_start),
          advanced_at_end: end(a.advanced_at_end),
          archived_at_start: start(a.archived_at_start),
          archived_at_end: end(a.archived_at_end),
          expand: a.expand,
          limit: a.limit,
          offset: a.offset,
        } as Query,
        a.max_pages,
      );
      return a.owner_id ? filterPage(page, (o) => idOf(o.owner) === a.owner_id) : page;
    },
  );

  tool(
    "lever_get_opportunity",
    "Get an opportunity",
    "Get one opportunity by id. Use `expand` to inline applications, stage, owner, followers, sourcedBy or contact.",
    {
      opportunity_id: id("opportunity"),
      expand: z.array(z.enum(["applications", "stage", "owner", "followers", "sourcedBy", "contact"])).optional(),
      ...fields,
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
        { deleted_at_start: start(a.deleted_at_start), deleted_at_end: end(a.deleted_at_end), limit: a.limit, offset: a.offset },
        a.max_pages,
      ),
  );

  tool(
    "lever_get_contact",
    "Get a contact",
    "Get a contact: the person record (name, emails, phones, location) shared across all of their opportunities. " +
      "To list a contact's opportunities use lever_list_opportunities with contact_id.",
    { contact_id: id("contact"), ...fields },
    (a) => lever.get(`/contacts/${a.contact_id}`),
  );

  tool(
    "lever_get_opportunity_records",
    "Get records attached to an opportunity",
    "List (or get one of) the records attached to an opportunity: interviews, panels, feedback (scorecards), " +
      "notes, offers, forms (profile forms), referrals, resumes, files, or file_actions (upload/removal history). " +
      "Pass record_id to fetch a single record. Notes marked secret in Lever are hidden unless include_secret_notes is true. " +
      "To read a resume/file/offer's text use lever_read_document.",
    {
      opportunity_id: id("opportunity"),
      kind: z.enum(RECORD_KINDS),
      record_id: id("record").optional().describe("Fetch a single record of this kind (not valid for file_actions)"),
      expand: z.array(z.string()).optional().describe("e.g. user, stage, postings, feedbackForms, creator"),
      start: when("Window start: uploaded_at for resumes/files, occurred_at for file_actions"),
      end: when("Window end (same field as start)"),
      include_secret_notes: z
        .boolean()
        .optional()
        .describe("Notes only: include notes marked secret in Lever. Only set when the user specifically needs them."),
      ...paging,
      ...fields,
    },
    async (a) => {
      const base = `/opportunities/${a.opportunity_id}/${a.kind}`;
      const hideSecret = a.kind === "notes" && !a.include_secret_notes;
      if (a.record_id) {
        if (a.kind === "file_actions") throw new Error("record_id is not supported for file_actions");
        const res = await lever.get<{ data?: Record<string, unknown> }>(`${base}/${a.record_id}`, { expand: a.expand });
        const rec = (res?.data ?? res) as Record<string, unknown>;
        if (hideSecret && rec?.secret === true) {
          return {
            data: { id: rec.id, secret: true, hidden: true },
            note: "This note is marked secret in Lever. Ask again with include_secret_notes=true only if the user specifically needs it.",
          };
        }
        return res;
      }
      const window: Query =
        a.kind === "file_actions"
          ? { occurred_at_start: start(a.start), occurred_at_end: end(a.end) }
          : a.kind === "resumes" || a.kind === "files"
            ? { uploaded_at_start: start(a.start), uploaded_at_end: end(a.end) }
            : {};
      // Lever rejects limit/offset on these endpoints ("pagination is not supported"): one unpaged GET.
      const page: ListPage<Record<string, unknown>> = UNPAGED_RECORD_KINDS.has(a.kind)
        ? await lever.get(base, { ...window, expand: a.expand })
        : await lever.list(base, { ...window, expand: a.expand, limit: a.limit, offset: a.offset }, a.max_pages);
      if (!hideSecret) return page;
      const shown = page.data.filter((n) => n.secret !== true);
      return { ...page, data: shown, secretNotesHidden: page.data.length - shown.length };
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
      const s = start(a.deleted_at_start);
      const e = end(a.deleted_at_end);
      if (s === undefined || e === undefined) throw new Error("deleted_at_start and deleted_at_end are both required");
      return lever.list("/applications/deleted", { deleted_at_start: s, deleted_at_end: e, limit: a.limit, offset: a.offset }, a.max_pages);
    },
  );

  // ===== Summaries (computed server-side) =====

  tool(
    "lever_pipeline_summary",
    "Pipeline summary",
    "Count candidates per stage, overall and per job posting, computed on the server from up to max_opportunities records. " +
      "Use for funnel, pipeline and 'how many candidates' questions instead of listing opportunities. " +
      "Defaults to active (non-archived) candidates.",
    {
      posting_id: multi("Only these postings"),
      archived: z.boolean().optional().describe("Default false (active only). true = archived only."),
      confidentiality: confidentialitySchema,
      max_opportunities: maxOpps(1000, 5000),
    },
    async (a) => {
      const max = a.max_opportunities ?? 1000;
      const [stages, scan] = await Promise.all([
        stageNames(),
        scanOpportunities(
          { posting_id: a.posting_id, archived: a.archived ?? false, confidentiality: conf(a.confidentiality), expand: ["applications"] },
          max,
        ),
      ]);
      const postingIds = [...new Set(scan.opps.flatMap((o) => (o.applications ?? []).map((x) => (typeof x === "object" ? x?.posting : undefined))))]
        .filter((p): p is string => typeof p === "string")
        .slice(0, 50);
      const titles = new Map<string, string>();
      await Promise.all(
        postingIds.map(async (pid) => {
          try {
            const res = await lever.get<{ data?: { text?: string }; text?: string }>(`/postings/${pid}`);
            const text = res?.data?.text ?? res?.text;
            if (text) titles.set(pid, text);
          } catch {
            /* title is optional; fall back to the id */
          }
        }),
      );
      return { scanned: scan.opps.length, capped: scan.capped, ...summarizePipeline(scan.opps, stages, titles) };
    },
  );

  tool(
    "lever_stage_durations",
    "Time in stage",
    "Average, median and longest time candidates spend in each stage (days), from Lever's stage-change history, plus how " +
      "long current candidates have been waiting. Use for time-in-stage, bottleneck and speed questions.",
    {
      posting_id: multi("Only these postings"),
      archived: z.boolean().optional().describe("Omit = both active and archived (more history); false = active only"),
      created_at_start: when("Only candidates created on/after"),
      created_at_end: when("Only candidates created on/before"),
      confidentiality: confidentialitySchema,
      max_opportunities: maxOpps(1000, 5000),
    },
    async (a) => {
      const max = a.max_opportunities ?? 1000;
      const [stages, scan] = await Promise.all([
        stageNames(),
        scanOpportunities(
          {
            posting_id: a.posting_id,
            archived: a.archived,
            confidentiality: conf(a.confidentiality),
            created_at_start: start(a.created_at_start),
            created_at_end: end(a.created_at_end),
          },
          max,
        ),
      ]);
      return { scanned: scan.opps.length, capped: scan.capped, stages: summarizeStageDurations(scan.opps, stages, now()) };
    },
  );

  tool(
    "lever_list_interviews",
    "List interviews in a date range",
    "Find interviews scheduled between start and end across many candidates (Lever has no account-wide interview list, so " +
      "this checks each candidate's interviews; it can take a while). Filter to one interviewer with interviewer_email, or " +
      "mine=true for the current user. Narrow with posting_id when you can.",
    {
      start: z.union([z.string(), z.number()]).describe("From (YYYY-MM-DD = start of that day, ISO-8601, or epoch ms)"),
      end: z.union([z.string(), z.number()]).describe("To (YYYY-MM-DD = end of that day, ISO-8601, or epoch ms)"),
      interviewer_email: z.string().optional().describe("Only interviews this person is on"),
      mine: z.boolean().optional().describe("Only interviews the current user is on (call lever_whoami first)"),
      posting_id: multi("Only candidates on these postings"),
      include_archived: z.boolean().optional().describe("Also check archived candidates (default false)"),
      include_canceled: z.boolean().optional().describe("Include cancelled interviews (default false)"),
      confidentiality: confidentialitySchema,
      max_opportunities: maxOpps(150, 1000),
    },
    async (a) => {
      const from = start(a.start);
      const to = end(a.end);
      if (from === undefined || to === undefined) throw new Error("start and end are both required");
      const myEmail = options.userEmail ?? identity?.email;
      if (a.mine && !myEmail) throw new Error("mine=true needs to know who the user is: call lever_whoami first");
      const email = a.mine ? myEmail : a.interviewer_email;
      const scan = await scanOpportunities(
        { posting_id: a.posting_id, archived: a.include_archived ? undefined : false, confidentiality: conf(a.confidentiality) },
        a.max_opportunities ?? 150,
      );
      const found: Record<string, unknown>[] = [];
      for (const o of scan.opps) {
        const page = await lever.list<InterviewLike>(`/opportunities/${o.id}/interviews`, { limit: 100 }, 5);
        for (const iv of filterInterviews(page.data, { start: from, end: to, interviewerEmail: email, includeCanceled: a.include_canceled })) {
          found.push({
            opportunityId: o.id,
            candidate: o.name,
            id: iv.id,
            subject: iv.subject,
            start: new Date(iv.date as number).toISOString(),
            durationMinutes: iv.duration,
            timezone: iv.timezone,
            location: iv.location,
            canceled: !!iv.canceledAt,
            interviewers: (iv.interviewers ?? []).map((p) => ({ name: p.name, email: p.email })),
          });
        }
      }
      found.sort((x, y) => String(x.start).localeCompare(String(y.start)));
      return { scannedOpportunities: scan.opps.length, capped: scan.capped, interviews: found };
    },
  );

  // ===== Postings =====

  tool(
    "lever_list_postings",
    "List job postings",
    "List job postings with filters (state, team, department, location, commitment, tag, title text, owner, hiring manager). " +
      "Job descriptions are left out unless include contains 'content'. " +
      "Note: Lever only allows updated_at_* to be combined with confidentiality.",
    {
      text: z.string().optional().describe("Only postings whose title contains this text (case-insensitive; applied to fetched pages)"),
      owner_id: z.string().optional().describe("Only postings owned by this user id (applied to fetched pages)"),
      hiring_manager_id: z.string().optional().describe("Only postings with this hiring manager user id (applied to fetched pages)"),
      state: multi("published, internal, closed, draft, pending, rejected"),
      distribution_channel: multi("public, internal"),
      team: multi("Team (case-sensitive)"),
      department: multi("Department (case-sensitive)"),
      location: multi("Location (case-sensitive)"),
      commitment: multi("Commitment, e.g. Full-time (case-sensitive)"),
      group: z.string().optional().describe("Group results by: location, commitment, team, department"),
      tag: multi("Tag (case-sensitive)"),
      confidentiality: confidentialitySchema,
      updated_at_start: when("Updated on/after"),
      updated_at_end: when("Updated on/before"),
      include: z.array(z.enum(["content", "followers"])).optional().describe("Add the job description (content) or followers"),
      expand: z.array(z.enum(["user", "owner", "hiringManager", "followers"])).optional(),
      ...paging,
      ...fields,
    },
    async (a) => {
      let page: ListPage<Record<string, unknown>> = await lever.list(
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
          confidentiality: conf(a.confidentiality),
          updated_at_start: start(a.updated_at_start),
          updated_at_end: end(a.updated_at_end),
          include: a.include,
          expand: a.expand,
          limit: a.limit,
          offset: a.offset,
        } as Query,
        a.max_pages,
      );
      if (!a.include?.includes("content")) {
        page = { ...page, data: page.data.map(({ content: _omit, ...rest }) => rest) };
      }
      if (a.text || a.owner_id || a.hiring_manager_id) {
        const t = lower(a.text);
        page = filterPage(
          page,
          (p) =>
            (!t || lower(p.text).includes(t)) &&
            (!a.owner_id || idOf(p.owner) === a.owner_id) &&
            (!a.hiring_manager_id || idOf(p.hiringManager) === a.hiring_manager_id),
        );
      }
      return page;
    },
  );

  tool(
    "lever_get_posting",
    "Get a job posting",
    "Get one posting, including its description. Optionally also return its application form questions and/or which users and roles can access it.",
    {
      posting_id: id("posting"),
      distribution: z.enum(["internal", "external"]).optional().describe("Filter custom application questions"),
      expand: z.array(z.enum(["user", "owner", "hiringManager", "followers"])).optional(),
      include_application_form: z.boolean().optional().describe("Also fetch /postings/:id/apply"),
      include_access: z.boolean().optional().describe("Also fetch /postings/:id/users"),
      ...fields,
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
      const s = start(a.deleted_at_start);
      const e = end(a.deleted_at_end);
      if (s === undefined || e === undefined) throw new Error("deleted_at_start and deleted_at_end are both required");
      return lever.list("/postings/deleted", { deleted_at_start: s, deleted_at_end: e, limit: a.limit, offset: a.offset }, a.max_pages);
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
      confidentiality: confidentialitySchema,
      created_at_start: when("Created on/after"),
      created_at_end: when("Created on/before"),
      ...paging,
      ...fields,
    },
    (a) =>
      lever.list(
        "/requisitions",
        {
          requisition_code: a.requisition_code,
          status: a.status,
          confidentiality: conf(a.confidentiality),
          created_at_start: start(a.created_at_start),
          created_at_end: end(a.created_at_end),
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
    { requisition_id: id("requisition"), ...fields },
    (a) => lever.get(`/requisitions/${a.requisition_id}`),
  );

  // ===== Users =====

  tool(
    "lever_list_users",
    "List users",
    "List Lever users (recruiters, hiring managers, interviewers). Filter by email, access role, or name text.",
    {
      email: z.string().optional(),
      name: z.string().optional().describe("Only users whose name contains this text (case-insensitive; applied to fetched pages)"),
      access_role: z.enum(["super admin", "admin", "team member", "limited team member", "interviewer"]).optional(),
      include_deactivated: z.boolean().optional(),
      ...paging,
      ...fields,
    },
    async (a) => {
      const page = await lever.list<Record<string, unknown>>(
        "/users",
        { email: a.email, access_role: a.access_role, includeDeactivated: a.include_deactivated, limit: a.limit, offset: a.offset },
        a.max_pages,
      );
      if (!a.name) return page;
      const n = lower(a.name);
      return filterPage(page, (u) => lower(u.name).includes(n));
    },
  );

  tool(
    "lever_get_user",
    "Get a user",
    "Get one Lever user by id.",
    { user_id: id("user"), ...fields },
    (a) => lever.get(`/users/${a.user_id}`),
  );

  // ===== Reference / configuration data =====

  tool(
    "lever_get_reference_data",
    "Get account configuration / reference data",
    "Look up account configuration used to interpret other records: pipeline stages, tags, sources, " +
      "archive reasons, disposition stages, requisition custom fields, feedback (scorecard) templates, " +
      "and profile form templates. Pass id to fetch one item.",
    {
      kind: z.enum(Object.keys(REFERENCE_KINDS) as [ReferenceKind, ...ReferenceKind[]]),
      id: id("item").optional().describe("Fetch one item (stages, archive_reasons, requisition_fields, feedback_templates, form_templates)"),
      archive_reason_type: z.enum(["hired", "non-hired"]).optional().describe("archive_reasons only"),
      ...paging,
    },
    (a) => {
      const path = REFERENCE_KINDS[a.kind];
      if (a.id) {
        if (!REFERENCE_SINGLE_OK.has(a.kind)) throw new Error(`Fetching a single item is not supported for ${a.kind}`);
        return lever.get(`${path}/${a.id}`);
      }
      if (REFERENCE_UNPAGED.has(a.kind)) return lever.get(path);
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
      ...fields,
    },
    (a) =>
      lever.list(
        "/audit_events",
        {
          type: a.type,
          user_id: a.user_id,
          target_type: a.target_type,
          target_id: a.target_id,
          created_at_start: start(a.created_at_start),
          created_at_end: end(a.created_at_end),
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
    (a) => lever.get("/eeo/responses", { fromDate: start(a.from_date), toDate: end(a.to_date) }),
  );

  if (restricted && options.eeoPiiEnabled) {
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
          { created_at_start: start(a.created_at_start), created_at_end: end(a.created_at_end), expand: a.expand, limit: a.limit, offset: a.offset },
          a.max_pages,
        ),
    );
  }
}
