import { describe, expect, it, vi } from "vitest";
import {
  DownloadTooLargeError,
  LeverApiError,
  LeverClient,
  RateLimiter,
  backoffMs,
  buildUrl,
  parseContentDispositionFilename,
  resolveApiKey,
} from "../src/lever.js";
import { scriptedFetch, type Scripted } from "./helpers.js";

/** A client wired to a scripted fetch, with no rate limiting and instant sleeps. */
function client(responses: Scripted[], opts: { apiKey?: () => Promise<string>; maxRetries?: number } = {}) {
  const f = scriptedFetch(responses);
  const sleeps: number[] = [];
  const c = new LeverClient({
    baseUrl: "https://api.test/v1",
    fetch: f.fetch,
    apiKey: opts.apiKey ?? (async () => "test-key"),
    rateLimiter: null,
    sleep: async (ms) => void sleeps.push(ms),
    random: () => 0,
    maxRetries: opts.maxRetries,
  });
  return { c, requests: f.requests, sleeps };
}

describe("buildUrl", () => {
  it("joins base and path with exactly one slash", () => {
    expect(buildUrl("https://a/v1/", "/x").href).toBe("https://a/v1/x");
    expect(buildUrl("https://a/v1", "x").href).toBe("https://a/v1/x");
  });
  it("repeats array params and drops empty values", () => {
    const u = buildUrl("https://a/v1", "/o", { tag: ["a", "b"], n: 5, f: false, e: "", u: undefined, z: null });
    expect(u.searchParams.getAll("tag")).toEqual(["a", "b"]);
    expect(u.searchParams.get("n")).toBe("5");
    expect(u.searchParams.get("f")).toBe("false");
    expect([...u.searchParams.keys()]).toEqual(["tag", "tag", "n", "f"]);
  });
  it("encodes values safely", () => {
    expect(buildUrl("https://a/v1", "/o", { email: "a+b@x.com" }).search).toBe("?email=a%2Bb%40x.com");
  });
});

describe("backoffMs", () => {
  it("doubles from 500 ms and caps at 30 s plus jitter", () => {
    expect([0, 1, 2, 3].map((a) => backoffMs(a, () => 0))).toEqual([500, 1000, 2000, 4000]);
    expect(backoffMs(20, () => 0)).toBe(30_000);
    expect(backoffMs(0, () => 0.999)).toBe(749);
  });
});

describe("parseContentDispositionFilename", () => {
  it.each([
    ['attachment; filename="cv.pdf"', "cv.pdf"],
    ["attachment; filename=cv.pdf", "cv.pdf"],
    ["attachment; filename*=UTF-8''Jos%C3%A9%20CV.pdf", "José CV.pdf"],
    ["attachment; filename*=UTF-8''bad%E0%A4%A", "bad%E0%A4%A"],
    ["inline", undefined],
    [null, undefined],
  ])("%j → %j", (header, expected) => {
    expect(parseContentDispositionFilename(header)).toBe(expected);
  });
});

describe("resolveApiKey", () => {
  it("prefers LEVER_API_KEY and trims it", async () => {
    const exec = vi.fn();
    await expect(resolveApiKey({ env: { LEVER_API_KEY: "  k1  " }, platform: "darwin", execFile: exec })).resolves.toBe("k1");
    expect(exec).not.toHaveBeenCalled();
  });
  it("ignores an unfilled extension placeholder and falls back to the Keychain", async () => {
    const exec = vi.fn(async () => ({ stdout: "k3" }));
    await expect(resolveApiKey({ env: { LEVER_API_KEY: "${user_config.lever_api_key}" }, platform: "darwin", execFile: exec })).resolves.toBe("k3");
  });
  it("reads the macOS Keychain item when no env var is set", async () => {
    const exec = vi.fn(async () => ({ stdout: "k2\n" }));
    await expect(resolveApiKey({ env: {}, platform: "darwin", keychainService: "svc", execFile: exec })).resolves.toBe("k2");
    expect(exec).toHaveBeenCalledWith("security", ["find-generic-password", "-s", "svc", "-w"]);
  });
  it("explains how to save a key when the Keychain has none", async () => {
    const exec = vi.fn(async () => {
      throw new Error("not found");
    });
    await expect(resolveApiKey({ env: {}, platform: "darwin", execFile: exec })).rejects.toThrow(/npm run save-key/);
  });
  it("treats an empty Keychain value as missing", async () => {
    await expect(resolveApiKey({ env: {}, platform: "darwin", execFile: async () => ({ stdout: "\n" }) })).rejects.toThrow(
      /No Lever API key found/,
    );
  });
  it("requires the env var off macOS", async () => {
    await expect(resolveApiKey({ env: {}, platform: "linux" })).rejects.toThrow(/set LEVER_API_KEY/);
  });
});

