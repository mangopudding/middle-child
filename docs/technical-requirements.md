# Technical Requirements: Lever Read-Only MCP Server

| | |
|---|---|
| **Document** | Technical Requirements (TRD) |
| **Version** | 0.6 (server 0.6.0) |
| **Related** | [Business Requirements](business-requirements.md) · [Architecture](architecture.md) |

> **In short.** This is the detailed checklist of what the assistant must do and how each point is tested. It
> covers the 22 tools, how dates, large results and errors behave, the security rules (read-only, key handling,
> the two setups), reliability (rate limits, retries, time limits) and the settings. Section 8 links every
> business requirement to the code and tests that cover it.

This document turns the [business requirements](business-requirements.md) (BR-n) into testable technical
requirements. Each requirement names the code that implements it and the tests that verify it.

## 1. Platform and dependencies

| ID | Requirement |
|---|---|
| TR-P1 | Runtime: Node.js 20 or later (built-in `fetch`, `AbortSignal.timeout`, top-level `await`). Developed on Node 24. |
| TR-P2 | Language: TypeScript in `strict` mode, compiled to ES2022 ES modules (`NodeNext`). |
| TR-P3 | Protocol: Model Context Protocol over **stdio**, using `@modelcontextprotocol/sdk` 1.x. |
| TR-P4 | Input validation: `zod` schemas on every tool. |
| TR-P5 | Document text: `unpdf` (PDF) and `mammoth` (DOCX). No native binaries. |
| TR-P6 | Key storage: macOS Keychain via the `security` CLI; `LEVER_API_KEY` env var as fallback on any OS. |
| TR-P7 | Tests: `vitest`, with coverage through `@vitest/coverage-v8`. |
| TR-P8 | Lint: `oxlint`. (`typescript-eslint` does not support TypeScript 7.) |

## 2. Functional requirements

### 2.1 Tools

The server exposes 21 tools, plus 1 more when the EEO-with-names switch is on, and 5 prompts. All tools are read-only.

| ID | Tool | Lever endpoint(s) | BR |
|---|---|---|---|
| FR-1 | `lever_list_opportunities` | `GET /opportunities` with all documented filters | BR-2, BR-3 |
| FR-2 | `lever_get_opportunity` | `GET /opportunities/:id` | BR-2 |
| FR-3 | `lever_list_deleted_opportunities` | `GET /opportunities/deleted` | BR-9 |
| FR-4 | `lever_get_contact` | `GET /contacts/:id` | BR-2 |
| FR-5 | `lever_get_opportunity_records` | `GET /opportunities/:id/{interviews,panels,feedback,notes,offers,forms,referrals,resumes,files,file_actions}[/:rid]` | BR-4 |
| FR-6 | `lever_read_document` | `GET /opportunities/:id/{resumes,files,offers}/:did/download` | BR-5 |
| FR-7 | `lever_list_deleted_applications` | `GET /applications/deleted` | BR-9 |
| FR-8 | `lever_list_postings` | `GET /postings` | BR-6 |
| FR-9 | `lever_get_posting` | `GET /postings/:id`, optionally `/apply` and `/users` | BR-6 |
| FR-10 | `lever_list_deleted_postings` | `GET /postings/deleted` | BR-9 |
| FR-11 | `lever_list_requisitions` | `GET /requisitions` | BR-7 |
| FR-12 | `lever_get_requisition` | `GET /requisitions/:id` | BR-7 |
| FR-13 | `lever_list_users` | `GET /users` | BR-8 |
| FR-14 | `lever_get_user` | `GET /users/:id` | BR-8 |
| FR-15 | `lever_get_reference_data` | `GET /stages`, `/tags`, `/sources`, `/archive_reasons`, `/disposition_stages`, `/requisition_fields`, `/feedback_templates`, `/form_templates` | BR-8 |
| FR-16 | `lever_list_audit_events` | `GET /audit_events` | BR-10 |
| FR-17 | `lever_list_eeo_responses` | `GET /eeo/responses` (anonymous) | BR-11 |
| FR-18 | `lever_list_eeo_responses_pii` | `GET /eeo/responses/pii`, **registered only when enabled** | BR-12 |
| FR-30 | `lever_whoami` | `GET /users?email=` with the email from the setting, chat, or a form | BR-19, BR-23 |
| FR-31 | `lever_pipeline_summary` | `GET /stages`, `GET /opportunities?expand=applications` (paged), `GET /postings/:id` for titles; counted server-side | BR-3, BR-20 |
| FR-32 | `lever_stage_durations` | `GET /stages`, `GET /opportunities` (paged); durations from `stageChanges` | BR-20 |
| FR-33 | `lever_list_interviews` | `GET /opportunities` then `GET /opportunities/:id/interviews` per candidate, filtered by date and interviewer | BR-4, BR-19, BR-20 |

