// Live test: calls every tool against the real Lever account via the MCP stdio server.
// Prints only status, counts and field names — never record values (output contains PII otherwise).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: "node",
  args: ["dist/index.js"],
  env: { ...process.env, LEVER_ENABLE_EEO_PII: "true" },
  stderr: "ignore",
});
const client = new Client({ name: "live-test", version: "0" });
await client.connect(transport);
const { tools } = await client.listTools();
const tested = new Set();
const results = [];

const DAY = 86_400_000;
const now = Date.now();

async function call(name, args, label = "") {
  tested.add(name);
  const t0 = Date.now();
  const r = await client.callTool({ name, arguments: args });
  const ms = Date.now() - t0;
  const text = r.content?.[0]?.text ?? "";
  let parsed;
  try { parsed = JSON.parse(text); } catch { /* error or truncated */ }
  let summary;
  if (r.isError) summary = "ERROR " + text.slice(0, 220);
  else if (parsed && Array.isArray(parsed.data)) {
    const f = parsed.data[0] ? Object.keys(parsed.data[0]).sort().slice(0, 14).join(",") : "";
    summary = `list n=${parsed.data.length} hasNext=${parsed.hasNext}${f ? ` fields=[${f}]` : ""}`;
  } else if (parsed && typeof parsed === "object") {
    const d = parsed.data ?? parsed;
    if (d && typeof d === "object" && !Array.isArray(d)) {
      if ("sizeBytes" in d) summary = `doc type=${d.contentType} bytes=${d.sizeBytes} textChars=${d.text?.length ?? 0}${d.truncated ? " truncated" : ""}${d.note ? " note=" + d.note : ""}`;
      else summary = `obj fields=[${Object.keys(d).sort().slice(0, 14).join(",")}]`;
    } else summary = `value ${Array.isArray(d) ? "array n=" + d.length : typeof d}`;
  } else summary = `text ${text.length} chars${text.includes("truncated") ? " (truncated)" : ""}`;
  results.push({ ok: !r.isError, line: `${r.isError ? "✗" : "✓"} ${name}${label ? " " + label : ""} (${ms}ms): ${summary}` });
  return r.isError ? undefined : parsed;
}
const first = (p) => (p?.data ?? [])[0];

// --- reference data ---
const ref = {};
for (const kind of ["stages", "tags", "sources", "archive_reasons", "disposition_stages", "requisition_fields", "feedback_templates", "form_templates"]) {
  ref[kind] = await call("lever_get_reference_data", { kind }, `[${kind}]`);
}
for (const kind of ["stages", "archive_reasons", "requisition_fields", "feedback_templates", "form_templates"]) {
  const item = first(ref[kind]);
  if (item?.id) await call("lever_get_reference_data", { kind, id: item.id }, `[${kind} single]`);
}
await call("lever_get_reference_data", { kind: "archive_reasons", archive_reason_type: "hired" }, "[archive_reasons hired]");

// --- users ---
const users = await call("lever_list_users", { limit: 3 });
if (first(users)?.id) await call("lever_get_user", { user_id: first(users).id });

// --- postings ---
const postings = await call("lever_list_postings", { limit: 3, state: "published" }, "[published]");
await call("lever_list_postings", { limit: 2, updated_at_start: new Date(now - 90 * DAY).toISOString() }, "[updated 90d]");
const pid = first(postings)?.id;
if (pid) await call("lever_get_posting", { posting_id: pid, include_application_form: true, include_access: true }, "[+form +access]");
await call("lever_list_deleted_postings", { deleted_at_start: now - 29 * DAY, deleted_at_end: now });

// --- requisitions ---
const reqs = await call("lever_list_requisitions", { limit: 3 });
if (first(reqs)?.id) await call("lever_get_requisition", { requisition_id: first(reqs).id });

