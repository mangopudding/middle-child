# Lever Assistant

Ask Claude about your Lever candidates, jobs, interviews and offers, in plain English.

> "Who applied to the Data Engineer job this week?"
> "Prepare me for my interview with sam@example.com."
> "How many candidates are at each stage for my jobs?"

The assistant only **reads** from Lever. It can't move candidates, send emails or change anything.

---

## What you can do with it

- **Find people fast.** Look up any candidate by email, job, stage, tag or date.
- **See your pipeline.** Get exact counts per stage, and spot who has been waiting too long.
- **Read resumes.** Claude reads resumes and attachments and compares them to the job.
- **Prepare for interviews and debriefs.** Get a resume summary, earlier feedback and suggested questions in seconds.
- **Report without spreadsheets.** Sources, referrals, offers, time in stage and hiring speed.
- **Use ready-made workflows.** For example *Monday briefing*, *Interview prep* and *Job health check*.

The [user guide](docs/lever-user-guide.html) has 500 example questions you can copy.

---

## Get started

*For recruiters, hiring managers and HR. About two minutes, done once with IT.*

1. **Get the file from IT.** It's called something like `lever-assistant-0.6.0.mcpb`.
2. **Double-click it** and click **Install** in Claude Desktop. IT types in the key for you.
3. **Try it.** Start a new chat and ask: *"Which job postings are currently published?"*

That's it. You'll find the assistant later in Claude Desktop under **Settings → Extensions**.

If Claude warns that the extension "isn't signed", that's expected for now. It's safe to continue when the
file came from IT.

**Tips for good answers**

- Use the job title exactly as it appears in Lever.
- Use an email address to find a person. It's the most reliable way.
- Say what you want back: "as a table", "in five bullets", "as an email draft".
- Check anything important in Lever before you act on it.

---

## Set it up for your team

*For IT and Security. The [administrator guide](docs/admin-guide.md) has every step in detail.*

1. **Decide who gets which version.** Everyone gets the standard version. Only a few named people in
   recruiting operations, HR and compliance get the restricted version.
2. **Ask a Lever Super Admin for two read-only API keys:** one standard, and one restricted with confidential
   access.
3. **Build the two installer files** on a Mac with this repository:

   ```bash
   npm ci
   npm run build:extension
   ```

   The files appear in `build/extensions/`.
4. **Install for each person.** Send them the right file, then enter the key with them when they install it.
5. **Check it.** Ask Claude *"Which Lever setup am I using?"* It should answer *standard* or *restricted*.

---

## Keeping data safe

- **Read-only.** The assistant has no way to change Lever, whatever the key allows.
- **Two versions.** Confidential jobs and EEO answers linked to names are only in the restricted version, and
  the standard version blocks them even if it's given the wrong key.
- **Key stored securely.** Claude Desktop keeps the key and never shows it again.
- **Nothing saved.** No candidate data is stored on the computer. Answers exist only in your Claude chat.

---

## Documentation

| Read this | If you want to |
|---|---|
| [Overview](docs/lever-assistant-overview.html) | See what it does and what each role can do with it |
| [User guide](docs/lever-user-guide.html) | Install it, and browse 500 questions you can ask |
| [Administrator guide](docs/admin-guide.md) | Set it up, manage keys and support users |
| [Developer guide](docs/developer-guide.md) | Build, test or change the code |
| [Business requirements](docs/business-requirements.md) | Understand why it exists, its scope and its risks |
| [Technical requirements](docs/technical-requirements.md) | See exactly what it must do, and how that's tested |
| [Architecture](docs/architecture.md) | See how it's built and the decisions behind it |

GitHub shows the `.html` guides as code. To read them, download the repository (**Code → Download ZIP**),
unzip it, and double-click the file in the `docs` folder.

---

## For developers

```bash
npm ci
npm run check   # type-check, lint, tests and build
```

Everything else is in the [developer guide](docs/developer-guide.md).
