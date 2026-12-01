/**
 * GET-only HTTP client for the Lever v1 API (https://hire.lever.co/developer/documentation).
 *
 * **Read-only by construction.** {@link LeverClient} has exactly one network call site,
 * `rawGet`, and it hard-codes `method: "GET"`. No code path in this module can issue
 * POST, PUT, PATCH or DELETE, regardless of what the API key itself is permitted to do.
 *
 * Other responsibilities:
 * - Authentication: HTTP Basic, API key as username, blank password ({@link resolveApiKey}).
 * - Rate limiting: a client-side token bucket below Lever's 10 req/s limit ({@link RateLimiter}).
 * - Resilience: retries with exponential backoff on 429/503 and network errors ({@link backoffMs}),
 *   bounded by an overall per-request deadline so a call cannot hang for minutes.
 * - Memory safety: downloads are capped ({@link DownloadTooLargeError}).
 * - Pagination: follows Lever's opaque `next` cursor ({@link LeverClient.list}).
 *
 * Every collaborator (fetch, clock, key source) can be injected, so the client is unit-testable
 * without network access.
 *
 * @module lever
 */
import { execFile as execFileCb } from "node:child_process";
import { promisify } from "node:util";
import { DEFAULT_BASE_URL, DEFAULT_KEYCHAIN_SERVICE, isPlaceholder } from "./config.js";

/** A single query-string value. Arrays become repeated parameters (`?tag=a&tag=b`). */
export type QueryValue = string | number | boolean | undefined | null | Array<string | number>;
/** Query-string parameters. `undefined`, `null` and `""` values are omitted. */
export type Query = Record<string, QueryValue>;

/** Lever's list-response envelope. */
export interface ListPage<T = unknown> {
  /** Records on this page (or on all pages fetched, for {@link LeverClient.list}). */
  data: T[];
  /** Opaque cursor for the next page; pass back as `offset`. */
  next?: string;
  /** Whether more records exist after this page. */
  hasNext?: boolean;
}

/** A downloaded binary resource (resume, file or offer document). */
export interface DownloadedFile {
  bytes: Buffer;
  /** The `Content-Type` header, or `application/octet-stream` when absent. */
  contentType: string;
  /** File name from `Content-Disposition`, when the server sent one. */
  filename?: string;
}

/**
 * The read-only surface the MCP tools depend on. {@link LeverClient} implements it; tests use
 * stubs. Keeping tools coupled to this interface (not the class) is what lets the tool layer be
 * tested without HTTP.
 */
export interface LeverReader {
  /** GET a single JSON resource. */
  get<T = unknown>(path: string, query?: Query): Promise<T>;
  /** GET a list endpoint, following `next` for up to `maxPages` pages. */
  list<T = unknown>(path: string, query?: Query, maxPages?: number): Promise<ListPage<T>>;
  /** GET a binary resource. */
  download(path: string, query?: Query): Promise<DownloadedFile>;
}

/**
 * Error returned by the Lever API (any non-2xx response that is not retried).
 * Carries Lever's own `code` and `message` from the JSON error body when available.
 */
export class LeverApiError extends Error {
  /**
   * @param status - HTTP status code.
   * @param code - Lever error code, e.g. `ResourceNotFound`, or `HTTP<status>` if the body had none.
   * @param message - Lever's error message, or the HTTP status text.
   * @param path - URL path that failed (no query string, so no filter values leak into logs).
   */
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

/** Thrown when a download is larger than the client's `maxDownloadBytes`. */
export class DownloadTooLargeError extends Error {
  constructor(
    public readonly limitBytes: number,
    public readonly sizeBytes?: number,
  ) {
    const mb = (n: number) => `${(n / 1_048_576).toFixed(1)} MB`;
    super(
      sizeBytes !== undefined
        ? `File is ${mb(sizeBytes)}, over the ${mb(limitBytes)} download limit (LEVER_MAX_DOWNLOAD_MB).`
        : `File is over the ${mb(limitBytes)} download limit (LEVER_MAX_DOWNLOAD_MB).`,
    );
    this.name = "DownloadTooLargeError";
  }
}

/** Default cap on a single download: 25 MB. */
export const DEFAULT_MAX_DOWNLOAD_BYTES = 25 * 1_048_576;
/** Default overall time budget for one request, including retries: 90 s. */
export const DEFAULT_DEADLINE_MS = 90_000;

// ---------------------------------------------------------------------------------------------
// API key
// ---------------------------------------------------------------------------------------------

/** Minimal `execFile` signature, injectable for tests. */
export type ExecFile = (file: string, args: string[]) => Promise<{ stdout: string }>;

/** Options for {@link resolveApiKey}. All default to the real process environment. */
export interface KeySourceOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  keychainService?: string;
  execFile?: ExecFile;
}

