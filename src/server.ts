/**
 * Builds the MCP server: identity, model-facing instructions and the tool set.
 * Transport-agnostic, so the same server runs over stdio in production and in memory in tests.
 *
 * @module server
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { LeverReader } from "./lever.js";
import { registerTools, type ToolOptions } from "./tools.js";

/** Server name reported to MCP clients. */
export const SERVER_NAME = "lever-readonly";
/** Server version reported to MCP clients. Keep in step with package.json. */
export const SERVER_VERSION = "0.1.0";

/**
 * Guidance sent to the model on connect: how Lever's data model fits together, where to start,
 * and a reminder that results contain personal data.
 */
export const SERVER_INSTRUCTIONS =
  "Read-only access to the Lever ATS. Opportunities are the core candidate record (one per person per pipeline); " +
  "contacts are the underlying person. Start with lever_list_opportunities (e.g. by email or posting_id), then " +
  "lever_get_opportunity_records for interviews/feedback/notes/offers, and lever_read_document for resume text. " +
  "Use lever_get_reference_data to translate stage, archive-reason and tag ids. Timestamps are epoch milliseconds. " +
  "Results contain candidate PII; return only what the user needs.";

/**
 * Create a ready-to-connect MCP server with every Lever tool registered.
 *
 * @param lever - Read-only Lever access.
 * @param options - Tool options (output limit, EEO PII switch).
 */
export function createServer(lever: LeverReader, options: ToolOptions = {}): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: SERVER_INSTRUCTIONS });
  registerTools(server, lever, options);
  return server;
}