Deprecated Lever endpoints (`/candidates/*`, `/opportunities/:id/applications`) are not used.

### 2.2 Behaviour

| ID | Requirement | Implemented in | Verified by |
|---|---|---|---|
| FR-20 | Date filters accept `YYYY-MM-DD`, ISO-8601 or epoch ms and are sent as epoch ms. A bare date is the **whole day in the configured time zone**: start-of-day for `*_start`/`from`, 23:59:59.999 for `*_end`/`to`. Date-times without an offset use the same zone. Impossible or unparseable dates return a tool error naming the value. | `dates.ts` `toMs` | `dates.test.ts`, `tools.test.ts` |
| FR-21 | Multi-value filters accept a string or an array and are sent as repeated query parameters. | `lever.ts` `buildUrl` | `lever.test.ts` |
| FR-22 | List tools accept `limit` (1–100), `offset` (cursor) and `max_pages` (1–50) and return `{data, next, hasNext}`. | `lever.ts` `list` | `lever.test.ts` |
| FR-23 | `resumes` and `files` lists are fetched without paging parameters (Lever returns HTTP 400 if they are sent). | `tools.ts` `UNPAGED_RECORD_KINDS` | `tools.test.ts` |
| FR-24 | Deleted-application and deleted-posting tools require both window bounds. | `tools.ts` | `tools.test.ts` |
| FR-25 | Document extraction returns text for PDF, DOCX, HTML and text files, and a `note` (not an error) for unsupported or image-only files. | `documents.ts` | `documents.test.ts` |
| FR-26 | `lever_get_reference_data` rejects an `id` for kinds without single-item endpoints (`tags`, `sources`, `disposition_stages`). | `tools.ts` | `tools.test.ts` |
| FR-27 | Lever errors become MCP results with `isError: true`, the status, Lever's code and message, the URL path and a remediation hint for 401/403/404. | `format.ts` `errorResult` | `format.test.ts`, `tools.test.ts` |
| FR-28 | Results larger than the configured limit are shortened **and stay valid JSON**: lists keep as many whole records as fit plus a `truncated` object (`returned`, `omitted`, guidance); other values become `{truncated, note, preview}`. | `format.ts` `okResult` | `format.test.ts`, `tools.test.ts` |
| FR-34 | Record-returning tools accept `fields`; only those top-level fields (plus `id`) are returned, for list and single-record envelopes. | `format.ts` `projectFields` | `format.test.ts`, `tools.test.ts` |
| FR-35 | `lever_list_postings` omits job descriptions (`content`) unless `include` contains `content`. | `tools.ts` | `tools.test.ts` |
| FR-36 | Client-side filters Lever lacks: postings by title `text`, `owner_id`, `hiring_manager_id`; users by `name`; opportunities by `owner_id`. They apply to fetched pages and the result reports `scanned`. | `tools.ts` `filterPage` | `tools.test.ts` |
| FR-37 | Notes marked `secret` are left out (list) or redacted (single) unless `include_secret_notes` is true; lists report `secretNotesHidden`. | `tools.ts` | `tools.test.ts` |
| FR-38 | Summary tools scan at most `max_opportunities` records (default 1000; interviews 150) and report `scanned` and `capped`. | `tools.ts`, `insights.ts` | `insights.test.ts`, `tools.test.ts` |
| FR-39 | Prompts `monday_briefing`, `interview_prep`, `candidate_debrief`, `job_health_check`, `pipeline_report` produce instructions only and reference only registered tools. | `prompts.ts` | `tools.test.ts` |
| FR-40 | `lever_whoami` resolves identity in order: `LEVER_USER_EMAIL`; an `email` argument (given in chat); the identity already known this session; otherwise an MCP form (elicitation) with a required email field (`format: email`) and a required role pick-list (recruiter, hiring manager, HR). Declined, cancelled or invalid answers, or clients without form support, return `identified: false` with instructions to ask in chat. Emails that match no Lever user are not remembered. | `tools.ts` | `tools.test.ts` |
| FR-42 | With `LEVER_INCLUDE_CONFIDENTIAL` on, every tool with a `confidentiality` filter (opportunities, postings, requisitions, pipeline summary, stage durations, interviews) sends `confidentiality=all` unless the caller passes a value. Off: nothing is sent, so Lever's default (non-confidential) applies. Tool schemas describe the effective default. | `config.ts`, `tools.ts` | `config.test.ts`, `tools.test.ts` |
| FR-43 | `LEVER_PROFILE` selects the setup: `restricted`, or `standard` for anything else including unset. In `standard`, `LEVER_ENABLE_EEO_PII` and `LEVER_INCLUDE_CONFIDENTIAL` are ignored, `lever_list_eeo_responses_pii` is never registered, a `confidentiality` of `all`/`confidential` is rejected before any request, and no value other than `non-confidential` is ever sent. Server instructions and `lever_whoami` state the setup. | `config.ts`, `tools.ts`, `server.ts` | `config.test.ts`, `tools.test.ts` |
| FR-44 | Environment values that are blank or an unfilled placeholder (`${…}`, as a Claude Desktop extension leaves for a blank optional setting) are treated as unset, including `LEVER_API_KEY`. | `config.ts`, `lever.ts` | `config.test.ts`, `lever.test.ts` |
| FR-45 | `npm run build:extension` produces two Claude Desktop extensions (MCPB manifest 0.3): `lever-assistant` (standard) and `lever-assistant-restricted`, each with the compiled server, production dependencies from the lockfile, an icon, a tool list taken from the server, and a fixed `LEVER_PROFILE`. The API key is a required **sensitive** setting passed as `LEVER_API_KEY`. Both manifests pass `mcpb validate`. | `scripts/build-extension.mjs` | Build-time validation; unpacked bundles run and checked in both setups |
| FR-41 | The answer includes the role and a hint for what "my jobs" means for it (hiring manager → `hiring_manager_id`; recruiter → `owner_id`). `mine=true` on `lever_list_interviews` uses the setting or the session identity, and asks Claude to call `lever_whoami` first otherwise. | `tools.ts` | `tools.test.ts` |
| FR-29 | On connect, the server sends model instructions describing Lever's data model and reminding it that results contain personal data. | `server.ts` | `tools.test.ts` |