/**
 * Resolve the Lever API key without ever logging it.
 *
 * Order: the `LEVER_API_KEY` environment variable (how the Claude Desktop extension supplies the key it
 * stored for the user), then (macOS only) the Keychain item named by
 * `keychainService`, read with `security find-generic-password -s <service> -w`.
 *
 * @throws Error with setup instructions when no key can be found.
 */
export async function resolveApiKey(options: KeySourceOptions = {}): Promise<string> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const service = options.keychainService ?? DEFAULT_KEYCHAIN_SERVICE;
  const run: ExecFile = options.execFile ?? promisify(execFileCb);

  const fromEnv = env.LEVER_API_KEY?.trim();
  // A Claude Desktop extension passes the key it stored for the user; an unfilled placeholder is not a key.
  if (fromEnv && !isPlaceholder(fromEnv)) return fromEnv;
  if (platform !== "darwin") {
    throw new Error("No Lever API key: set LEVER_API_KEY (Keychain lookup is macOS-only).");
  }
  let key = "";
  try {
    key = (await run("security", ["find-generic-password", "-s", service, "-w"])).stdout.trim();
  } catch {
    /* fall through to the error below */
  }
  if (!key) {
    throw new Error(
      `No Lever API key found in the macOS Keychain (item "${service}"). ` +
        `Run "npm run save-key" in this project and paste the key into the dialog.`,
    );
  }
  return key;
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** Promise-based sleep. */
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Join an API root and path, and append query parameters.
 *
 * Arrays become repeated parameters, which is how Lever expresses multi-value filters.
 * `undefined`, `null` and empty-string values are dropped so callers can pass optional
 * arguments straight through.
 */
export function buildUrl(base: string, path: string, query?: Query): URL {
  const url = new URL(base.replace(/\/+$/, "") + (path.startsWith("/") ? path : `/${path}`));
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) for (const item of v) url.searchParams.append(k, String(item));
    else url.searchParams.append(k, String(v));
  }
  return url;
}

/**
 * Delay before retry number `attempt` (0-based): 500 ms doubling per attempt, capped at 30 s,
 * plus up to 250 ms of jitter so concurrent callers don't retry in lockstep.
 */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  return Math.min(30_000, 500 * 2 ** attempt) + Math.floor(random() * 250);
}

/** Extract a file name from a `Content-Disposition` header, decoding RFC 5987 `filename*=`. */
export function parseContentDispositionFilename(header: string | null | undefined): string | undefined {
  if (!header) return undefined;
  const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header);
  if (!m) return undefined;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

/** Clock used by {@link RateLimiter}; injectable for tests. */
export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

/**
 * Token-bucket rate limiter.
 *
 * Lever allows about 10 requests/second per key with bursts to 20. The default client uses
 * 8/s with a burst of 15 to leave headroom for other integrations sharing the key.
 */
export class RateLimiter {
  private tokens: number;
  private last: number;

  /**
   * @param ratePerSec - Steady-state refill rate.
   * @param burst - Bucket capacity (maximum requests sent back to back).
   * @param clock - Time source; defaults to the real clock.
   */
  constructor(
    private readonly ratePerSec: number,
    private readonly burst: number,
    private readonly clock: Clock = { now: Date.now, sleep },
  ) {
    this.tokens = burst;
    this.last = clock.now();
  }

