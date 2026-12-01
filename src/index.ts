#!/usr/bin/env node
/**
 * Entry point: loads configuration, creates the read-only Lever client and serves MCP over stdio.
 *
 * stdout is the MCP channel, so all diagnostics go to stderr. The API key is resolved lazily on
 * the first tool call, so the server starts (and lists its tools) even before a key is saved.
 *
 * @module index
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { LeverClient, resolveApiKey } from "./lever.js";
import { createServer } from "./server.js";

const config = loadConfig();
const lever = new LeverClient({
  baseUrl: config.baseUrl,
  apiKey: () => resolveApiKey({ keychainService: config.keychainService }),
});
const server = createServer(lever, config);

await server.connect(new StdioServerTransport());
console.error("lever-readonly MCP server running on stdio");