## 3. Non-functional requirements

### 3.1 Security and privacy

| ID | Requirement | Implemented in | Verified by |
|---|---|---|---|
| NFR-S1 | **Read-only by construction**: the only network call uses `method: "GET"`. The client exposes no other request method. | `lever.ts` `rawGet` | `lever.test.ts` (method assertion; prototype surface) |
| NFR-S2 | Every tool is annotated `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`. Tool names start with `lever_get_`, `lever_list_` or `lever_read_`. | `tools.ts` | `tools.test.ts` |
| NFR-S3 | Ids placed in URL paths must match `^[A-Za-z0-9_-]{1,64}$`; invalid ids are rejected before any request. | `tools.ts` `ID_PATTERN` | `tools.test.ts` |
| NFR-S4 | The API key is read from `LEVER_API_KEY` or the Keychain, sent only in the `Authorization` header, and never logged, returned or written to disk by the server. | `lever.ts` `resolveApiKey` | `lever.test.ts`; code review |
| NFR-S5 | Error messages include the URL path only, never the query string (which can hold emails or other filter values). | `lever.ts` `LeverApiError` | `lever.test.ts` |
| NFR-S6 | Errors never include stack traces. | `format.ts` | `format.test.ts` |
| NFR-S7 | The EEO-with-names tool is not registered unless `LEVER_ENABLE_EEO_PII` is explicitly truthy. | `config.ts`, `tools.ts` | `config.test.ts`, `tools.test.ts` |
| NFR-S8 | The server stores no candidate content at rest and keeps no cache between calls. The only optional file is the audit log (NFR-S12), which holds tool names and Lever record ids. | Design | Code review |
| NFR-S9 | Secrets are kept out of source control: `.env*` is git-ignored, and the key is checked against tracked files before each commit. | `.gitignore`; release checklist | Manual |
| NFR-S10 | Downloads larger than `LEVER_MAX_DOWNLOAD_MB` (default 25) are refused: by `Content-Length` before reading, or as soon as the streamed body passes the limit. | `lever.ts` `download` | `lever.test.ts` |
| NFR-S11 | `save-key.sh` never places the key on a command line: it reaches `security` (`-i`) and `curl` (`-K -`) on stdin via the shell's built-in `printf`, after a character-set check. | `scripts/save-key.sh` | Manual (stdin mechanisms verified) |
| NFR-S12 | The optional audit log (`LEVER_AUDIT_LOG`) records tool name, time, outcome, duration, argument names and id-shaped values of `*_id` arguments only — never emails, names, text or dates. The file is created with mode 0600. A failing sink never breaks a tool call. | `audit.ts` | `audit.test.ts`, `tools.test.ts` |
| NFR-S13 | Server instructions tell the model to treat candidate-written text (resumes, form answers) as data, never as instructions. | `server.ts` | Code review |
| NFR-S15 | Each setup has its own Keychain item (`lever-api-key`, `lever-api-key-restricted`) so the confidential-access key is only on machines of restricted users. The standard setup stays safe even if given a confidential-access key by mistake (FR-43). | `config.ts`, `scripts/save-key.sh` | `config.test.ts`, `tools.test.ts` |
| NFR-S14 | The user's identity is held in server memory only for the life of the process; it is never written to disk, logs or the audit log. It is a filtering convenience, not authentication, and grants no extra access. | `tools.ts` | `tools.test.ts`; code review |

