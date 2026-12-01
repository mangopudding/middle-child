# Business Requirements: Lever Read-Only Assistant

| | |
|---|---|
| **Document** | Business Requirements (BRD) |
| **Product** | `lever-mcp-server`: a read-only MCP server for the Lever ATS |
| **Version** | 0.5 (matches server version 0.5.0) |
| **Status** | Draft for review |
| **Related** | [Technical Requirements](technical-requirements.md) · [Architecture](architecture.md) · [End-user guide](lever-user-guide.html) |

> **In short.** Recruiters and hiring managers lose time clicking through Lever for simple answers. The Lever
> assistant lets them ask Claude instead, in plain English. It only reads from Lever, never changes it, and keeps
> sensitive data (confidential jobs and EEO answers linked to names) to a small, named group. Everyone gets it as
> a one-click Claude Desktop extension. Section 7 lists what it must do, and section 13 records the decisions
> already made.

## 1. Purpose

Recruiters and hiring managers spend a lot of time clicking through Lever to answer simple questions: who is
at the offer stage, what feedback has a candidate received, which jobs are stalling. This product lets them
ask those questions in plain English through Claude, which reads the answers from Lever.

The assistant is **read-only**. It can find, summarize, compare and draft. It cannot change anything in
Lever. Every hiring action still happens in Lever, by a person.

## 2. Background

- Lever is the system of record for candidates, job postings, interviews, feedback, offers and requisitions.
- The Model Context Protocol (MCP) lets an AI assistant call approved tools. A local MCP server can give
  Claude controlled access to Lever's API without building a separate application.
- Candidate data is personal data, and some of it is sensitive: contact details, resumes, compensation and
  EEO (equal employment opportunity) survey answers. Access has to be deliberate, minimal and auditable.

## 3. Stakeholders

| Stakeholder | Interest |
|---|---|
| Recruiters | Faster answers about pipelines, candidates and jobs; less time on manual reporting |
| Hiring managers | Quick status on their jobs, interview preparation, feedback summaries |
| Recruiting operations / Lever admins | Owning the API key, permissions and rollout; keeping data clean |
| Security, privacy and legal | Read-only guarantee, protection of personal and EEO data, compliance |
| Engineering | Maintainability, testability, low operating cost |

## 4. Personas

**Recruiter.** Manages several jobs and dozens of candidates. Needs pipeline views, candidate lookups,
source and referral reporting, and draft messages. Covers the majority of the 500 documented use cases
(370 recruiter-only, 47 shared).

**Hiring manager.** Owns one or a few jobs. Needs briefings, interview preparation, feedback summaries and
decision support. 130 use cases apply (83 hiring-manager-only, 47 shared).

## 5. Business objectives

| ID | Objective |
|---|---|
| BO-1 | Cut the time to answer routine recruiting questions from minutes of navigation to one question. |
| BO-2 | Give hiring managers self-service status on their jobs without waiting for a recruiter. |
| BO-3 | Improve hiring quality by making feedback, resumes and history easy to compare and summarize. |
| BO-4 | Do all of the above with **zero risk of unintended changes** to Lever data. |
| BO-5 | Protect candidate personal data and keep sensitive categories (EEO, compensation) under control. |

## 6. Scope

### In scope

- Reading Lever data: opportunities (candidates), contacts, interviews, panels, feedback, notes, offers,
  forms, referrals, resumes and files, postings, requisitions, users, account configuration, deleted records,
  audit events and EEO responses.
- Extracting readable text from resumes, attached files and offer letters (PDF, Word, HTML, plain text).
- Exact summaries computed by the server: candidates per stage and job, time in stage, interviews in a date range.
- Knowing who the user is for "my" questions, by asking them once (email and role).
- Ready-made workflows (prompts) such as a Monday briefing and interview preparation.
- An optional local audit log of tool calls without candidate content.
- Running locally on a user's machine, with Claude as the client.
- End-user documentation: 500 example questions grouped by task.

