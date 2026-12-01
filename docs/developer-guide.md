# Developer Guide

For people who build, test or change the Lever assistant. If you just want to use it, see the
[README](../README.md). If you're installing it for others, see the [administrator guide](admin-guide.md).

## In short

- It's a local MCP server written in TypeScript. Claude starts it on the user's computer and talks to it over
  stdio.
- It reads from the Lever API and can't write: there is one network call, and it always uses HTTP GET.
- `npm run check` must pass before every commit. It type-checks, lints, runs the unit tests and builds.

## Set up

```bash
npm ci                  # install dependencies from the lockfile
npm run build           # compile TypeScript into dist/
node scripts/smoke.mjs  # start the server, list its tools, make a few calls
```

Node.js 20 or later. Developed on Node 24.

## Everyday commands

| Command | What it does |
|---|---|
| `npm run check` | Type-check, lint, unit tests and build. Run before every commit |
| `npm test` | Unit tests (vitest). No network or Keychain access |
| `npm run test:coverage` | Tests with coverage. Fails below 90% lines, functions and statements, or 80% branches |
| `npm run test:watch` | Re-run tests as you edit |
| `npm run lint` | oxlint. (`typescript-eslint` doesn't support TypeScript 7) |
| `npm run build:docs` | Rebuild the overview and both guides from their sources |
| `npm run docs:check` | Fail if the committed guides differ from a fresh build |
| `npm run build:extension` | Build the two Claude Desktop extension files into `build/extensions/` |
| `node scripts/live-test.mjs` | Call every tool against the real Lever account. Prints structure only, never record values |

## Project layout

| Path | Contents |
|---|---|
| `src/index.ts` | Entry point: configuration → Lever client → MCP server → stdio |
| `src/config.ts` | Environment variables → typed configuration |
| `src/server.ts` | Server name, version and the instructions sent to the model |
| `src/tools.ts` | Every tool: input schema, description, and how it maps to Lever requests |
| `src/insights.ts` | Server-side summaries: pipeline counts, time in stage, interview filtering |
| `src/prompts.ts` | The five ready-made workflows |
| `src/dates.ts` | Time-zone-aware date handling |
| `src/audit.ts` | Optional local audit log |
| `src/lever.ts` | The GET-only Lever client: authentication, rate limit, retries, paging, downloads |
| `src/format.ts` | Field selection, size limits and error messages |
| `src/documents.ts` | Text extraction from PDF, Word, HTML and text files |
| `test/` | Unit tests and fictional sample files |
| `scripts/` | Key saving, smoke and live tests, docs build, extension build |
| `extension/` | Extension icon |
| `docs/` | Guides, requirements and design documents |

Every exported function, class and type has a TSDoc comment.

## How it stays read-only

- `src/lever.ts` has one network call, `fetch(..., { method: "GET" })`.
- Tools only see the `LeverReader` interface (`get`, `list`, `download`), never the client itself.
- Tests check both, and every tool is marked `readOnlyHint: true`.
- Ids are checked (`[A-Za-z0-9_-]{1,64}`) before they're put into a URL.

## The API key

The server looks for the key on the first tool call, then remembers it:

1. `LEVER_API_KEY`. The Claude Desktop extension uses this to pass the key it stored for the user.
2. On macOS, the Keychain item `lever-api-key` (or `lever-api-key-restricted` in the restricted setup).

For a manual install, save the key with `npm run save-key` or `npm run save-key:restricted`. It opens a hidden
input dialog and reports the key's length and whether Lever accepts it. Don't use `security add-generic-password
… -w` on its own: its prompt cuts input at 128 characters, and Lever keys are about 645.

The key is sent as HTTP Basic auth (key as username, blank password) and is never logged.

## Two setups

| | Standard | Restricted |
|---|---|---|
| Who | All recruiters and hiring managers | Named recruiting-ops, HR and compliance users |
| `LEVER_PROFILE` | `standard` (also the default) | `restricted` |
| Confidential records | Never. The option isn't offered, and only `non-confidential` is ever sent | With `LEVER_INCLUDE_CONFIDENTIAL=true`, or per request |
| EEO answers linked to names | The tool isn't registered | With `LEVER_ENABLE_EEO_PII=true` |

The standard limits are enforced in code: the two sensitive settings are ignored unless
`LEVER_PROFILE=restricted`, so a wrong key or setting can't open them up.

For a manual restricted install in Claude Code, register a local server entry that overrides the project's
`.mcp.json`:

```bash
claude mcp add lever-readonly --scope local -e LEVER_PROFILE=restricted -e LEVER_INCLUDE_CONFIDENTIAL=true \
  -- node <path-to-repo>/dist/index.js
```

## Settings

All settings are environment variables. Blank values and unfilled `${…}` placeholders count as not set.

| Setting | Default | Purpose |
|---|---|---|
| `LEVER_PROFILE` | `standard` | `standard` or `restricted`. Anything else is `standard` |
| `LEVER_API_KEY` | (unset) | The key, instead of the Keychain |
| `LEVER_USER_EMAIL` | (unset) | The user's Lever email. Skips the "who are you?" question |
| `LEVER_TIMEZONE` | the computer's zone | IANA zone for dates like `2026-03-31`, which means that whole day there |
| `LEVER_INCLUDE_CONFIDENTIAL` | off | Restricted only. Include confidential records by default |
| `LEVER_ENABLE_EEO_PII` | off | Restricted only. Registers `lever_list_eeo_responses_pii` |
| `LEVER_AUDIT_LOG` | (unset) | File for a JSON-lines log of tool calls: tool, time, outcome and Lever ids only |
| `LEVER_KEYCHAIN_SERVICE` | by setup | Keychain item holding the key |
| `LEVER_API_BASE` | `https://api.lever.co/v1` | API root. EU accounts use `https://api.eu.lever.co/v1` |
| `LEVER_MAX_OUTPUT_CHARS` | `100000` | Size limit for one result. Larger lists keep whole records only |
| `LEVER_MAX_DOWNLOAD_MB` | `25` | Largest document read |

Rate limiting: up to 8 requests a second with bursts of 15 (Lever allows 10 and 20). Requests that get 429 or
503 are retried with backoff, honouring `Retry-After`, for up to 90 seconds in total.

## Tools

| Tool | Lever endpoint(s) |
|---|---|
| `lever_whoami` | Who "me" is, from `LEVER_USER_EMAIL`, the session, or a short form; checked with `GET /users?email=` |
| `lever_list_opportunities` | `GET /opportunities` with all documented filters, plus `owner_id` |
| `lever_get_opportunity` | `GET /opportunities/:id` |
| `lever_get_contact` | `GET /contacts/:id` |
| `lever_get_opportunity_records` | `GET /opportunities/:id/{interviews,panels,feedback,notes,offers,forms,referrals,resumes,files,file_actions}[/:rid]` |
| `lever_read_document` | `GET /opportunities/:id/{resumes,files,offers}/:did/download`, returned as text |
| `lever_pipeline_summary` | Counts per stage, overall and per posting, worked out from `/opportunities` and `/stages` |
| `lever_stage_durations` | Days in each stage, from each candidate's stage history |
| `lever_list_interviews` | Interviews in a date range, checking each candidate's interviews |
| `lever_list_postings` / `lever_get_posting` | `GET /postings`, `/postings/:id` (plus `/apply` and `/users`) |
| `lever_list_requisitions` / `lever_get_requisition` | `GET /requisitions[/:id]` |
| `lever_list_users` / `lever_get_user` | `GET /users[/:id]` |
| `lever_get_reference_data` | Stages, tags, sources, archive reasons, disposition stages, requisition fields, templates |
| `lever_list_deleted_opportunities` / `_applications` / `_postings` | The matching `/deleted` endpoints |
| `lever_list_audit_events` | `GET /audit_events`. Needs the audit permission on the key |
| `lever_list_eeo_responses` | `GET /eeo/responses` (anonymous) |
| `lever_list_eeo_responses_pii` | `GET /eeo/responses/pii`. Restricted setup with `LEVER_ENABLE_EEO_PII=true` only |

Most tools accept `fields` to return only some fields. `lever_list_postings` leaves job descriptions out unless
`include` contains `content`. Notes marked secret in Lever are hidden unless `include_secret_notes` is set.
Deprecated `/candidates/*` endpoints aren't used.

## Workflows (MCP prompts)

`monday_briefing`, `interview_prep`, `candidate_debrief`, `job_health_check`, `pipeline_report`. They appear in
the Claude app's prompt menu and only produce instructions; they fetch nothing themselves.

## Who is "me"?

A Lever API key belongs to the whole account, so the server can't tell who's asking. When someone asks about
"my jobs", `lever_whoami` shows a short form asking for their Lever email and role, checks the email against
Lever, and remembers it until Claude is closed. If the app can't show forms, Claude asks in chat instead. This
filters results for convenience; it doesn't sign anyone in.

## Data handling

Results can include candidate personal data, compensation and EEO answers. The server stores none of it. Only the
calls to Lever leave the computer, plus whatever the Claude app sends to the model as part of the conversation.
The optional audit log holds tool names and Lever ids only.

## The guides

| Source | Builds to |
|---|---|
| `docs/use-cases.src.mjs` + `docs/guide.template.html` | `docs/lever-user-guide.html` and `docs/site/` |
| `docs/admin-guide.md` + `docs/admin-guide.template.html` | `docs/lever-admin-guide.html` and `docs/admin-site/` |
| `docs/overview.template.html` | `docs/lever-assistant-overview.html` and `docs/overview-site/` |

Edit the source, then run `npm run build:docs`. The `*-site/` folders are the versions published on claude.ai;
people opening files locally should use the `docs/lever-*.html` files.

## Extensions

`npm run build:extension` builds `lever-assistant-<version>.mcpb` (standard) and
`lever-assistant-restricted-<version>.mcpb` into `build/extensions/`. Each contains the compiled server, its
production dependencies, the icon and a manifest with the setup fixed. Both are checked with `mcpb validate`.
They're unsigned; sign them with `npx mcpb sign`.

## Before you commit

1. `npm run check`
2. `npm run docs:check`, if you changed a guide
3. `node scripts/live-test.mjs`, if you changed how a tool talks to Lever