### 3.2 Reliability and performance

| ID | Requirement | Implemented in | Verified by |
|---|---|---|---|
| NFR-R1 | Client-side token bucket: 8 requests/s steady, burst 15 (Lever allows 10/s with bursts to 20). | `lever.ts` `RateLimiter` | `lever.test.ts` |
| NFR-R2 | Retry HTTP 429 and 503, honouring `Retry-After` seconds; otherwise exponential backoff from 500 ms, doubling, capped at 30 s, plus up to 250 ms jitter. At most 5 retries. | `lever.ts` | `lever.test.ts` |
| NFR-R3 | Retry network errors with the same backoff; other 4xx/5xx are not retried. | `lever.ts` | `lever.test.ts` |
| NFR-R4 | Each attempt times out after 60 s, and each request (all retries included) has a 90 s overall budget: no retry starts if its wait would pass the deadline. | `lever.ts` | `lever.test.ts` |
| NFR-R5 | The API key is resolved lazily on the first tool call and cached; a failed lookup is not cached, so fixing the key needs no restart. | `lever.ts` `authHeader` | `lever.test.ts` |
| NFR-R6 | The server starts and lists tools even with no key configured. | `index.ts` | `scripts/smoke.mjs` |

### 3.3 Maintainability and quality

| ID | Requirement |
|---|---|
| NFR-M1 | Every exported function, class and type has TSDoc describing behaviour, parameters and failure modes. |
| NFR-M2 | Modules have one responsibility each (config, HTTP client, formatting, documents, tools, server, entry point). |
| NFR-M3 | All collaborators (fetch, clock, key source) are injectable so units are tested without network or Keychain. |
| NFR-M4 | Coverage thresholds enforced by `npm run test:coverage`: lines ≥ 90%, functions ≥ 90%, branches ≥ 80%, statements ≥ 90%. |
| NFR-M5 | `npm run check` (type-check, lint, tests, build) must pass before every commit. |
| NFR-M7 | `npm run docs:check` fails when the committed end-user guide differs from a fresh build. |
| NFR-M8 | The server version comes from `package.json` only. |
| NFR-M6 | Unit tests never call the real Lever API (`LEVER_API_KEY` is blanked in the test environment). |

