# lever-mcp-server

Local, **read-only** MCP server for the [Lever ATS API](https://hire.lever.co/developer/documentation), over stdio.

**New here?** Open the [overview page](https://claude.ai/artifact/87HQFYHVnKLFFLiTU91hce) for what it does, what each role
(recruiter, hiring manager, HR, recruiting operations, IT and Security) can do with it, and what administrators
need to set up.

## Documentation

| Document | For |
|---|---|
| [Overview](https://claude.ai/artifact/87HQFYHVnKLFFLiTU91hce) ([HTML file](docs/lever-assistant-overview.html)) | Everyone: capabilities, what each role can do, the two setups, administrator steps |
| [End-user guide](https://claude.ai/artifact/FTrZyjGAzfUwaFppXb3kss) ([HTML file](docs/lever-user-guide.html)) | Recruiters and hiring managers: 500 ready-to-use questions |
| [Administrator guide](docs/admin-guide.md) ([published page](https://claude.ai/artifact/RqEaYjJKa81fDVDVCycu4D), [HTML file](docs/lever-admin-guide.html)) | IT and Security: keys, installation, the two setups, verification, security model, operations |
| [Business requirements](docs/business-requirements.md) | Purpose, scope, personas, requirements (BR-n), risks, compliance |
| [Technical requirements](docs/technical-requirements.md) | Functional and non-functional requirements (FR-n, NFR-n), config, traceability to tests |
| [Architecture](docs/architecture.md) | Components, request flow, design decisions (ADRs), data handling, how to add a tool |

GitHub shows `.html` files as source code rather than rendering them. The first link for each guide opens
the rendered page (published on claude.ai; it opens for people it has been shared with). The HTML files are
self-contained: download or clone the repository and open them in any browser.

Source code is documented with TSDoc on every exported symbol.

## Read-only guarantee

`src/lever.ts` has exactly one network call, `fetch(..., { method: "GET" })`, and tools only see the
`LeverReader` interface (`get`, `list`, `download`). Tests assert both. No code path can send
POST/PUT/PATCH/DELETE, whatever the API key itself is allowed to do. All tools carry `readOnlyHint: true`.
Ids are validated (`[A-Za-z0-9_-]`) before they are put into URL paths.

## API key

The key is read on the first tool call (and cached), in this order:

1. `LEVER_API_KEY` env var (avoid on shared machines)
2. macOS Keychain, service `lever-api-key` (override with `LEVER_KEYCHAIN_SERVICE`):

Save it with:

```bash
npm run save-key
```

This opens a native macOS dialog with a hidden field. Paste the key and click **Save**. The script stores it
in the Keychain, then prints only the key's length and Lever's HTTP status (`200 OK` = working).

Avoid `security add-generic-password ... -w` with no value: its interactive prompt silently truncates
input to 128 characters (Lever keys can be ~645), which gives a `401 Invalid API key`.

The key is sent as HTTP Basic auth (key as username, blank password). It is never logged.

## Claude Desktop extension

For recruiters, hiring managers and HR, install the assistant as a Claude Desktop extension instead of the
manual steps below. Build both setups' installer files:

```bash
npm run build:extension   # → build/extensions/lever-assistant-<version>.mcpb and lever-assistant-restricted-<version>.mcpb
```

Each file installs with a double-click. Claude Desktop asks for the Lever API key, stores it securely and
passes it to the server as `LEVER_API_KEY`. The setup is fixed inside each file. See the
[administrator guide](docs/admin-guide.md), section 6. The files are unsigned until signed with
`npx mcpb sign`.

## Build & run

```bash
npm install
npm run build
node scripts/smoke.mjs     # spawns the server, lists tools, makes a few calls
```

## Development

```bash
npm run check              # type-check, lint (oxlint), unit tests, build — run before every commit
npm test                   # unit tests (vitest), no network or Keychain access
npm run test:coverage      # with coverage; thresholds: lines/functions/statements 90%, branches 80%
npm run test:watch         # re-run on change
npm run lint               # oxlint (typescript-eslint does not support TypeScript 7)
npm run docs:check         # rebuilds the end-user guide and fails if the committed copy is stale
node scripts/live-test.mjs # every tool against the real Lever account; prints structure only, never values
```

| Path | Contents |
|---|---|
| `src/index.ts` | Entry point: config → client → server → stdio |
| `src/config.ts` | Environment variables → typed config |
| `src/server.ts` | MCP server identity, model instructions, tool registration |
| `src/tools.ts` | All tool definitions (schemas, descriptions, request mapping) |
| `src/insights.ts` | Server-side summaries: pipeline counts, stage durations, interview filtering |
| `src/prompts.ts` | MCP prompts (workflow templates) |
| `src/dates.ts` | Time-zone-aware date parsing for filters |
| `src/audit.ts` | Optional local audit log |
| `src/lever.ts` | GET-only Lever client: auth, rate limit, retries, pagination, downloads |
| `src/format.ts` | Date conversion, result and error formatting |
| `src/documents.ts` | PDF/DOCX/HTML/text extraction |
| `test/` | Unit tests and fictional fixtures |
| `scripts/` | `save-key.sh`, smoke and live tests, docs build, `build-extension.mjs` |
| `extension/` | Extension icon |

`.mcp.json` registers it for Claude Code when opened in this folder. For Claude Desktop or other
clients, point them at `node /Users/simon/Documents/project-mcp-server-for-lever/dist/index.js`.

## Configuration

| Env var | Default | Purpose |
|---|---|---|
| `LEVER_PROFILE` | `standard` | `standard` (everyone) or `restricted` (named recruiting-ops, HR and compliance users). Anything else is `standard` |
| `LEVER_USER_EMAIL` | (unset) | Optional. Skips the "who are you?" form for a single-user install |
| `LEVER_TIMEZONE` | machine's zone | IANA zone for dates like `2026-03-31` (= that whole day there) |
| `LEVER_API_BASE` | `https://api.lever.co/v1` | API root |
| `LEVER_ENABLE_EEO_PII` | off | **Restricted setup only.** Registers `lever_list_eeo_responses_pii` (identifiable EEO data) |
| `LEVER_INCLUDE_CONFIDENTIAL` | off | **Restricted setup only.** Include confidential jobs, candidates and requisitions by default, summaries included. Needs a key created with confidential access |
| `LEVER_MAX_OUTPUT_CHARS` | `100000` | Results above this keep whole records only (always valid JSON) |
| `LEVER_MAX_DOWNLOAD_MB` | `25` | Largest resume/file/offer download accepted |
| `LEVER_AUDIT_LOG` | (unset) | Path of a JSON-lines log of tool calls (tool, time, outcome, Lever ids; no names, emails or text) |
| `LEVER_KEYCHAIN_SERVICE` | `lever-api-key` (standard), `lever-api-key-restricted` (restricted) | Keychain item name |

Set these in the `env` block of `.mcp.json` (or your client's MCP settings), then restart the client.

Rate limiting: a client-side token bucket of 8 req/s with bursts of 15 (Lever allows 10/s, bursts of 20).
429 and 503 responses are retried with exponential backoff, honouring `Retry-After`, within a 90-second
overall budget per request. The limit is per server process: several Claude sessions each start their own.

## Tools

| Tool | Endpoint(s) |
|---|---|
| `lever_whoami` | Who "me" is: from `LEVER_USER_EMAIL`, the session, or a form asking for email and role; checked with `GET /users?email=` |
| `lever_list_opportunities` | `GET /opportunities` (all documented filters; dates accept ISO or epoch ms) |
| `lever_get_opportunity` | `GET /opportunities/:id` |
| `lever_list_deleted_opportunities` | `GET /opportunities/deleted` |
| `lever_get_contact` | `GET /contacts/:id` |
| `lever_get_opportunity_records` | `GET /opportunities/:id/{interviews,panels,feedback,notes,offers,forms,referrals,resumes,files,file_actions}[/:rid]` |
| `lever_read_document` | `GET /opportunities/:id/{resumes,files,offers}/:did/download` → text (PDF/DOCX/HTML/text) |
| `lever_list_deleted_applications` | `GET /applications/deleted` |
| `lever_pipeline_summary` | Counts per stage, overall and per posting (computed server-side from `/opportunities` + `/stages`) |
| `lever_stage_durations` | Days spent in each stage, from `stageChanges` history |
| `lever_list_interviews` | Interviews in a date range across candidates (`/opportunities/:id/interviews` per candidate) |
| `lever_list_postings` / `lever_get_posting` | `GET /postings`, `/postings/:id` (+ `/apply`, `/users`) |
| `lever_list_deleted_postings` | `GET /postings/deleted` |
| `lever_list_requisitions` / `lever_get_requisition` | `GET /requisitions[/:id]` |
| `lever_list_users` / `lever_get_user` | `GET /users[/:id]` |
| `lever_get_reference_data` | `GET /stages, /tags, /sources, /archive_reasons, /disposition_stages, /requisition_fields, /feedback_templates, /form_templates` |
| `lever_list_audit_events` | `GET /audit_events` (paid add-on) |
| `lever_list_eeo_responses` | `GET /eeo/responses` (anonymous) |
| `lever_list_eeo_responses_pii` | `GET /eeo/responses/pii`, **only when `LEVER_ENABLE_EEO_PII=true`** |

Deprecated `/candidates/*` and per-application endpoints are deliberately not used.

Most tools accept `fields` to return only some fields. `lever_list_postings` leaves job descriptions out unless
`include` contains `content`, and also filters by title `text`, `owner_id` and `hiring_manager_id`;
`lever_list_users` filters by `name`; `lever_list_opportunities` by `owner_id`. Notes marked secret in Lever
are hidden unless `include_secret_notes` is set.

## Two setups

The assistant is rolled out to everyone, in two setups:

| | Standard | Restricted |
|---|---|---|
| Who | All recruiters and hiring managers | Named recruiting-ops, HR and compliance users |
| `LEVER_PROFILE` | `standard` (the default; what `.mcp.json` uses) | `restricted` |
| API key | A key **without** confidential access, in Keychain item `lever-api-key` | A key **with** confidential access and audit events, in `lever-api-key-restricted` |
| Save the key with | `npm run save-key` | `npm run save-key:restricted` |
| Confidential records | Never. The option isn't offered and nothing but `non-confidential` is sent, even if a confidential key is used by mistake | With `LEVER_INCLUDE_CONFIDENTIAL=true`, or per request |
| EEO data linked to names | Never registered | With `LEVER_ENABLE_EEO_PII=true`, for its approved purpose |

The standard setup's limits are enforced in code, not only by its key or settings: `LEVER_ENABLE_EEO_PII` and
`LEVER_INCLUDE_CONFIDENTIAL` are ignored unless `LEVER_PROFILE=restricted`.

**Restricted users** keep the committed standard `.mcp.json` and override it on their own machine with a local
(uncommitted) server entry of the same name, which takes precedence in Claude Code:

```bash
claude mcp add lever-readonly --scope local -e LEVER_PROFILE=restricted -e LEVER_INCLUDE_CONFIDENTIAL=true -e LEVER_ENABLE_EEO_PII=true -- node /Users/simon/Documents/project-mcp-server-for-lever/dist/index.js
```

## Confidential records

Lever hides confidential jobs, candidates and requisitions unless a request asks for them
(`confidentiality=all`), and only keys **created** with confidential access may ask. With
`LEVER_INCLUDE_CONFIDENTIAL=true` in the restricted setup, every tool that supports it asks by default, so
pipeline counts and interview searches include confidential jobs. An explicit `confidentiality` argument still wins. Turn it on
only after saving a confidential-access key; with the current key it causes 403 errors.

## Who is "me"?

A Lever API key belongs to the whole account, so the server can't tell who is asking. The first time someone
asks about "my jobs" or "my interviews", `lever_whoami` shows a short form in the Claude app (MCP
elicitation) asking for their Lever email and role: recruiter, hiring manager or HR. The answer is checked
against Lever's users and kept in memory until Claude is closed; it is never written to disk or the audit log.
Clients that can't show forms fall back to Claude asking in chat. Set `LEVER_USER_EMAIL` to skip the form.

This is a convenience for filtering, not authentication: everyone using the installation still sees what
the shared key can see.

## Prompts

Ready-made workflows that appear in the client's prompt menu: `monday_briefing`, `interview_prep`,
`candidate_debrief`, `job_health_check`, `pipeline_report`.

## Data sensitivity

The key has no confidential-data access (verified 2026-11-30: `confidentiality=all` → 403), and no audit-events access. Tool output includes candidate PII, compensation (offers),
and EEO demographics. Everything stays local except the calls to `api.lever.co`, and whatever the
connected MCP client sends on to its model.

## End-user guide

`docs/lever-user-guide.html` is a self-contained HTML5 guide for recruiters and hiring managers: 500 searchable
example questions in 25 topics, setup steps, a tool reference, and limits/privacy guidance. Open it in any browser.

The administrator guide is written in `docs/admin-guide.md` and built to HTML with the same command.

Edit questions in `docs/use-cases.src.mjs` (and page layout in `docs/guide.template.html`), then rebuild:

```bash
npm run build:docs   # regenerates the overview and both guides (docs/lever-*.html and docs/*-site/)
```