### Out of scope

- Any write to Lever: creating, updating, moving, archiving or deleting records; sending email; scheduling.
- Lever webhooks and real-time notifications.
- A hosted or shared multi-user service.
- Replacing Lever's own reporting for official or published figures.
- OAuth partner-app authorization (an API key is used instead).

## 7. Business requirements

Priorities use MoSCoW: **M**ust, **S**hould, **C**ould.

| ID | Requirement | Priority |
|---|---|---|
| BR-1 | The assistant must never create, change or delete data in Lever, whatever the API key permits. | M |
| BR-2 | Users must be able to find a candidate by email and see their stage, job, owner, source and history. | M |
| BR-3 | Users must be able to see pipelines by job and stage, including stalled and unowned candidates. | M |
| BR-4 | Users must be able to read interviews, panels, feedback, notes, forms and referrals for a candidate. | M |
| BR-5 | Users must be able to read the text of resumes, attachments and offer letters. | M |
| BR-6 | Users must be able to list and read job postings, including descriptions, application questions and access. | M |
| BR-7 | Users must be able to read requisitions and headcount. | S |
| BR-8 | Users must be able to look up Lever users and account configuration (stages, tags, sources, archive reasons, templates) to interpret other data. | M |
| BR-9 | Users should be able to report on deleted records for data-hygiene and privacy work. | S |
| BR-10 | Users could read the audit log where the Lever audit add-on is licensed. | C |
| BR-11 | Users should be able to see **anonymous, aggregate** EEO data for diversity reporting. | S |
| BR-12 | EEO data linked to named candidates must be **off by default** and only enabled by an administrator for an approved purpose. | M |
| BR-13 | The API key must be stored securely (not in files, chat or source control) and must never appear in logs or output. | M |
| BR-14 | Confidential jobs and candidates must stay hidden unless the organization deliberately issues a key with confidential access. | M |
| BR-15 | Errors must tell the user what went wrong and what to do (for example, a rejected key or missing permission). | S |
| BR-16 | Large answers must be bounded so one broad question cannot flood the conversation. | S |
| BR-17 | Recruiters and hiring managers must have plain-language documentation with ready-to-use questions. | M |
| BR-18 | The product must stay within Lever's API rate limits so other integrations sharing the key are not disrupted. | M |
| BR-19 | Users should be able to ask about "my" jobs, candidates and interviews without typing their own email each time. | S |
| BR-20 | Pipeline counts, time-in-stage and cross-candidate interview questions should return exact figures quickly, without the model counting hundreds of records. | S |
| BR-21 | Notes marked secret in Lever must not be shown unless the user specifically asks for them. | M |
| BR-22 | Organizations should be able to keep a local record of which tools were called through the assistant, without storing candidate personal data. | S |
| BR-24 | Confidential records and EEO data linked to names must be available only to named recruiting-ops, HR and compliance users, never to everyone, and this must hold even if a standard installation is misconfigured. | M |
| BR-23 | When the assistant needs to know who the user is, it should ask them once for their Lever email and role (recruiter, hiring manager or HR) instead of requiring an administrator to configure it. | S |

## 8. Success measures

These are proposed targets to agree with stakeholders, not measured results.

| Measure | Proposed target |
|---|---|
| Unintended writes to Lever | 0 (guaranteed by design, see BR-1) |
| Share of documented use cases that work with the current key | ≥ 90% (currently 474 of 500; the rest need confidential access, the audit add-on or the EEO switch) |
| Recruiter time spent on weekly pipeline reporting | Measurable reduction after 4 weeks of use (baseline to be captured) |
| Hiring manager adoption | Majority of active hiring managers ask at least one question per week (to be measured) |
| Rate-limit incidents caused by the assistant | 0 |

## 9. Assumptions

- Users already have access to Claude, and their organization approves its use with candidate data.
- An administrator can create a Lever API key with read permissions for the endpoints listed in
  [Technical Requirements](technical-requirements.md).