## 4. Configuration

| Variable | Default | Purpose |
|---|---|---|
| `LEVER_API_KEY` | (unset) | API key. Overrides the Keychain. Avoid on shared machines. |
| `LEVER_KEYCHAIN_SERVICE` | `lever-api-key` (standard) / `lever-api-key-restricted` (restricted) | Keychain item holding the key. |
| `LEVER_API_BASE` | `https://api.lever.co/v1` | API root, for example `https://api.eu.lever.co/v1`. |
| `LEVER_MAX_OUTPUT_CHARS` | `100000` | Truncation limit per tool result. Invalid values fall back to the default. |
| `LEVER_ENABLE_EEO_PII` | off | Restricted setup only. `1`/`true`/`yes` registers `lever_list_eeo_responses_pii`. |
| `LEVER_USER_EMAIL` | (unset) | Optional. The user's Lever email; skips the identity form. |
| `LEVER_INCLUDE_CONFIDENTIAL` | off | Restricted setup only. `1`/`true`/`yes` includes confidential records by default. Needs a confidential-access key. |
| `LEVER_PROFILE` | `standard` | `standard` or `restricted`; anything else is `standard`. |
| `LEVER_TIMEZONE` | machine's zone | IANA zone for dates without an offset. Invalid names fall back to the machine's zone. |
| `LEVER_MAX_DOWNLOAD_MB` | `25` | Largest download accepted. |
| `LEVER_AUDIT_LOG` | (unset) | Path for the JSON-lines audit log. |

## 5. API key permissions

The key needs **read** permission on the endpoints in section 2.1. Recommended:

- Do **not** grant write permissions; they are never used.
- Grant confidential access only if confidential jobs must be visible (BR-14). It can only be set when the
  key is created.
- Audit events need the Lever audit add-on plus permission on the key.

Live status of the current key (2026-11-30): all standard read endpoints work; `confidentiality=all` and
`/audit_events` return 403.

**Two keys** (decided 2026-12-01, see BRD §13): a **standard key** for everyone, with read permissions as
above and **no** confidential access, saved with `npm run save-key`; and a **restricted key** for named
users, as below, saved with `npm run save-key:restricted`.

**Restricted key** (decided 2026-11-30, see BRD §13): production account, read-only endpoint
permissions as above, **confidential access enabled** at creation, and the **audit events** permission
(the audit add-on is licensed). Save it with `npm run save-key:restricted`, then run `LEVER_PROFILE=restricted node scripts/live-test.mjs`:
`confidentiality=all` and `lever_list_audit_events` should both succeed. Then set
`LEVER_INCLUDE_CONFIDENTIAL=true` so summaries and searches include confidential records by default.

## 6. Lever API behaviours relied on

Verified against the live API, or taken from Lever's documentation:

