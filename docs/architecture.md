# Technical Design and Architecture: Lever Read-Only MCP Server

| | |
|---|---|
| **Document** | Technical design / architecture |
| **Version** | 0.6 (server 0.6.0) |
| **Related** | [Business Requirements](business-requirements.md) · [Technical Requirements](technical-requirements.md) |

> **In short.** The assistant is a small program that runs on each user's computer. Claude starts it and asks it
> questions; it asks Lever, using read-only requests only, and hands the answers back. It stores nothing, keeps
> the API key in secure storage, and limits sensitive data to the restricted version. Section 5 explains the
> main design decisions in plain terms, and section 10 shows how to add a new tool.

## 1. Overview

`lever-mcp-server` is a small Node.js process that an MCP client (Claude Desktop, Claude Code) starts
locally and talks to over stdin/stdout. It translates tool calls into **GET** requests against the Lever v1
API and returns JSON or extracted document text.

Design goals, in priority order:

1. **Cannot write to Lever.** The guarantee lives in code structure, not in key permissions or prompts.
2. **Minimal data exposure.** No candidate content is stored (the optional audit log keeps only tool names and
   Lever ids); sensitive tools are opt-in; outputs are bounded.
3. **Simple to run.** One process, no database, no network listener, no native dependencies.
4. **Testable.** Every external dependency can be injected and replaced.

## 2. System context

```mermaid
flowchart LR
  U[Recruiter or<br/>hiring manager] -->|asks in plain English| C[MCP client<br/>Claude Desktop / Claude Code]
  C <-->|"MCP over stdio<br/>(JSON-RPC)"| S[lever-mcp-server<br/>local Node.js process]
  S -->|"HTTPS GET only<br/>Basic auth"| L[(Lever API<br/>api.lever.co/v1)]
  S -->|"security find-generic-password"| K[(macOS Keychain<br/>item: lever-api-key)]
  C <-->|prompts and tool results| M[Claude model]
```

**Trust boundaries**

| Boundary | What crosses it | Controls |
|---|---|---|
| Client ↔ server (stdio) | Tool names and arguments in; JSON results out; an identity form out and the user's email and role back | zod validation; id pattern; output truncation; form answers validated by the SDK and checked against Lever's users |
| Server ↔ Lever (HTTPS) | GET requests with Basic auth; JSON and file bytes back | GET-only client; rate limit; timeouts; retries |
| Server ↔ Keychain | Key read once, held in memory | Never logged or returned |
| Client ↔ model | Tool results containing personal data | Server instructions on data minimization; organizational AI policy |

## 3. Components

```mermaid
flowchart TB
  subgraph src
    index["index.ts<br/>entry point"]
    config["config.ts<br/>env → ServerConfig"]
    server["server.ts<br/>createServer()"]
    tools["tools.ts<br/>registerTools()"]
    prompts["prompts.ts<br/>registerPrompts()"]
    insights["insights.ts<br/>pipeline · stage durations · interviews"]
    dates["dates.ts<br/>toMs (time-zone aware)"]
    format["format.ts<br/>fields · okResult · errorResult"]
    audit["audit.ts<br/>audit entries · file sink"]
    documents["documents.ts<br/>extractDocumentText()"]
    lever["lever.ts<br/>LeverClient · RateLimiter · resolveApiKey"]
  end
  index --> config
  index --> lever
  index --> server
  index --> audit
  server --> tools
  server --> prompts
  tools --> format
  tools --> dates
  tools --> insights
  tools --> audit
  tools --> documents
  tools -. depends on interface .-> reader[[LeverReader]]
  lever -- implements --> reader
  format --> lever
```

| Module | Responsibility | Key exports |
|---|---|---|
| `index.ts` | Wire configuration, client and server; connect stdio. The only module with side effects at import. | (none) |
| `config.ts` | Read environment variables once into a typed `ServerConfig` with safe defaults. | `loadConfig`, defaults |
| `server.ts` | Create the `McpServer` with name, version (from package.json) and model instructions; register tools and prompts. | `createServer`, `SERVER_INSTRUCTIONS` |
| `tools.ts` | Define all tools: schemas, descriptions, annotations, argument → request mapping, client-side filters, audit hook. | `registerTools`, `ID_PATTERN`, kind tables |
| `prompts.ts` | Workflow prompts shown in the client's prompt menu. | `registerPrompts`, `PROMPTS` |
| `insights.ts` | Pure functions that summarize many records: counts by stage/posting, stage durations, interview filtering. | `summarizePipeline`, `summarizeStageDurations`, `filterInterviews` |
| `dates.ts` | Turn user dates into epoch ms in the configured time zone, with whole-day bounds. | `toMs`, `zonedTimeToEpochMs` |
| `format.ts` | Field selection; size-bounded, always-valid JSON results; error results with hints. | `projectFields`, `okResult`, `errorResult` |
| `audit.ts` | Optional JSON-lines record of tool calls (ids only). | `auditEntry`, `fileAuditSink` |
| `documents.ts` | Detect file type from bytes and headers; extract text from PDF, DOCX, HTML and text. | `extractDocumentText`, `detectKind` |
| `lever.ts` | GET-only HTTP client with auth, rate limiting, deadline-bounded retries, pagination and size-capped downloads. | `LeverClient`, `LeverReader`, `LeverApiError`, `DownloadTooLargeError` |

