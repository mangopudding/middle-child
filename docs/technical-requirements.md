# Technical Requirements: Lever Read-Only MCP Server

| | |
|---|---|
| **Document** | Technical Requirements (TRD) |
| **Version** | 0.1 (server 0.1.0) |
| **Related** | [Business Requirements](business-requirements.md) · [Architecture](architecture.md) |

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

## 2. Functional requirements

### 2.1 Tools

The server exposes 17 tools, plus 1 more when the EEO-with-names switch is on. All are read-only.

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

Deprecated Lever endpoints (`/candidates/*`, `/opportunities/:id/applications`) are not used.

### 2.2 Behaviour

| ID | Requirement | Implemented in | Verified by |
|---|---|---|---|
| FR-20 | Date filters accept ISO-8601 or epoch milliseconds and are sent as epoch ms. Unparseable dates return a tool error naming the value. | `format.ts` `toMs` | `format.test.ts`, `tools.test.ts` |
| FR-21 | Multi-value filters accept a string or an array and are sent as repeated query parameters. | `lever.ts` `buildUrl` | `lever.test.ts` |
| FR-22 | List tools accept `limit` (1–100), `offset` (cursor) and `max_pages` (1–50) and return `{data, next, hasNext}`. | `lever.ts` `list` | `lever.test.ts` |
| FR-23 | `resumes` and `files` lists are fetched without paging parameters (Lever returns HTTP 400 if they are sent). | `tools.ts` `UNPAGED_RECORD_KINDS` | `tools.test.ts` |
| FR-24 | Deleted-application and deleted-posting tools require both window bounds. | `tools.ts` | `tools.test.ts` |
| FR-25 | Document extraction returns text for PDF, DOCX, HTML and text files, and a `note` (not an error) for unsupported or image-only files. | `documents.ts` | `documents.test.ts` |
| FR-26 | `lever_get_reference_data` rejects an `id` for kinds without single-item endpoints (`tags`, `sources`, `disposition_stages`). | `tools.ts` | `tools.test.ts` |
| FR-27 | Lever errors become MCP results with `isError: true`, the status, Lever's code and message, the URL path and a remediation hint for 401/403/404. | `format.ts` `errorResult` | `format.test.ts`, `tools.test.ts` |
| FR-28 | Results larger than the configured limit are truncated with a notice. | `format.ts` `okResult` | `format.test.ts`, `tools.test.ts` |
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
| NFR-S8 | The server stores no candidate data at rest and keeps no cache between calls. | Design | Code review |
| NFR-S9 | Secrets are kept out of source control: `.env*` is git-ignored, and the key is checked against tracked files before each commit. | `.gitignore`; release checklist | Manual |

### 3.2 Reliability and performance

| ID | Requirement | Implemented in | Verified by |
|---|---|---|---|
| NFR-R1 | Client-side token bucket: 8 requests/s steady, burst 15 (Lever allows 10/s with bursts to 20). | `lever.ts` `RateLimiter` | `lever.test.ts` |
| NFR-R2 | Retry HTTP 429 and 503, honouring `Retry-After` seconds; otherwise exponential backoff from 500 ms, doubling, capped at 30 s, plus up to 250 ms jitter. At most 5 retries. | `lever.ts` | `lever.test.ts` |
| NFR-R3 | Retry network errors with the same backoff; other 4xx/5xx are not retried. | `lever.ts` | `lever.test.ts` |
| NFR-R4 | Each request times out after 60 s. | `lever.ts` | Code review |
| NFR-R5 | The API key is resolved lazily on the first tool call and cached; a failed lookup is not cached, so fixing the key needs no restart. | `lever.ts` `authHeader` | `lever.test.ts` |
| NFR-R6 | The server starts and lists tools even with no key configured. | `index.ts` | `scripts/smoke.mjs` |

### 3.3 Maintainability and quality

| ID | Requirement |
|---|---|
| NFR-M1 | Every exported function, class and type has TSDoc describing behaviour, parameters and failure modes. |
| NFR-M2 | Modules have one responsibility each (config, HTTP client, formatting, documents, tools, server, entry point). |
| NFR-M3 | All collaborators (fetch, clock, key source) are injectable so units are tested without network or Keychain. |
| NFR-M4 | Coverage thresholds enforced by `npm run test:coverage`: lines ≥ 90%, functions ≥ 90%, branches ≥ 80%, statements ≥ 90%. |
| NFR-M5 | `npm run check` (type-check, tests, build) must pass before every commit. |
| NFR-M6 | Unit tests never call the real Lever API (`LEVER_API_KEY` is blanked in the test environment). |

## 4. Configuration

| Variable | Default | Purpose |
|---|---|---|
| `LEVER_API_KEY` | (unset) | API key. Overrides the Keychain. Avoid on shared machines. |
| `LEVER_KEYCHAIN_SERVICE` | `lever-api-key` | Keychain item holding the key. |
| `LEVER_API_BASE` | `https://api.lever.co/v1` | API root, for example `https://api.eu.lever.co/v1`. |
| `LEVER_MAX_OUTPUT_CHARS` | `100000` | Truncation limit per tool result. Invalid values fall back to the default. |
| `LEVER_ENABLE_EEO_PII` | off | `1`/`true`/`yes` registers `lever_list_eeo_responses_pii`. |

## 5. API key permissions

The key needs **read** permission on the endpoints in section 2.1. Recommended:

- Do **not** grant write permissions; they are never used.
- Grant confidential access only if confidential jobs must be visible (BR-14). It can only be set when the
  key is created.
- Audit events need the Lever audit add-on plus permission on the key.

Live status of the current key (2026-11-30): all standard read endpoints work; `confidentiality=all` and
`/audit_events` return 403.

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
| Unit | Config parsing, formatting, HTTP client (scripted fetch), document extraction (fixtures), every tool through an in-memory MCP client | `npm test` |
| Coverage | Thresholds in section 3.3 | `npm run test:coverage` |
| Type-check | Source and tests | `npm run typecheck` |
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
| BR-14 | Key permissions (section 5) | `scripts/live-test.mjs` (403 on confidential) |
| BR-15 | FR-27 | `format.test.ts`, `tools.test.ts` result handling |
| BR-16 | FR-28 | `format.test.ts`, `tools.test.ts` truncation |
| BR-17 | End-user guide | `scripts/build-docs.mjs` validation |
| BR-18 | NFR-R1, NFR-R2 | `lever.test.ts` RateLimiter, retries |