- Users run the server on macOS (Keychain storage). Other platforms can supply the key through an
  environment variable.
- Answers are generated from Lever data at the moment of asking; users confirm important details in Lever
  before acting.

## 10. Constraints

- Lever API: about 10 requests/second per key; confidential access can only be granted when a key is created;
  some features (audit events) are paid add-ons.
- The key is shared by everyone using one installation, so every user sees what the key can see. Lever's
  per-user permissions are **not** applied.
- The data reaches the AI model chosen by the MCP client. The organization's AI-use and data-processing
  policies apply.

## 11. Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Accidental change to Lever data | High | GET-only client; no write code paths; tools annotated read-only; tested (BR-1) |
| Over-exposure of personal data | High | Data minimization guidance in server instructions; output limits and `fields`; secret notes hidden by default; confidential data off by key; EEO-with-names off by default |
| Prompt injection through candidate-written text (resumes, form answers) | Medium | No write tools exist to abuse; server instructions mark candidate text as data; users review output before acting |
| Misuse of EEO data in individual decisions | High | Aggregate tool by default; identifiable tool gated by admin switch; user guidance in the playbook |
| API key leakage | High | Keychain storage; never logged or returned; `.env` files git-ignored |
| Wrong answers from model summarization | Medium | Users told to verify in Lever; raw records available on request |
| Shared key sees more than an individual should | Medium | Issue a key with the minimum endpoint permissions; no confidential access unless required; optional local audit log (BR-22) |
| Lever API changes | Low | Live test script exercises every tool; failures surface as clear errors |

## 12. Compliance considerations

- **GDPR / UK GDPR / CCPA.** Supports data subject access requests (BR-2, BR-9) and retention reviews
  without creating new copies of data at rest. The server stores no candidate content (the optional audit log
  holds only tool names and Lever record ids, which are pseudonymous personal data); output exists only in the user's
  conversation.
- **EEO / OFCCP.** EEO data is for aggregate reporting. Identifiable EEO access is off by default (BR-12).
  Disability data rules vary by jurisdiction.
- **Least privilege.** The API key should hold read permissions only for the endpoints in use.

## 13. Decisions and open questions

Decided 2026-11-30 by the product owner:

| # | Question | Decision | Follow-up |
|---|---|---|---|
| 1 | Production or test account? | **Production** key. | The account currently holds test postings ("[TEST] …") and 8 candidates, so live checks so far used test data in production. |
| 2 | Confidential access? | **Enable.** | Lever can only grant it when a key is created: issue a new key with confidential access and replace the current one, then set `LEVER_INCLUDE_CONFIDENTIAL=true` so counts and searches include confidential jobs by default. Who may use a confidential-capable installation is still to be agreed (see 5). |
| 3 | Audit add-on? | **Licensed.** | The current key returns 403 on `/audit_events`; the new key needs the audit events permission. |
| 4 | EEO data linked to names? | **The Lever admin will enable it.** | Turning on `LEVER_ENABLE_EEO_PII` remains a deliberate step after the admin confirms the approved purpose (BR-12). |

| 6 | Rollout? | **Everyone** (recruiters and hiring managers), decided 2026-12-01. | Broad rollout makes question 5 and the EEO setting decisive: every installation sees whatever its key and settings allow. |

Key status (2026-12-01): a replacement key is saved. Confidential access and EEO-with-names endpoints work
(HTTP 200). The audit events permission is still missing (HTTP 403).

| 5 | Who may see confidential records and EEO data linked to names? | **Two setups**, decided 2026-12-01: a **standard** setup for everyone (key without confidential access; neither feature available, enforced in code) and a **restricted** setup for named recruiting-ops, HR and compliance users (confidential-access key; both features available). | The Lever admin issues a second, standard key without confidential access. The list of restricted users is to be maintained by recruiting operations. |

No open questions remain from this section.
