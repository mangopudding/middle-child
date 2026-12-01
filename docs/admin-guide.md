# Lever Assistant Administrator Guide

For IT and Security teams who set up and look after the Lever assistant for recruiters, hiring managers and HR.
Covers version **0.6.0**.

Related: [End-user guide](lever-user-guide.html) · [Business requirements](business-requirements.md) ·
[Technical requirements](technical-requirements.md) · [Architecture](architecture.md)

## Quick start

Most teams only need these six steps. The numbered sections below explain each one in detail.

1. **Agree who gets the restricted version** with Recruiting Operations and HR. Everyone else gets the
   standard version. ([Section 4](#4-decide-who-gets-which-setup))
2. **Ask a Lever Super Admin for two read-only API keys**: a standard key, and a restricted key with
   confidential access and the audit permission. ([Section 5](#5-create-the-lever-api-keys))
3. **Build the two installer files** on a Mac with this repository: `npm ci`, then `npm run build:extension`.
   ([Section 6](#6-install-on-a-mac))
4. **Install for each person.** Send them the right file. They double-click it and click **Install**, and you
   enter the key with them.
5. **Check it works.** Ask Claude *"Which Lever setup am I using?"* ([Section 9](#9-verify-each-user))
6. **Look after it.** Rotate keys on a schedule, and uninstall the extension when someone leaves.
   ([Section 13](#13-operations))

Using Claude Code instead of Claude Desktop? Use the manual install in section 6, then sections 7 and 8.

## 1. At a glance

The Lever assistant lets recruiters and hiring managers ask Claude questions about Lever in plain English.
It is a small program (an MCP server) that runs **on each user's Mac**, started by the Claude app. It reads
from the Lever API and never writes to it.

```mermaid
flowchart LR
  U[Recruiter or hiring manager] --> C[Claude Desktop or Claude Code]
  C <-->|stdio, same Mac| S[Lever assistant<br/>node dist/index.js]
  S -->|HTTPS GET only| L[(Lever API)]
  S -->|reads key once| K[(macOS Keychain)]
  C <-->|questions and answers| M[Claude model]
```

| It does | It does not |
|---|---|
| Read candidates, jobs, interviews, feedback, offers, requisitions, users and account settings | Create, change, move, archive or delete anything in Lever |
| Read the text of resumes, attachments and offer letters | Send email, schedule interviews or make offers |
| Calculate pipeline counts, time in stage and interview lists | Store candidate data on disk |
| Ask users who they are, for "my jobs" questions | Authenticate users or apply Lever's per-person permissions |

**What leaves the Mac:** HTTPS requests to `api.lever.co`, and the answers Claude shows the user, which travel
to the Claude model like any other conversation. Your organization's AI-use and data-processing policies
apply to that second flow.

## 2. Roles and responsibilities

| Role | Responsible for |
|---|---|
| **IT** | Installing and updating the assistant on Macs, saving keys, connecting the Claude app, offboarding |
| **Security** | Approving key permissions, reviewing the security model (section 11), audit log retention, incident response |
| **Lever Super Admin** | Creating, rotating and revoking the two API keys |
| **Recruiting Operations** | Maintaining the list of restricted-setup users; first-line user support |
| **HR / Compliance** | Approving the purpose for EEO data linked to names; reviewing who has the restricted setup |

## 3. Before you start

- [ ] macOS (the key is stored in the macOS Keychain)
- [ ] Claude Desktop (or Claude Code) installed and signed in for each user
- [ ] Node.js 20 or later, but only on the Mac where you build the installer files, and on Macs that use the
  manual install. Users of the extension don't need it.
- [ ] Access to the private repository `mangopudding/middle-child` on GitHub (or a release copy of it)
- [ ] A Lever Super Admin available to create the API keys (section 5)
- [ ] The approved list of restricted-setup users from Recruiting Operations

## 4. Decide who gets which setup

Everyone gets the assistant. Each person gets **one** of two setups.

| | Standard | Restricted |
|---|---|---|
| Who | All recruiters and hiring managers | Named recruiting-ops, HR and compliance users only |
| `LEVER_PROFILE` | `standard` (also the default) | `restricted` |
| API key | Standard key | Restricted key |
| Keychain item | `lever-api-key` | `lever-api-key-restricted` |
| Confidential jobs and candidates | Never | Yes, with `LEVER_INCLUDE_CONFIDENTIAL=true` |
| EEO answers linked to names | Never | Yes, with `LEVER_ENABLE_EEO_PII=true`, for the approved purpose |
| Lever audit log | No | Yes, once the key has the audit events permission |

Hiring managers must never get the restricted setup: individual EEO answers must stay away from people who make
hiring decisions.

## 5. Create the Lever API keys

A Lever Super Admin creates both keys in **Lever → Settings → Integrations and API → API Credentials**.

### Permissions

Grant **read** access only. Never grant write access; the assistant never uses it, and a leaked key with write
access could change hiring data.

| Lever endpoint group | Standard key | Restricted key |
|---|---|---|
| Opportunities, contacts, applications | Read | Read |
| Interviews, panels, feedback, notes, offers, forms, referrals | Read | Read |
| Resumes and files | Read | Read |
| Postings, requisitions, requisition fields | Read | Read |
| Users, stages, tags, sources, archive reasons, feedback and form templates | Read | Read |
| EEO responses (anonymous) | Read | Read |
| EEO responses with PII | **No** | Read |
| Audit events | **No** | Read |
| **Confidential access** (set only at creation) | **Off** | **On** |
| Any write permission | **No** | **No** |

Confidential access can only be chosen when a key is created. To change it, create a new key.

### Handling the keys

- Name them so their purpose is clear, for example `Lever assistant – standard` and `Lever assistant – restricted`.
- Keys are about 645 characters long. Copy them straight from Lever into the save step in section 7.
- Never send a key by email, chat or ticket. If you must move one between people, use your password manager's
  secure sharing.
- Record who created each key and when, for rotation (section 13).

## 6. Install on a Mac

There are two ways to install. Use the **Claude Desktop extension** for recruiters, hiring managers and HR.
Use the **manual install** for Claude Code users, or if you can't use extensions.

### Recommended: the Claude Desktop extension

The extension is a single file that installs with a double-click. It includes everything the assistant needs,
including Node.js support from Claude Desktop itself, so nothing else has to be installed on the Mac. Claude
Desktop asks for the API key during installation and stores it securely, so sections 7 and 8 don't apply.

**Build the two files** (once per release, on an administrator's machine with this repository):

```bash
npm ci
npm run build:extension
```

This creates two files in `build/extensions/`:

| File | Give it to | Setup |
|---|---|---|
| `lever-assistant-<version>.mcpb` | Everyone | Standard, fixed in the file |
| `lever-assistant-restricted-<version>.mcpb` | Named restricted users only | Restricted, fixed in the file |

The setup is fixed inside each file, so a person can't switch themselves to restricted from the settings
screen. Keep the restricted file, like the restricted key, to the approved list.

**Install for each user:**

1. Send the user the right `.mcpb` file through your normal software distribution, not by email to a group.
2. The user double-clicks it (or drags it onto Claude Desktop) and clicks **Install**.
3. Claude Desktop asks for the settings below. IT enters the key during installation on the user's Mac, so the
   key is never sent to the user.

| Setting | Both extensions | Notes |
|---|---|---|
| Lever API key | Required | The standard or restricted key. Stored securely by Claude Desktop; never shown again |
| Your Lever email | Optional | Skips the "who are you?" question |
| Time zone | Optional | For example `America/New_York`; blank uses the Mac's zone |
| Include confidential records | Restricted only | On by default |
| EEO answers linked to names | Restricted only | Off by default; turn on only after HR / Compliance approval |

4. Verify as in section 9.

**Update:** build the new version and install the new file over the old one. **Change the key:** open
Claude Desktop **Settings → Extensions**, choose the Lever extension and update the key. **Remove:** uninstall
the extension from the same screen.

The files are not code-signed yet, so Claude Desktop warns that the extension is unsigned. To remove the
warning, sign them with your organization's code-signing certificate using `npx mcpb sign`.

### Manual install (Claude Code, or without the extension)

Install to a location users cannot edit, so the standard setup's protections in the code stay intact.

```bash
sudo mkdir -p "/Library/Application Support/LeverAssistant"
sudo git clone https://github.com/mangopudding/middle-child.git "/Library/Application Support/LeverAssistant/server"
cd "/Library/Application Support/LeverAssistant/server"
sudo npm ci
sudo npm run build
```

Optionally confirm the build before locking the folder (the tests write a cache, so run them now):

```bash
sudo npm run check
sudo node scripts/smoke.mjs
```

`smoke.mjs` starts the server and lists its tools. The first line names the setup and time zone.

Then make the folder read-only for users:

```bash
sudo chown -R root:wheel "/Library/Application Support/LeverAssistant"
sudo chmod -R go-w "/Library/Application Support/LeverAssistant"
```

## 7. Save the key on each Mac (manual install)

Skip this section if you used the extension: Claude Desktop stores the key itself.

The key goes into the **user's** login Keychain, so run this in the user's own session (screen-share, or
during setup at their desk). It opens a macOS dialog with a hidden field; paste the key and click **Save**.

```bash
cd "/Library/Application Support/LeverAssistant/server"
npm run save-key              # standard users
npm run save-key:restricted   # restricted users
```

Expected output:

```text
Saved to Keychain item 'lever-api-key' (645 chars).
Lever check: 200 OK, key works.
```

The script never shows the key and never puts it on a command line. It refuses input that looks like a
command or contains spaces, and it checks the full length was stored.

Do **not** use `security add-generic-password … -w` on its own: its prompt silently cuts input at 128
characters and the key then fails with `401 Invalid API key`.

## 8. Connect the Claude app (manual install)

Skip this section if you used the extension.

Use the **absolute** path to `node` (from `which node`). Claude Desktop does not use the shell's `PATH`.

### Claude Desktop

Edit `~/Library/Application Support/Claude/claude_desktop_config.json` for the user and add an entry under
`mcpServers`. Keep any entries already there.

Standard:

```json
{
  "mcpServers": {
    "lever-readonly": {
      "command": "/usr/local/bin/node",
      "args": ["/Library/Application Support/LeverAssistant/server/dist/index.js"],
      "env": {
        "LEVER_PROFILE": "standard",
        "LEVER_USER_EMAIL": "first.last@example.com"
      }
    }
  }
}
```

Restricted:

```json
{
  "mcpServers": {
    "lever-readonly": {
      "command": "/usr/local/bin/node",
      "args": ["/Library/Application Support/LeverAssistant/server/dist/index.js"],
      "env": {
        "LEVER_PROFILE": "restricted",
        "LEVER_INCLUDE_CONFIDENTIAL": "true",
        "LEVER_ENABLE_EEO_PII": "true",
        "LEVER_USER_EMAIL": "first.last@example.com",
        "LEVER_AUDIT_LOG": "/Users/<user>/Library/Logs/LeverAssistant/audit.jsonl"
      }
    }
  }
}
```

`LEVER_USER_EMAIL` is optional. Setting it to the user's Lever email skips the "who are you?" question.
Set `LEVER_ENABLE_EEO_PII` only after HR / Compliance has approved the purpose.

Quit and reopen Claude Desktop after editing.

### Claude Code

Register the server once per user, at user scope:

```bash
claude mcp add lever-readonly --scope user \
  -e LEVER_PROFILE=standard \
  -- /usr/local/bin/node "/Library/Application Support/LeverAssistant/server/dist/index.js"
```

For restricted users, use `-e LEVER_PROFILE=restricted` and add the other variables from the restricted
example above with more `-e NAME=value` flags. Restart Claude Code afterwards.

The repository's own `.mcp.json` is for developers working in the repository. It uses the standard setup and a
developer's local path; do not deploy it to users.

## 9. Verify each user

1. Open the Claude app and ask: **"Which Lever setup am I using, and who am I in Lever?"**
   Claude calls `lever_whoami`, which always reports the setup (`standard` or `restricted`) and, once the user
   is identified, their Lever name and role.
2. Ask: **"Which job postings are currently published?"** A list means the key works.
3. Standard users only: ask **"Show confidential candidates."** Claude should say confidential records aren't
   available in this setup.
4. Restricted users only: ask **"How many confidential postings are there?"** It should answer without an error.

## 10. Configuration reference

All settings are environment variables in the Claude app's server entry (section 8).

| Variable | Default | Purpose |
|---|---|---|
| `LEVER_PROFILE` | `standard` | `standard` or `restricted`. Anything else, or unset, is `standard`. |
| `LEVER_KEYCHAIN_SERVICE` | `lever-api-key` / `lever-api-key-restricted` | Keychain item holding the key; defaults by setup. |
| `LEVER_API_KEY` | (unset) | Key supplied directly instead of the Keychain. The extension uses this to pass the key Claude Desktop stored. Avoid setting it by hand: it is visible to anything that can read the app's environment. |
| `LEVER_USER_EMAIL` | (unset) | The user's Lever email; skips the identity question. |
| `LEVER_INCLUDE_CONFIDENTIAL` | off | Restricted only. Include confidential records by default. |
| `LEVER_ENABLE_EEO_PII` | off | Restricted only. Enables EEO answers linked to names. |
| `LEVER_AUDIT_LOG` | (unset) | File for the local audit log (section 12). Its folder must already exist. |
| `LEVER_TIMEZONE` | the Mac's zone | IANA time zone used for dates such as `2026-03-31`. |
| `LEVER_API_BASE` | `https://api.lever.co/v1` | API root. EU-hosted Lever accounts use `https://api.eu.lever.co/v1`. |
| `LEVER_MAX_OUTPUT_CHARS` | `100000` | Size limit for one answer. |
| `LEVER_MAX_DOWNLOAD_MB` | `25` | Largest resume, file or offer document read. |

## 11. Security model

**Layered protection for the standard setup.** The primary control is the **standard key**: without
confidential access or the EEO-with-PII and audit permissions, Lever itself refuses those requests. The
secondary control is the code: in the standard setup the server ignores the sensitive settings, never offers
the EEO-with-names tool, and rejects requests for confidential records before they reach Lever. Users control
their own Macs and could edit settings, so treat the key as the boundary and the code as defence in depth.

**Read-only by construction.** The server has a single network call and it always uses HTTP GET. There is no
code path that writes to Lever. Tests check this. Granting the key read-only permissions (section 5) makes the
same guarantee at Lever's end.

**Keys.** Stored in the user's login Keychain and read once when Claude first needs Lever. Never logged,
never shown, never placed on a command line by the setup script. The user can read their own Keychain, so
anyone with a Mac's standard setup can, in principle, extract the standard key. Its read-only, non-confidential
permissions limit what that exposes.

**Data on the Mac.** No candidate data is written to disk. Answers exist only in the Claude conversation.
The optional audit log (section 12) holds tool names and Lever record ids only.

**Identity is not authentication.** "Who are you?" sets defaults for "my jobs". Anyone could type any email.
Access is decided by the setup and its key, not by the email entered.

**Untrusted content.** Resumes and candidate form answers are treated as data. The assistant has no write tools,
so text planted in a resume cannot make it change anything in Lever.

**EEO data.** Anonymous totals are available in both setups. Answers linked to names are available only in the
restricted setup, only when switched on, and only for the purpose HR / Compliance approved.

**Rate limits.** Each server stays under 8 requests per second, below Lever's 10 per key. Every Claude session
starts its own server, and everyone with the same setup shares one key, so heavy simultaneous use can still
reach Lever's limit; the server waits and retries for up to 90 seconds before reporting it.

## 12. Audit logging

**Local log (all setups, optional).** Set `LEVER_AUDIT_LOG` to a file path in a folder that already exists:

```bash
mkdir -p ~/Library/Logs/LeverAssistant
```

Each tool call appends one line:

```json
{"ts":"2026-12-01T09:00:00.000Z","tool":"lever_get_opportunity","ok":true,"ms":182,"args":["opportunity_id"],"ids":{"opportunity_id":"…"}}
```

Only argument names and Lever record ids are recorded, never names, emails, search text or dates. The file is
created readable by its owner only. Lever ids are pseudonymous (anyone with Lever access can look them up),
so apply your log retention and protection policies. Recommended for the restricted setup.

**Lever's own audit log.** Lever records account events such as data exports, logins and key changes.
Restricted users can query it through the assistant once the restricted key has the audit events permission.
Because everyone in a setup shares one key, Lever's log cannot tell which person asked; the local log fills
that gap per Mac.

## 13. Operations

### Update the assistant

```bash
cd "/Library/Application Support/LeverAssistant/server"
sudo git pull
sudo npm ci
sudo npm run build
```

Users then quit and reopen the Claude app. Check the release notes in the commit history first, and run
`npm run check` if you are building from source.

### Rotate a key

1. Lever Super Admin creates the replacement key with the same permissions (section 5).
2. On each Mac with that setup, run `npm run save-key` (or `save-key:restricted`) and paste the new key.
3. When every Mac reports `200 OK`, revoke the old key in Lever.

Rotate on a fixed schedule, when someone with access to a key leaves, and immediately after any suspected leak.

### Offboard a user or move them to the standard setup

```bash
security delete-generic-password -s lever-api-key-restricted   # remove the restricted key
security delete-generic-password -s lever-api-key              # remove the standard key, if leaving entirely
```

Then remove or change the `lever-readonly` entry in their Claude app configuration (section 8), or uninstall
the extension in Claude Desktop **Settings → Extensions**. Removing a restricted user is also a reason to rotate
the restricted key.

### Emergency stop

Revoke the affected key in Lever. Every Mac using it stops working at once and shows `401 Invalid API key`.
Then rotate (above).

## 14. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `401 Invalid API key` | Key revoked, mistyped, or cut short | Re-run `npm run save-key`; it should report about 645 characters and `200 OK` |
| `403 … does not have access to confidential data` | Restricted setup with a key lacking confidential access | Create a key with confidential access (section 5) |
| `403 … does not have access to this endpoint` on audit events | Key lacks the audit events permission | Add it, or create a new restricted key |
| Standard user asks for confidential records and is refused | Working as designed | Restricted setup only (section 4) |
| `No Lever API key found in the macOS Keychain` | Key not saved for this user, or saved under the other setup's item | Run the matching `save-key` command in the user's session |
| Lever tools missing in Claude Desktop | Wrong `node` path, JSON error in the config file, or app not restarted | Use the absolute `node` path, validate the JSON, quit and reopen the app |
| "My jobs" asks for the user's email each session | `LEVER_USER_EMAIL` not set | Set it in the server entry (section 8) |
| Dates look off by a day | Wrong time zone | Set `LEVER_TIMEZONE`, for example `America/New_York` |
| Audit log stays empty | Folder doesn't exist, or path not writable | Create the folder; the server reports write failures once on its error output |
| Answer says the output limit was reached | Very broad question | Ask a narrower question, or raise `LEVER_MAX_OUTPUT_CHARS` |

## 15. Known limitations

- **One key per setup.** Everyone in a setup sees what that key sees; Lever's per-person permissions don't apply.
- **The key is on every Mac** in that setup, readable by its user. Keep permissions minimal and rotate.
- **Manual install is macOS only** for Keychain storage. The extension stores the key through Claude Desktop
  and is built for macOS and Windows, but has only been tested on macOS.
- **Manual install needs Node.js**; the extension doesn't.
- **The extension files are unsigned** until you sign them with your code-signing certificate.
- **Interview searches** check each candidate's interviews, so they can take tens of seconds on large accounts.
- **The "who are you?" form** depends on the Claude app supporting MCP forms; otherwise Claude asks in chat.
