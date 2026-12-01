// Smoke test: spawn the server over stdio, list tools, make a few calls.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({ command: "node", args: ["dist/index.js"], env: { ...process.env }, stderr: "inherit" });
const client = new Client({ name: "smoke", version: "0" });
await client.connect(transport);
const { tools } = await client.listTools();
console.log(`tools (${tools.length}):`, tools.map((t) => t.name).join(", "));
const notReadOnly = tools.filter((t) => !t.annotations?.readOnlyHint);
console.log("all readOnlyHint:", notReadOnly.length === 0);
const show = (r) => (r.isError ? "ERROR: " : "OK: ") + r.content[0].text.slice(0, 300);
for (const [name, args] of [
  ["lever_get_reference_data", { kind: "stages" }],
  ["lever_list_opportunities", { limit: 1, created_at_start: "2026-01-01" }],
  ["lever_get_opportunity", { opportunity_id: "../users" }],
  ["lever_list_deleted_postings", {}],
]) {
  console.log(`\n${name} ${JSON.stringify(args)}\n  ` + show(await client.callTool({ name, arguments: args })));
}
await client.close();