  /** Resolve when a request may be sent, consuming one token. */
  async take(): Promise<void> {
    for (;;) {
      const now = this.clock.now();
      this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.ratePerSec);
      this.last = now;
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      await this.clock.sleep(Math.ceil(((1 - this.tokens) / this.ratePerSec) * 1000));
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------------------------

/** Options for {@link LeverClient}. Everything is optional; defaults talk to the real API. */
export interface LeverClientOptions {
  /** API root. Default: {@link DEFAULT_BASE_URL}. */
  baseUrl?: string;
  /** `fetch` implementation. Default: global `fetch`. */
  fetch?: typeof fetch;
  /** Supplies the API key. Called lazily on first request; retried if it throws. */
  apiKey?: () => Promise<string>;
  /** Sleep used between retries. */
  sleep?: (ms: number) => Promise<void>;
  /** Rate limiter, or `null` to disable (tests). Default: 8 req/s, burst 15. */
  rateLimiter?: RateLimiter | null;
  /** Retries for 429/503/network errors. Default: 5. */
  maxRetries?: number;
  /** Per-attempt timeout in ms. Default: 60 000. */
  timeoutMs?: number;
  /**
   * Overall budget for one request including all retries, in ms. No retry is started if it would
   * end after the deadline, and each attempt's timeout is cut to the time left. Default: 90 000.
   */
  deadlineMs?: number;
  /** Largest download accepted, in bytes. Default: 25 MB. */
  maxDownloadBytes?: number;
  /** Clock for the deadline. Default: `Date.now`. */
  now?: () => number;
  /** Jitter source for backoff. */
  random?: () => number;
}

/** Read-only Lever API client. See the module documentation for guarantees. */
export class LeverClient implements LeverReader {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly apiKey: () => Promise<string>;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly limiter: RateLimiter | null;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;
  private readonly random: () => number;
  private readonly deadlineMs: number;
  private readonly maxDownloadBytes: number;
  private readonly now: () => number;
  private authPromise?: Promise<string>;

  constructor(options: LeverClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    this.fetchImpl = options.fetch ?? fetch;
    this.apiKey = options.apiKey ?? (() => resolveApiKey());
    this.sleep = options.sleep ?? sleep;
    this.limiter = options.rateLimiter === undefined ? new RateLimiter(8, 15) : options.rateLimiter;
    this.maxRetries = options.maxRetries ?? 5;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.random = options.random ?? Math.random;
    this.deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
    this.maxDownloadBytes = options.maxDownloadBytes ?? DEFAULT_MAX_DOWNLOAD_BYTES;
    this.now = options.now ?? Date.now;
  }

  /** Basic-auth header value, resolved once and cached. A failed lookup is not cached. */
  private authHeader(): Promise<string> {
    this.authPromise ??= this.apiKey()
      .then((k) => "Basic " + Buffer.from(`${k}:`).toString("base64"))
      .catch((e) => {
        this.authPromise = undefined; // let the next call retry after the user fixes the key
        throw e;
      });
    return this.authPromise;
  }

  /**
   * The single network primitive. Method is hard-coded to GET.
   *
   * Retries 429 and 503 (honouring `Retry-After` seconds when present) and network errors, up to
   * `maxRetries` times, but never past the overall `deadlineMs`: when the next wait would end after
   * the deadline, the last error is returned instead. Any other non-2xx response becomes a
   * {@link LeverApiError}.
   */
  private async rawGet(path: string, query: Query | undefined, accept: string): Promise<Response> {
    const url = buildUrl(this.baseUrl, path, query);
    const auth = await this.authHeader();
    const started = this.now();
    const remaining = () => this.deadlineMs - (this.now() - started);
    for (let attempt = 0; ; attempt++) {
      await this.limiter?.take();
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          method: "GET",
          headers: { Authorization: auth, Accept: accept, "User-Agent": "lever-mcp-server/0.1 (read-only)" },
          redirect: "follow",
          signal: AbortSignal.timeout(Math.max(1, Math.min(this.timeoutMs, remaining()))),
        });
      } catch (err) {
        const delay = backoffMs(attempt, this.random);
        if (attempt < this.maxRetries && delay < remaining()) {
          await this.sleep(delay);
          continue;
        }
        throw err;
      }
      if ((res.status === 429 || res.status === 503) && attempt < this.maxRetries) {
        const retryAfter = Number(res.headers.get("retry-after"));
        const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoffMs(attempt, this.random);
        if (delay < remaining()) {
          await res.body?.cancel();
          await this.sleep(delay);
          continue;
        }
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

  /** @inheritDoc */
  async get<T = unknown>(path: string, query?: Query): Promise<T> {
    const res = await this.rawGet(path, query, "application/json");
    return (await res.json()) as T;
  }

  /**
   * Fetch up to `maxPages` pages of a list endpoint and concatenate their `data`.
   *
   * Lever pagination uses an opaque `offset` cursor taken from the previous response's `next`.
   * The returned `next`/`hasNext` describe what remains after the last page fetched, so callers
   * can continue later.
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

  /**
   * GET a binary resource, refusing anything over `maxDownloadBytes`.
   *
   * A declared `Content-Length` over the limit is refused before reading; otherwise the body is
   * streamed and reading stops as soon as the limit is passed, so memory use stays bounded.
   *
   * @throws DownloadTooLargeError when the file is over the limit.
   */
  async download(path: string, query?: Query): Promise<DownloadedFile> {
    const res = await this.rawGet(path, query, "*/*");
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > this.maxDownloadBytes) {
      await res.body?.cancel();
      throw new DownloadTooLargeError(this.maxDownloadBytes, declared);
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = res.body?.getReader();
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > this.maxDownloadBytes) {
          await reader.cancel();
          throw new DownloadTooLargeError(this.maxDownloadBytes);
        }
        chunks.push(value);
      }
    }
    return {
      bytes: Buffer.concat(chunks),
      contentType: res.headers.get("content-type") ?? "application/octet-stream",
      filename: parseContentDispositionFilename(res.headers.get("content-disposition")),
    };
  }
}