describe("RateLimiter", () => {
  it("allows a burst, then waits for refill", async () => {
    let t = 0;
    const waits: number[] = [];
    const rl = new RateLimiter(10, 2, { now: () => t, sleep: async (ms) => void (waits.push(ms), (t += ms)) });
    await rl.take();
    await rl.take();
    expect(waits).toEqual([]);
    await rl.take();
    expect(waits).toEqual([100]); // 1 token at 10/s
  });
  it("refills over time without waiting", async () => {
    let t = 0;
    const sleepFn = vi.fn(async () => {});
    const rl = new RateLimiter(10, 1, { now: () => t, sleep: sleepFn });
    await rl.take();
    t += 200;
    await rl.take();
    expect(sleepFn).not.toHaveBeenCalled();
  });
});

describe("LeverClient", () => {
  it("only ever sends GET, with Basic auth (key as username, blank password)", async () => {
    const { c, requests } = client([{ body: { data: { id: "1" } } }]);
    await expect(c.get("/opportunities/1")).resolves.toEqual({ data: { id: "1" } });
    const { init, url } = requests[0];
    expect(init.method).toBe("GET");
    expect((init.headers as Record<string, string>).Authorization).toBe("Basic " + Buffer.from("test-key:").toString("base64"));
    expect(url.href).toBe("https://api.test/v1/opportunities/1");
  });

  it("exposes no method that could write", () => {
    const methods = Object.getOwnPropertyNames(LeverClient.prototype).filter((m) => m !== "constructor");
    expect(methods.sort()).toEqual(["authHeader", "download", "get", "list", "rawGet"]);
  });

  it("resolves the key once and reuses it", async () => {
    const apiKey = vi.fn(async () => "k");
    const { c } = client([{ body: {} }], { apiKey });
    await c.get("/a");
    await c.get("/b");
    expect(apiKey).toHaveBeenCalledTimes(1);
  });

  it("retries key resolution after a failure", async () => {
    const apiKey = vi.fn().mockRejectedValueOnce(new Error("no key")).mockResolvedValue("k");
    const { c } = client([{ body: {} }], { apiKey });
    await expect(c.get("/a")).rejects.toThrow("no key");
    await expect(c.get("/a")).resolves.toEqual({});
    expect(apiKey).toHaveBeenCalledTimes(2);
  });

  it("retries 429 honouring Retry-After, then succeeds", async () => {
    const { c, requests, sleeps } = client([{ status: 429, headers: { "retry-after": "2" } }, { body: { ok: 1 } }]);
    await expect(c.get("/x")).resolves.toEqual({ ok: 1 });
    expect(requests).toHaveLength(2);
    expect(sleeps).toEqual([2000]);
  });

  it("retries 503 with exponential backoff", async () => {
    const { c, sleeps } = client([{ status: 503 }, { status: 503 }, { body: {} }]);
    await c.get("/x");
    expect(sleeps).toEqual([500, 1000]);
  });

  it("retries network errors and rethrows after maxRetries", async () => {
    const { c, requests } = client([{ throws: new TypeError("socket hang up") }], { maxRetries: 2 });
    await expect(c.get("/x")).rejects.toThrow("socket hang up");
    expect(requests).toHaveLength(3);
  });

  it("gives up on 429 after maxRetries and reports the error", async () => {
    const { c, requests } = client([{ status: 429, body: { code: "TooMany", message: "slow down" } }], { maxRetries: 1 });
    await expect(c.get("/x")).rejects.toMatchObject({ status: 429, code: "TooMany" });
    expect(requests).toHaveLength(2);
  });

  it("maps Lever error bodies to LeverApiError without leaking the query string", async () => {
    const { c } = client([{ status: 404, body: { code: "ResourceNotFound", message: "Candidate was not found" } }]);
    const err = await c.get("/opportunities/x", { email: "secret@x.com" }).catch((e) => e);
    expect(err).toBeInstanceOf(LeverApiError);
    expect(err).toMatchObject({ status: 404, code: "ResourceNotFound", message: "Candidate was not found", path: "/v1/opportunities/x" });
  });

  it("handles non-JSON error bodies", async () => {
    const { c } = client([{ status: 500, raw: "<html>oops</html>", headers: { "content-type": "text/html" } }]);
    await expect(c.get("/x")).rejects.toMatchObject({ status: 500, code: "HTTP500" });
  });

  it("does not retry other 4xx errors", async () => {
    const { c, requests } = client([{ status: 403, body: { code: "NotAuthorized", message: "no" } }]);
    await expect(c.get("/x")).rejects.toMatchObject({ status: 403 });
    expect(requests).toHaveLength(1);
  });

  describe("list", () => {
    it("fetches one page by default and reports the next cursor", async () => {
      const { c, requests } = client([{ body: { data: [1, 2], next: "c2", hasNext: true } }]);
      await expect(c.list("/o", { limit: 2 })).resolves.toEqual({ data: [1, 2], next: "c2", hasNext: true });
      expect(requests[0].url.searchParams.get("limit")).toBe("2");
      expect(requests[0].url.searchParams.has("offset")).toBe(false);
    });

    it("follows the cursor up to maxPages", async () => {
      const { c, requests } = client([
        { body: { data: [1], next: "c2", hasNext: true } },
        { body: { data: [2], next: "c3", hasNext: true } },
        { body: { data: [3], hasNext: false } },
      ]);
      await expect(c.list("/o", {}, 5)).resolves.toEqual({ data: [1, 2, 3], next: undefined, hasNext: false });
      expect(requests.map((r) => r.url.searchParams.get("offset"))).toEqual([null, "c2", "c3"]);
    });

    it("stops at maxPages and returns the remaining cursor", async () => {
      const { c, requests } = client([
        { body: { data: [1], next: "c2", hasNext: true } },
        { body: { data: [2], next: "c3", hasNext: true } },
      ]);
      await expect(c.list("/o", {}, 2)).resolves.toEqual({ data: [1, 2], next: "c3", hasNext: true });
      expect(requests).toHaveLength(2);
    });

    it("starts from a caller-supplied offset and tolerates a missing data array", async () => {
      const { c, requests } = client([{ body: { hasNext: false } }]);
      await expect(c.list("/o", { offset: "start" })).resolves.toEqual({ data: [], next: undefined, hasNext: false });
      expect(requests[0].url.searchParams.get("offset")).toBe("start");
    });
  });

  it("downloads bytes with content type and file name", async () => {
    const { c, requests } = client([
      { raw: "%PDF-1.4 x", headers: { "content-type": "application/pdf", "content-disposition": 'attachment; filename="cv.pdf"' } },
    ]);
    const d = await c.download("/opportunities/1/resumes/2/download");
    expect(d.bytes.toString()).toBe("%PDF-1.4 x");
    expect(d).toMatchObject({ contentType: "application/pdf", filename: "cv.pdf" });
    expect((requests[0].init.headers as Record<string, string>).Accept).toBe("*/*");
  });

  it("defaults the download content type when the header is missing", async () => {
    const f = vi.fn(async () => new Response("abc", { status: 200 }));
    const c = new LeverClient({ fetch: f as unknown as typeof fetch, apiKey: async () => "k", rateLimiter: null });
    const d = await c.download("/x");
    expect(d.contentType).toMatch(/text\/plain|application\/octet-stream/);
    expect(d.filename).toBeUndefined();
  });
});