**Dependency rule.** `tools.ts` depends on the `LeverReader` *interface*, not the `LeverClient` class. That
is what lets the whole tool layer run in tests against a recording stub, and it keeps the read-only surface
explicit: the interface has `get`, `list` and `download`, and nothing else.

## 4. Request flow

```mermaid
sequenceDiagram
  autonumber
  participant C as MCP client
  participant T as tools.ts
  participant F as format.ts
  participant L as LeverClient
  participant RL as RateLimiter
  participant API as Lever API

  C->>T: tools/call lever_list_opportunities {email, created_at_start: "2026-01-01"}
  T->>T: zod validates arguments (SDK)
  T->>T: toMs("2026-01-01", "start", tz) → start of that day in LEVER_TIMEZONE
  T->>L: list("/opportunities", query, maxPages)
  L->>L: resolve API key (first call only, cached)
  loop each page (≤ max_pages)
    L->>RL: take()
    L->>API: GET /v1/opportunities?email=…&offset=…
    alt 429 / 503 / network error
      API-->>L: retryable failure
      L->>L: sleep(Retry-After or backoff), retry ≤ 5× within the 90 s budget
    else non-2xx
      API-->>L: {code, message}
      L-->>T: throw LeverApiError(status, code, message, path)
    else 200
      API-->>L: {data, next, hasNext}
    end
  end
  L-->>T: {data: [...], next, hasNext}
  T->>F: projectFields(value, fields) → okResult(value, maxChars) or errorResult(err)
  T->>T: audit entry (tool, outcome, ids) if LEVER_AUDIT_LOG is set
  F-->>C: CallToolResult (valid JSON text, isError on failure)
```

`lever_read_document` follows the same path through `LeverClient.download` (refusing files over
`LEVER_MAX_DOWNLOAD_MB`), then passes the bytes to `extractDocumentText` and returns
`{contentType, filename, sizeBytes, text | note, truncated}`.

Summary tools (`lever_pipeline_summary`, `lever_stage_durations`, `lever_list_interviews`) fetch up to
`max_opportunities` records with the same client, then hand them to the pure functions in `insights.ts`.
Only the small summary goes back to the model.

## 5. Key design decisions

### ADR-1: Read-only enforced by code structure

**Decision.** `LeverClient` has a single private network method, `rawGet`, with `method: "GET"` hard-coded.
There is no general `request(method, …)` helper. Tools receive a `LeverReader` interface with only `get`,
`list` and `download`.

**Why.** Key permissions can be changed by someone else, and prompt instructions can be ignored. A missing
code path cannot be misused. Tests assert both the HTTP method and the class's method list, so adding a
write method fails the test suite.

### ADR-2: Few, grouped tools instead of one tool per endpoint

**Decision.** Related endpoints share a tool with a `kind` parameter: `lever_get_opportunity_records` covers 10
record types, `lever_get_reference_data` covers 8 configuration lists, and `lever_read_document` covers
resumes, files and offers.

**Why.** Models choose tools more reliably from a short list. 21 tools cover about 50 endpoint variants.

### ADR-3: Return extracted text, not file bytes

**Decision.** Documents are downloaded and converted to text in-process (`unpdf`, `mammoth`), with a
character cap. Unsupported types return a `note`.

**Why.** Models read text, not base64. The server stays dependency-light (no native tools), and
never writes files to disk.

### ADR-4: API key from the Keychain, resolved lazily

**Decision.** The key comes from `LEVER_API_KEY` or the macOS Keychain on the first tool call, and is cached
in memory. A failed lookup is not cached.

**Why.** Keeps the key out of config files and process listings, lets the server start without a key, and
lets a user fix a bad key without restarting the client. `npm run save-key` stores the key through a native
hidden-input dialog, because the `security … -w` terminal prompt silently truncates input at 128 characters.

### ADR-5: Sensitive capabilities are opt-in, not just documented

**Decision.** The EEO-with-names tool is not registered unless `LEVER_ENABLE_EEO_PII` is set. Confidential
records depend on the key's own confidential-access flag.

**Why.** A tool that isn't registered cannot be called by mistake or by a prompt-injection attempt hidden in
candidate-supplied text, such as a resume.

