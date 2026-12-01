/** Shared test doubles: a recording Lever stub, a scripted fetch, and an in-memory MCP client. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema, type CallToolResult, type ElicitRequest, type ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import type { DownloadedFile, LeverReader, ListPage, Query } from "../src/lever.js";
import { createServer } from "../src/server.js";
import type { ToolOptions } from "../src/tools.js";

/** One call recorded by {@link StubLever}. */
export interface Call {
  method: "get" | "list" | "download";
  path: string;
  query?: Query;
  maxPages?: number;
}

/**
 * A {@link LeverReader} that records every call and returns canned responses.
 * Set `respond` to customise the response per call, or make it throw to simulate API errors.
 */
export class StubLever implements LeverReader {
  calls: Call[] = [];
  respond: (call: Call) => unknown = (c) => (c.method === "list" ? { data: [], hasNext: false } : { ok: true, path: c.path });

  async get<T>(path: string, query?: Query): Promise<T> {
    return this.record({ method: "get", path, query }) as T;
  }
  async list<T>(path: string, query?: Query, maxPages?: number): Promise<ListPage<T>> {
    return this.record({ method: "list", path, query, maxPages }) as ListPage<T>;
  }
  async download(path: string, query?: Query): Promise<DownloadedFile> {
    return this.record({ method: "download", path, query }) as DownloadedFile;
  }
  private record(call: Call): unknown {
    this.calls.push(call);
    return this.respond(call);
  }
  /** The single call made, failing the test if there was not exactly one. */
  only(): Call {
    if (this.calls.length !== 1) throw new Error(`expected 1 call, got ${this.calls.length}: ${JSON.stringify(this.calls)}`);
    return this.calls[0];
  }
}

/**
 * Connect an MCP client to a fresh server over an in-memory transport.
 *
 * @param elicit - When given, the client advertises form support (elicitation) and answers each
 *   form with this function, as a person filling it in would.
 */
export async function connect(
  lever: LeverReader,
  options: ToolOptions = {},
  elicit?: (req: ElicitRequest["params"]) => ElicitResult | Promise<ElicitResult>,
) {
  const server = createServer(lever, options);
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" }, elicit ? { capabilities: { elicitation: {} } } : undefined);
  if (elicit) client.setRequestHandler(ElicitRequestSchema, async (req) => elicit(req.params));
  await Promise.all([server.connect(serverT), client.connect(clientT)]);
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await client.callTool({ name, arguments: args })) as CallToolResult;
  const text = (r: CallToolResult) => (r.content[0] as { text: string }).text;
  const json = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await call(name, args);
    if (r.isError) throw new Error(text(r));
    return JSON.parse(text(r));
  };
  return { client, server, call, text, json, close: () => client.close() };
}

/** A scripted response for {@link scriptedFetch}. */
export interface Scripted {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  raw?: BodyInit;
  throws?: Error;
}

/** A fake `fetch` that replays responses in order and records each request. */
export function scriptedFetch(responses: Scripted[]) {
  const requests: { url: URL; init: RequestInit }[] = [];
  let i = 0;
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: new URL(String(input)), init: init ?? {} });
    const r = responses[Math.min(i++, responses.length - 1)];
    if (r.throws) throw r.throws;
    const body = r.raw ?? (r.body === undefined ? null : JSON.stringify(r.body));
    return new Response(body, {
      status: r.status ?? 200,
      headers: { "content-type": "application/json", ...(r.headers ?? {}) },
    });
  }) as typeof fetch;
  return { fetch: fn, requests };
}