- Basic auth: the key is the username and the password is blank.
- Lists return `{data, next, hasNext}`. `offset` is an opaque cursor, not a number.
- Timestamps are epoch milliseconds.
- `/opportunities/:id/resumes` and `/files` reject `limit`/`offset` with HTTP 400 (verified live).
- `/applications/deleted` and `/postings/deleted` require both window bounds, at most 30 days apart.
- `updated_at_*` on `/postings` can only be combined with `confidentiality`.
- Confidential records need a key created with confidential access; otherwise HTTP 403.

## 7. Testing

| Level | What | Command |
|---|---|---|
| Unit | Config parsing; time-zone date handling; field selection and size-bounded output; HTTP client (scripted fetch: retries, deadline, download cap); document extraction (fixtures); summary calculations; audit log; every tool and prompt through an in-memory MCP client, including a client that fills in the identity form | `npm test` |
| Coverage | Thresholds in section 3.3 | `npm run test:coverage` |
| Type-check | Source and tests | `npm run typecheck` |
| Lint | `oxlint` with warnings as errors | `npm run lint` |
| Docs | Committed end-user guide matches a fresh build | `npm run docs:check` |
| Smoke | Spawns the built server over stdio, lists tools, checks error paths | `node scripts/smoke.mjs` |
| Live | Calls every tool against the real account; prints only status, counts and field names | `node scripts/live-test.mjs` |

Test fixtures contain fictional data only. Live tests must never print record values.

## 8. Traceability

| BR | FR / NFR | Tests |
|---|---|---|
| BR-1 | NFR-S1, NFR-S2 | `lever.test.ts` "only ever sends GET", "exposes no method that could write"; `tools.test.ts` annotations and names |
| BR-2 | FR-1, FR-2, FR-4 | `tools.test.ts` opportunities |
| BR-3 | FR-1, FR-22 | `tools.test.ts`, `lever.test.ts` list |
| BR-4 | FR-5, FR-23 | `tools.test.ts` opportunity records |
| BR-5 | FR-6, FR-25 | `tools.test.ts` read_document, `documents.test.ts` |
| BR-6 | FR-8, FR-9 | `tools.test.ts` postings |
| BR-7 | FR-11, FR-12 | `tools.test.ts` requisitions |
| BR-8 | FR-13–15, FR-26 | `tools.test.ts` users, reference data |
| BR-9 | FR-3, FR-7, FR-10, FR-24 | `tools.test.ts` deleted records |
| BR-10 | FR-16 | `tools.test.ts` audit |
| BR-11 | FR-17 | `tools.test.ts` EEO |
| BR-12 | FR-18, NFR-S7 | `config.test.ts`, `tools.test.ts` EEO PII |
| BR-13 | NFR-S4, NFR-S9 | `lever.test.ts` resolveApiKey |
| BR-24 | FR-43, NFR-S15 | `config.test.ts`, `tools.test.ts` setups |
| BR-14 | Key permissions (section 5), FR-42, FR-43 | `scripts/live-test.mjs` (403 on confidential); `tools.test.ts` confidential default |
| BR-15 | FR-27 | `format.test.ts`, `tools.test.ts` result handling |
| BR-16 | FR-28 | `format.test.ts`, `tools.test.ts` truncation |
| BR-17 | End-user guide | `scripts/build-docs.mjs` validation |
| BR-18 | NFR-R1, NFR-R2, NFR-R4 | `lever.test.ts` RateLimiter, retries, deadline |
| BR-19 | FR-30, FR-33 (`mine`), FR-36 | `tools.test.ts` whoami, client-side filters, interviews |
| BR-20 | FR-31, FR-32, FR-33, FR-38 | `insights.test.ts`, `tools.test.ts` summary tools |
| BR-21 | FR-37 | `tools.test.ts` secret notes |
| BR-22 | NFR-S12 | `audit.test.ts`, `tools.test.ts` audit sink |
| BR-23 | FR-40, FR-41, NFR-S14 | `tools.test.ts` lever_whoami (setting, chat, session, form, fallbacks) |