Confidential records follow the same pattern twice over: the key must be created with confidential access,
and `LEVER_INCLUDE_CONFIDENTIAL` must be on for tools to ask for them by default. The default matters for the
summary tools in particular: without it, pipeline counts would silently leave out confidential jobs.

### ADR-6: Errors are results, not exceptions

**Decision.** Every tool handler catches errors and returns `isError: true` with a remediation hint.

**Why.** The model can read the error, explain it and try a narrower query. Stack traces and query strings
are excluded, so filter values such as emails don't leak into messages.

### ADR-7: Client-side rate limiting below Lever's limit

**Decision.** A token bucket at 8 requests/second with a burst of 15, plus retries honouring `Retry-After`.

**Why.** Multi-page and multi-record questions can fan out into dozens of calls. Staying under 10/s
protects other integrations that share the key.

### ADR-8: Count on the server, not in the model

**Decision.** Pipeline counts, stage durations and cross-candidate interview lists are computed in
`insights.ts` from records fetched server-side, and only the summary is returned. Each scan is capped
(`max_opportunities`) and reports `scanned` and `capped`.

**Why.** Returning hundreds of opportunities for the model to count is slow, burns context and gives
approximate answers. A pure function over the records is exact and unit-testable. Lever has no
account-wide interview endpoint, so `lever_list_interviews` must read each candidate's interviews; the
cap keeps that bounded and honest.

### ADR-9: A bare date means a whole local day

**Decision.** `YYYY-MM-DD` expands to 00:00:00.000 (start bounds) or 23:59:59.999 (end bounds) in
`LEVER_TIMEZONE`, defaulting to the machine's zone, using `Intl` offsets (DST-correct, no library).

**Why.** `Date.parse("2026-03-31")` is UTC midnight, which is the previous evening in the Americas, so
"until 31 March" used to drop all of 31 March. People mean their own calendar day.

### ADR-10: Shortened output stays valid JSON

**Decision.** Oversized list results keep whole records and add a `truncated` object; anything else
becomes `{truncated, note, preview}`. Tools also accept `fields`, and postings omit descriptions unless asked.

**Why.** Cutting JSON mid-record left the model to guess at broken data. Valid, smaller output plus
clear guidance (smaller `limit`, `fields`) leads to a correct follow-up call.

### ADR-11: Local audit log records ids, never content

**Decision.** With `LEVER_AUDIT_LOG` set, each call appends `{ts, tool, ok, ms, args, ids}` where `args` is
argument names and `ids` only id-shaped values of `*_id` arguments.

**Why.** One shared key means Lever's audit log cannot attribute assistant use. A log that stored
emails or search text would itself become a store of candidate personal data to protect.

### ADR-12: Ask the user who they are, once, with an MCP form

**Decision.** `lever_whoami` identifies the user from `LEVER_USER_EMAIL`, an email given in chat, the
session, or an MCP elicitation form (email + role). The answer is verified against `GET /users?email=` and
held in memory for the process lifetime. Clients without form support fall back to Claude asking in chat.

**Why.** Lever API keys are account-level and Lever has no "current user" endpoint (verified: `/v1/me`,
`/v1/users/me` and similar return 404), so identity must come from the person. Asking at the moment it's
needed avoids per-user configuration and keeps the email out of the repository. The role sets defaults
("my jobs" = hiring manager vs owner). Identity is deliberately not treated as authentication: anyone
could type any email, and the shared key's access is unchanged.

### ADR-13: Two setups, with the standard limits enforced in code

**Decision.** `LEVER_PROFILE` is `standard` (default) or `restricted`. The standard setup ignores the
EEO-with-names and confidential switches, never registers the EEO-with-names tool, rejects any
`confidentiality` other than `non-confidential` at schema validation, and sends nothing else to Lever.
Each setup reads its key from its own Keychain item.

**Why.** Rollout to everyone means many machines and many people. Hiring managers must not see individual
EEO answers or confidential searches. A shared key with confidential access ignores Lever's per-person
confidentiality, so the protection cannot rely on the key alone. Enforcing the limit in the server keeps a
standard installation safe even if someone loads the restricted key or flips a setting, and the safe setup is
what you get by default.

### ADR-14: Ship as Claude Desktop extensions, one per setup

**Decision.** Package the server as two MCPB extensions. Each contains the compiled server and its
production dependencies, fixes `LEVER_PROFILE`, and asks for the API key as a sensitive setting that Claude
Desktop stores and passes as `LEVER_API_KEY`. The manual install stays for Claude Code users.

**Why.** Recruiters and hiring managers can't install Node.js packages or use a terminal. Claude Desktop runs
Node extensions with its own Node.js, so a double-click is enough. Fixing the setup inside each file keeps
"restricted" out of reach of anyone who only has the standard file, and the code-level limits still apply if
the wrong key is entered.