// --- opportunities ---
const opps = await call("lever_list_opportunities", { limit: 25, expand: ["applications", "stage"] }, "[expand]");
const stageId = first(ref.stages)?.id;
if (stageId) await call("lever_list_opportunities", { limit: 5, stage_id: stageId }, "[by stage]");
await call("lever_list_opportunities", { limit: 5, created_at_start: new Date(now - 30 * DAY).toISOString(), max_pages: 2 }, "[created 30d, 2 pages]");
await call("lever_list_deleted_opportunities", { deleted_at_start: now - 30 * DAY, limit: 5 });
await call("lever_list_deleted_applications", { deleted_at_start: now - 29 * DAY, deleted_at_end: now });

const oppList = opps?.data ?? [];
if (oppList[0]) {
  await call("lever_get_opportunity", { opportunity_id: oppList[0].id, expand: ["contact", "owner"] });
  if (oppList[0].contact) await call("lever_get_contact", { contact_id: oppList[0].contact });
}

// Find opportunities that actually have each record kind, so single-record + document tools get exercised.
const kinds = ["interviews", "panels", "feedback", "notes", "offers", "forms", "referrals", "resumes", "files", "file_actions"];
const found = {};
for (const o of oppList) {
  for (const kind of kinds) {
    if (found[kind]) continue;
    const r = await client.callTool({ name: "lever_get_opportunity_records", arguments: { opportunity_id: o.id, kind } });
    if (r.isError) { found[kind] = { error: r.content[0].text }; continue; }
    const p = JSON.parse(r.content[0].text);
    if (p.data?.length) found[kind] = { opp: o.id, item: p.data[0] };
  }
  if (kinds.every((k) => found[k])) break;
}
for (const kind of kinds) {
  const f = found[kind];
  const opp = f?.opp ?? oppList[0]?.id;
  if (!opp) continue;
  await call("lever_get_opportunity_records", { opportunity_id: opp, kind }, `[${kind}${f?.item ? "" : ", none found in sample"}]`);
  if (f?.item?.id && kind !== "file_actions") await call("lever_get_opportunity_records", { opportunity_id: opp, kind, record_id: f.item.id }, `[${kind} single]`);
}
for (const [kind, rk] of [["resume", "resumes"], ["file", "files"], ["offer", "offers"]]) {
  const f = found[rk];
  if (f?.item?.id) await call("lever_read_document", { opportunity_id: f.opp, kind, document_id: f.item.id, max_chars: 2000 }, `[${kind}]`);
  else results.push({ ok: true, line: `– lever_read_document [${kind}]: skipped, no ${rk} in the ${oppList.length}-opportunity sample` });
}

// --- identity, summaries, lookups (added in 0.2) ---
await call("lever_whoami", {});
await call("lever_pipeline_summary", {});
await call("lever_stage_durations", {});
const iso = (t) => new Date(t).toISOString().slice(0, 10);
await call("lever_list_interviews", { start: iso(now - 60 * DAY), end: iso(now + 60 * DAY), max_opportunities: 50 });
await call("lever_list_postings", { text: "test", fields: ["text", "state"] }, "[title search + fields]");
await call("lever_list_users", { name: "a", fields: ["name", "accessRole"] }, "[name search + fields]");
await call("lever_list_opportunities", { created_at_start: iso(now - 365 * DAY), created_at_end: iso(now), fields: ["name", "stage"] }, "[bare dates + fields]");

// --- audit + EEO ---
await call("lever_list_audit_events", { limit: 3 });
await call("lever_list_eeo_responses", { from_date: now - 30 * DAY, to_date: now }, "[30d]");
await call("lever_list_eeo_responses_pii", { limit: 2 });

// --- negative ---
await call("lever_get_opportunity", { opportunity_id: "00000000-0000-0000-0000-000000000000" }, "[expect 404]");

await client.close();
console.log(results.map((r) => r.line).join("\n"));
const untested = tools.map((t) => t.name).filter((n) => !tested.has(n));
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} calls OK; tools exercised ${tested.size}/${tools.length}${untested.length ? "; untested: " + untested.join(",") : ""}`);
