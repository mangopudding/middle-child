# lever-mcp-server

Local, **read-only** MCP server for the [Lever ATS API](https://hire.lever.co/developer/documentation), over stdio.

## Documentation

| Document | For |
|---|---|
| [End-user guide](docs/lever-user-guide.html) | Recruiters and hiring managers: 500 ready-to-use questions |
| [Business requirements](docs/business-requirements.md) | Purpose, scope, personas, requirements (BR-n), risks, compliance |
| [Technical requirements](docs/technical-requirements.md) | Functional and non-functional requirements (FR-n, NFR-n), config, traceability to tests |
| [Architecture](docs/architecture.md) | Components, request flow, design decisions (ADRs), data handling, how to add a tool |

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

## Build & run

```bash
npm install
npm run build
node scripts/smoke.mjs     # spawns the server, lists tools, makes a few calls
```

## Development

```bash
npm run check              # type-check, unit tests, build — run before every commit
npm test                   # unit tests (vitest), no network or Keychain access
npm run test:coverage      # with coverage; thresholds: lines/functions/statements 90%, branches 80%
npm run test:watch         # re-run on change
node scripts/live-test.mjs # every tool against the real Lever account; prints structure only, never values
```

| Path | Contents |
|---|---|
| `src/index.ts` | Entry point: config → client → server → stdio |
| `src/config.ts` | Environment variables → typed config |
| `src/server.ts` | MCP server identity, model instructions, tool registration |
| `src/tools.ts` | All tool definitions (schemas, descriptions, request mapping) |
| `src/lever.ts` | GET-only Lever client: auth, rate limit, retries, pagination, downloads |
| `src/format.ts` | Date conversion, result and error formatting |
| `src/documents.ts` | PDF/DOCX/HTML/text extraction |
| `test/` | Unit tests and fictional fixtures |
| `scripts/` | `save-key.sh`, smoke and live tests, docs build |

`.mcp.json` registers it for Claude Code when opened in this folder. For Claude Desktop or other
clients, point them at `node /Users/simon/Documents/project-mcp-server-for-lever/dist/index.js`.

## Configuration

| Env var | Default | Purpose |
|---|---|---|
| `LEVER_API_BASE` | `https://api.lever.co/v1` | API root |
| `LEVER_ENABLE_EEO_PII` | off | Registers `lever_list_eeo_responses_pii` (identifiable EEO data) |
| `LEVER_MAX_OUTPUT_CHARS` | `100000` | Truncates large tool results |
| `LEVER_KEYCHAIN_SERVICE` | `lever-api-key` | Keychain item name |

Rate limiting: a client-side token bucket of 8 req/s with bursts of 15 (Lever allows 10/s, bursts of 20).
429 and 503 responses are retried with exponential backoff, honouring `Retry-After`.

## Tools

| Tool | Endpoint(s) |
|---|---|
| `lever_list_opportunities` | `GET /opportunities` (all documented filters; dates accept ISO or epoch ms) |
| `lever_get_opportunity` | `GET /opportunities/:id` |
| `lever_list_deleted_opportunities` | `GET /opportunities/deleted` |
| `lever_get_contact` | `GET /contacts/:id` |
| `lever_get_opportunity_records` | `GET /opportunities/:id/{interviews,panels,feedback,notes,offers,forms,referrals,resumes,files,file_actions}[/:rid]` |
| `lever_read_document` | `GET /opportunities/:id/{resumes,files,offers}/:did/download` → text (PDF/DOCX/HTML/text) |
| `lever_list_deleted_applications` | `GET /applications/deleted` |
| `lever_list_postings` / `lever_get_posting` | `GET /postings`, `/postings/:id` (+ `/apply`, `/users`) |
| `lever_list_deleted_postings` | `GET /postings/deleted` |
| `lever_list_requisitions` / `lever_get_requisition` | `GET /requisitions[/:id]` |
| `lever_list_users` / `lever_get_user` | `GET /users[/:id]` |
| `lever_get_reference_data` | `GET /stages, /tags, /sources, /archive_reasons, /disposition_stages, /requisition_fields, /feedback_templates, /form_templates` |
| `lever_list_audit_events` | `GET /audit_events` (paid add-on) |
| `lever_list_eeo_responses` | `GET /eeo/responses` (anonymous) |
| `lever_list_eeo_responses_pii` | `GET /eeo/responses/pii`, **only when `LEVER_ENABLE_EEO_PII=true`** |

Deprecated `/candidates/*` and per-application endpoints are deliberately not used.

## Data sensitivity

The key has no confidential-data access (verified 2026-11-30: `confidentiality=all` → 403), and no audit-events access. Tool output includes candidate PII, compensation (offers),
and EEO demographics. Everything stays local except the calls to `api.lever.co`, and whatever the
connected MCP client sends on to its model.

## End-user guide

`docs/lever-user-guide.html` is a self-contained HTML5 guide for recruiters and hiring managers: 500 searchable
example questions in 25 topics, setup steps, a tool reference, and limits/privacy guidance. Open it in any browser.

Edit questions in `docs/use-cases.src.mjs` (and page layout in `docs/guide.template.html`), then rebuild:

```bash
npm run build:docs   # regenerates docs/lever-user-guide.html and docs/site/{index.html,use-cases.json}
```
