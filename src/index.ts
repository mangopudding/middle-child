#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { LeverClient } from "./lever.js";
import { registerTools } from "./tools.js";

const server = new McpServer(
  { name: "lever-readonly", version: "0.1.0" },
  {
    instructions:
      "Read-only access to the Lever ATS. Opportunities are the core candidate record (one per person per pipeline); " +
      "contacts are the underlying person. Start with lever_list_opportunities (e.g. by email or posting_id), then " +
      "lever_get_opportunity_records for interviews/feedback/notes/offers, and lever_read_document for resume text. " +
      "Use lever_get_reference_data to translate stage, archive-reason and tag ids. Timestamps are epoch milliseconds. " +
      "Results contain candidate PII; return only what the user needs.",
  },
);

registerTools(server, new LeverClient());

await server.connect(new StdioServerTransport());
// stdout is the MCP channel — diagnostics go to stderr only.
console.error("lever-readonly MCP server running on stdio");