## 6. Data handling

- **At rest.** None by default. No cache, no temporary files, no logs of request or response bodies. The
  optional audit log holds tool names and Lever ids only.
- **In memory.** The API key and, once given, the user's email and role, for the process lifetime.
  Response bodies only for one tool call.
- **In transit.** HTTPS to Lever. Results go to the MCP client and from there to the model.
- **Logging.** One startup line to stderr. stdout is reserved for MCP traffic.
- **Untrusted input.** Candidate-supplied text (resumes, form answers) can contain instructions aimed at
  the model. The server returns such text as data and cannot act on it, because it has no write tools.

## 7. Error handling

| Situation | Behaviour |
|---|---|
| Invalid arguments (schema, id pattern, range) | Rejected by the SDK before any request; `isError` result |
| Unparseable date | `toMs` throws; `isError` result naming the value |
| 401 | `LeverApiError` + hint to re-save the key |
| 403 | `LeverApiError` + hint about key permissions or confidential access |
| 404 | `LeverApiError` + hint to check the id |
| 429 / 503 | Retried up to 5 times with backoff; then `LeverApiError` |
| Network failure or timeout | Retried up to 5 times within the 90 s budget; then the error message |
| Download over the size limit | `DownloadTooLargeError` result naming the size and limit |
| Unsupported or unreadable document | Successful result with a `note` |
| User identity unknown (no setting, form declined or unsupported) | `lever_whoami` returns `identified: false` and tells Claude to ask in chat |
| `mine=true` before the user is known | Error result telling Claude to call `lever_whoami` first |
| Oversized result | Truncated with a notice |

## 8. Deployment

```text
Claude Desktop / Claude Code
  └─ spawns: node /path/to/dist/index.js        (configured in .mcp.json or the client's MCP settings)
       env: LEVER_ENABLE_EEO_PII=false, optional overrides
       reads key: macOS Keychain item "lever-api-key"
```

Build with `npm run build`. The project's `.mcp.json` registers the server for Claude Code in this folder.
The process lives as long as the client session. There is no port, service or daemon.

## 9. Testing strategy

| Layer | Approach |
|---|---|
| `config.ts`, `format.ts` | Pure functions; table-driven tests |
| `lever.ts` | Scripted fake `fetch` records each request and replays statuses, headers and bodies. Injected sleep and clock make retries and rate limiting deterministic. Injected `execFile` tests Keychain lookup. |
| `documents.ts` | Real extraction against small fixture files (fictional PDF and DOCX) |
| `dates.ts`, `insights.ts`, `audit.ts` | Pure functions; fixed time zones and clocks; temp files for the audit sink |
| `tools.ts`, `server.ts`, `prompts.ts` | Real MCP client and server connected by `InMemoryTransport`, with a recording `LeverReader` stub. This exercises SDK schema validation, argument mapping, annotations and result formatting end to end. |
| Process | `scripts/smoke.mjs` spawns the built server over stdio |
| Live | `scripts/live-test.mjs` exercises every tool against the real account and prints structure only |

## 10. Extending the server

To add a read-only tool:

1. Check the endpoint is a GET in Lever's documentation.
2. Add a `tool(...)` call in `src/tools.ts`: a `lever_get_`/`lever_list_`/`lever_read_` name, a description
   written for the model, a zod schema using `id()`, `when()`, `multi()` and `paging`, and a handler that only
   calls `lever.get`, `lever.list` or `lever.download`.
3. Add a test in `test/tools.test.ts` asserting the path, method and query mapping, and update the tool
   count assertions. Put any aggregation logic in `insights.ts` as a pure function with its own tests.
4. Add it to the tool tables in [Technical Requirements](technical-requirements.md) and the README.
5. Run `npm run check`, then `node scripts/live-test.mjs` against a real key.

Never add a write method to `LeverClient` or `LeverReader`. A write capability belongs in a separate server
with its own review.

## 11. Known limitations

- One key per installation: everyone using it sees what the key sees. Lever's per-user permissions are not
  applied.
- The current key has no confidential access and no audit-log access.
- Image-only PDFs have no extractable text (no OCR).
- Client-side filters (`text`, `name`, `owner_id`, `hiring_manager_id`) apply to the pages fetched, not the
  whole account; raise `max_pages` for large accounts.
- `lever_list_interviews` reads each candidate's interviews (Lever has no account-wide list), so it is
  capped at 150 candidates by default and can take tens of seconds.
- Summary tools are exact for the records scanned, but some metrics (conversion, time to hire) are still
  derived by the model. Use Lever's reports for official figures.
- The rate limit is per server process; several Claude sessions sharing one key each have their own budget.
- Recruiters need Node.js and a terminal to install this; packaging as a Claude Desktop extension would remove that.