describe("LeverClient deadline", () => {
  /** A client whose clock advances only when it sleeps. */
  function timed(responses: Scripted[], deadlineMs: number) {
    const f = scriptedFetch(responses);
    let t = 0;
    const sleeps: number[] = [];
    const c = new LeverClient({
      fetch: f.fetch,
      apiKey: async () => "k",
      rateLimiter: null,
      random: () => 0,
      deadlineMs,
      now: () => t,
      sleep: async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
    });
    return { c, requests: f.requests, sleeps };
  }

  it("stops retrying 503 when the next wait would pass the deadline", async () => {
    const { c, requests, sleeps } = timed([{ status: 503, body: { code: "Unavailable", message: "busy" } }], 2000);
    await expect(c.get("/x")).rejects.toMatchObject({ status: 503, code: "Unavailable" });
    expect(sleeps).toEqual([500, 1000]); // 500 + 1000 = 1500 used; next 2000 would pass 2000
    expect(requests).toHaveLength(3);
  });

  it("does not wait for a Retry-After longer than the time left", async () => {
    const { c, sleeps } = timed([{ status: 429, headers: { "retry-after": "120" }, body: { code: "TooMany" } }], 90_000);
    await expect(c.get("/x")).rejects.toMatchObject({ status: 429 });
    expect(sleeps).toEqual([]);
  });

  it("stops retrying network errors at the deadline", async () => {
    const { c, requests } = timed([{ throws: new TypeError("ECONNRESET") }], 1200);
    await expect(c.get("/x")).rejects.toThrow("ECONNRESET");
    expect(requests).toHaveLength(2); // 500 ms wait fits, the 1000 ms one does not
  });
});

describe("LeverClient download limit", () => {
  const dl = (responses: Scripted[], maxDownloadBytes: number) =>
    new LeverClient({ fetch: scriptedFetch(responses).fetch, apiKey: async () => "k", rateLimiter: null, maxDownloadBytes });

  it("refuses a declared Content-Length over the limit without reading the body", async () => {
    const c = dl([{ raw: "x".repeat(10), headers: { "content-length": "5000000" } }], 1_048_576);
    await expect(c.download("/f")).rejects.toThrow(/File is 4\.8 MB, over the 1\.0 MB download limit/);
  });

  it("stops reading a streamed body once it passes the limit", async () => {
    const c = dl([{ raw: "y".repeat(2048), headers: { "content-type": "application/pdf" } }], 1024);
    await expect(c.download("/f")).rejects.toBeInstanceOf(DownloadTooLargeError);
  });

  it("accepts files up to the limit", async () => {
    const c = dl([{ raw: "z".repeat(1024), headers: { "content-type": "text/plain" } }], 1024);
    await expect(c.download("/f")).resolves.toMatchObject({ contentType: "text/plain" });
  });

  it("handles an empty body", async () => {
    const f = (async () => new Response(null, { status: 204 })) as unknown as typeof fetch;
    const c = new LeverClient({ fetch: f, apiKey: async () => "k", rateLimiter: null });
    expect((await c.download("/f")).bytes.length).toBe(0);
  });
});
