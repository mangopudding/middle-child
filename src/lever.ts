/**
 * Minimal, GET-only client for the Lever API (https://hire.lever.co/developer/documentation).
 *
 * Read-only is enforced structurally: the only network method in this module is `fetch` with
 * method "GET". There is no code path that can issue POST/PUT/PATCH/DELETE.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const DEFAULT_BASE_URL = "https://api.lever.co/v1";
const KEYCHAIN_SERVICE = process.env.LEVER_KEYCHAIN_SERVICE ?? "lever-api-key";

export type QueryValue = string | number | boolean | undefined | null | Array<string | number>;
export type Query = Record<string, QueryValue>;

export interface ListPage<T = unknown> {
  data: T[];
  next?: string;
  hasNext?: boolean;
}

export class LeverApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly path: string,
  ) {
    super(message);
    this.name = "LeverApiError";
  }
}

/** Resolve the API key: LEVER_API_KEY env var first, then the macOS Keychain. Never logged. */
async function resolveApiKey(): Promise<string> {
  const fromEnv = process.env.LEVER_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  if (process.platform !== "darwin") {
    throw new Error("No Lever API key: set LEVER_API_KEY (Keychain lookup is macOS-only).");
  }
  try {
    const { stdout } = await execFileAsync("security", [
      "find-generic-password",
      "-s",
      KEYCHAIN_SERVICE,
      "-w",
    ]);
    const key = stdout.trim();
    if (!key) throw new Error("empty");
    return key;
  } catch {
    throw new Error(
      `No Lever API key found in the macOS Keychain (service "${KEYCHAIN_SERVICE}"). ` +
        `Copy the key, then: security add-generic-password -U -a "$USER" -s ${KEYCHAIN_SERVICE} -w "$(pbpaste | tr -d '\\n')" ` +
        `(the interactive -w prompt truncates to 128 chars).`,
    );
  }
}

/** Simple token bucket. Lever allows ~10 req/s steady, bursts to 20; we stay under that. */
class RateLimiter {
  private tokens: number;
  private last = Date.now();
  constructor(
    private readonly ratePerSec: number,
    private readonly burst: number,
  ) {
    this.tokens = burst;
  }
  async take(): Promise<void> {
    for (;;) {
      const now = Date.now();
      this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.ratePerSec);
      this.last = now;
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      await sleep(Math.ceil(((1 - this.tokens) / this.ratePerSec) * 1000));
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function buildUrl(base: string, path: string, query?: Query): URL {
  const url = new URL(base.replace(/\/+$/, "") + (path.startsWith("/") ? path : `/${path}`));
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v === undefined || v === null || v === "") continue;
    // Lever takes repeated params for multi-value filters: ?tag=a&tag=b
    if (Array.isArray(v)) for (const item of v) url.searchParams.append(k, String(item));
    else url.searchParams.append(k, String(v));
  }
  return url;
}

export class LeverClient {
  private keyPromise?: Promise<string>;
  private readonly limiter = new RateLimiter(8, 15);
  private readonly maxRetries = 5;

  constructor(private readonly baseUrl: string = process.env.LEVER_API_BASE ?? DEFAULT_BASE_URL) {}

  private authHeader(): Promise<string> {
    this.keyPromise ??= resolveApiKey().catch((e) => {
      this.keyPromise = undefined; // allow retry after the user fixes the Keychain
      throw e;
    });
    // Basic auth: API key as username, blank password.
    return this.keyPromise.then((k) => "Basic " + Buffer.from(`${k}:`).toString("base64"));
  }

  /** The single network primitive. Method is hard-coded to GET. */
  private async rawGet(path: string, query?: Query, accept = "application/json"): Promise<Response> {
    const url = buildUrl(this.baseUrl, path, query);
    const auth = await this.authHeader();
    for (let attempt = 0; ; attempt++) {
      await this.limiter.take();
      let res: Response;
      try {
        res = await fetch(url, {
          method: "GET",
          headers: { Authorization: auth, Accept: accept, "User-Agent": "lever-mcp-server/0.1 (read-only)" },
          redirect: "follow",
          signal: AbortSignal.timeout(60_000),
        });
      } catch (err) {
        if (attempt < this.maxRetries) {
          await sleep(backoff(attempt));
          continue;
        }
        throw err;
      }
      if ((res.status === 429 || res.status === 503) && attempt < this.maxRetries) {
        const retryAfter = Number(res.headers.get("retry-after"));
        await res.body?.cancel();
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff(attempt));
        continue;
      }
      if (!res.ok) {
        let code = `HTTP${res.status}`;
        let message = res.statusText;
        try {
          const body = (await res.json()) as { code?: string; message?: string };
          code = body.code ?? code;
          message = body.message ?? message;
        } catch {
          /* non-JSON error body */
        }
        throw new LeverApiError(res.status, code, message, url.pathname);
      }
      return res;
    }
  }

  async get<T = unknown>(path: string, query?: Query): Promise<T> {
    const res = await this.rawGet(path, query);
    return (await res.json()) as T;
  }

  /**
   * Fetch one or more pages of a list endpoint. Lever pagination uses an opaque `offset` cursor
   * taken from the previous response's `next`.
   */
  async list<T = unknown>(path: string, query: Query = {}, maxPages = 1): Promise<ListPage<T>> {
    const out: T[] = [];
    let offset = query.offset as string | undefined;
    let page: ListPage<T> = { data: [] };
    for (let i = 0; i < Math.max(1, maxPages); i++) {
      page = await this.get<ListPage<T>>(path, { ...query, offset });
      out.push(...(page.data ?? []));
      if (!page.hasNext || !page.next) break;
      offset = page.next;
    }
    return { data: out, next: page.hasNext ? page.next : undefined, hasNext: page.hasNext ?? false };
  }

  /** Download a binary resource (resume, file, offer document). */
  async download(path: string, query?: Query): Promise<{ bytes: Buffer; contentType: string; filename?: string }> {
    const res = await this.rawGet(path, query, "*/*");
    const bytes = Buffer.from(await res.arrayBuffer());
    const contentType = res.headers.get("content-type") ?? "application/octet-stream";
    const cd = res.headers.get("content-disposition") ?? "";
    const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd);
    return { bytes, contentType, filename: m ? decodeURIComponent(m[1]) : undefined };
  }
}

function backoff(attempt: number): number {
  return Math.min(30_000, 500 * 2 ** attempt) + Math.floor(Math.random() * 250);
}
