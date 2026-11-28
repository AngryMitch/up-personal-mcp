import { describe, expect, it } from "vitest";
import { handle, MAX_BODY_BYTES } from "../src/server";
import { PROTOCOL_VERSIONS } from "../src/mcp";
import { fetchJsonBounded, UpstreamUnavailable } from "../src/upstream";
import { SERVER_VERSION } from "../src/version";
import { baseEnv, call, makeDeps, post, TEST_KEY } from "./helpers";
import packageJson from "../package.json" with { type: "json" };

const init = (protocolVersion: string) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion, capabilities: {}, clientInfo: { name: "test-client", version: "0" } },
});

describe("the MCP handshake", () => {
  it.each(PROTOCOL_VERSIONS)("answers initialize, initialized, tools/list and tools/call at %s", async (version) => {
    const first = await post(init(version));
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("application/json");
    expect(first.headers.get("mcp-session-id")).toBeNull();
    const hello = (await first.json()) as any;
    expect(hello).toMatchObject({ jsonrpc: "2.0", id: 1, result: { protocolVersion: version, capabilities: { tools: {} } } });
    expect(hello.result.serverInfo.version).toBe(SERVER_VERSION);

    const headers = { "mcp-protocol-version": version };
    const note = await post({ jsonrpc: "2.0", method: "notifications/initialized" }, { headers });
    expect(note.status).toBe(202);
    expect(await note.text()).toBe("");

    const list = (await (await post({ jsonrpc: "2.0", id: 2, method: "tools/list" }, { headers })).json()) as any;
    expect(list.result.tools.map((t: any) => t.name)).toContain("check_connection");

    const reply = await call("check_connection", { message: "hello" }, { headers });
    expect(reply.isError).toBe(false);
    expect(reply.data).toMatchObject({ ok: true, echo: "hello" });
  });

  it("opens the way Ambuity does: 2025-06-18 is answered with 2025-06-18", async () => {
    const hello = (await (await post(init("2025-06-18"))).json()) as any;
    expect(hello.result.protocolVersion).toBe("2025-06-18");
  });

  it("offers a version it speaks when asked for one it does not", async () => {
    const hello = (await (await post(init("1999-01-01"))).json()) as any;
    expect(PROTOCOL_VERSIONS).toContain(hello.result.protocolVersion);
  });

  it("refuses an unknown protocol version header, an unknown method and a batch", async () => {
    expect((await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { headers: { "mcp-protocol-version": "1999-01-01" } })).status).toBe(400);
    const unknown = (await (await post({ jsonrpc: "2.0", id: 1, method: "resources/list" })).json()) as any;
    expect(unknown.error.code).toBe(-32601);
    const batch = (await (await post([{ jsonrpc: "2.0", id: 1, method: "ping" }])).json()) as any;
    expect(batch.error.code).toBe(-32600);
    expect((await post("{not json")).status).toBe(400);
  });

  it("answers ping and an unknown tool", async () => {
    expect(((await (await post({ jsonrpc: "2.0", id: "a", method: "ping" })).json()) as any).result).toEqual({});
    const reply = (await (await post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "delete_everything" } })).json()) as any;
    expect(reply.error.code).toBe(-32602);
  });
});

describe("the key", () => {
  const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };

  it("answers 401 and nothing else to a wrong, missing or malformed key", async () => {
    const wrong = [
      { key: "wrong-key-entirely" },
      { key: TEST_KEY + "x" },
      { key: TEST_KEY.slice(0, -1) },
      { key: null },
      { key: "short" },
      { headers: { authorization: `Basic ${TEST_KEY}` } },
      { headers: { authorization: `Bearer ${TEST_KEY} extra` } },
    ];
    for (const options of wrong) {
      const response = await post(list, options);
      expect(response.status).toBe(401);
      expect(await response.text()).toBe("");
    }
  });

  it("answers 401 on every path and method without the key, except /health", async () => {
    for (const path of ["/", "/mcp", "/anything", "/health/x"]) {
      for (const method of ["GET", "POST", "DELETE"]) {
        const response = await handle(new Request(`https://server.test${path}`, { method }), baseEnv, makeDeps());
        expect(response.status).toBe(401);
      }
    }
    const health = await handle(new Request("https://server.test/health"), baseEnv, makeDeps());
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok", version: SERVER_VERSION });
  });

  it("accepts nothing when no usable key is configured", async () => {
    for (const env of [{}, { SERVER_KEY: "" }, { SERVER_KEY: "short" }, { SERVER_KEY: "has a space in it" }]) {
      expect((await post(list, { env, key: env.SERVER_KEY ?? "" })).status).toBe(401);
      expect((await post(list, { env, key: null })).status).toBe(401);
    }
  });

  it("accepts the next key during a rotation", async () => {
    const env = { ...baseEnv, SERVER_KEY_NEXT: "next-key-for-unit-tests" };
    expect((await post(list, { env })).status).toBe(200);
    expect((await post(list, { env, key: "next-key-for-unit-tests" })).status).toBe(200);
  });

  it("with the key, serves only POST /mcp", async () => {
    const headers = { authorization: `Bearer ${TEST_KEY}` };
    expect((await handle(new Request("https://server.test/mcp", { headers }), baseEnv, makeDeps())).status).toBe(405);
    expect((await post(list, { path: "/other" })).status).toBe(404);
  });
});

describe("the bounds", () => {
  it("refuses a string argument longer than its schema allows", async () => {
    const reply = await call("check_connection", { message: "x".repeat(201) });
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain("too long");
    expect(reply.text).not.toContain("xxxx");
  });

  it("refuses arguments over 16 KiB and bodies over the body limit", async () => {
    const big = await call("check_connection", { message: "x".repeat(17 * 1024) });
    expect(big.isError).toBe(true);
    expect(big.text).toContain("too large");
    const huge = await post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "check_connection", arguments: { message: "x".repeat(MAX_BODY_BYTES) } } });
    expect(huge.status).toBe(413);
  });

  it("refuses unknown and wrongly typed arguments", async () => {
    expect((await call("check_connection", { url: "https://example.com" })).text).toContain("Unknown argument");
    expect((await call("check_connection", { message: 5 })).text).toContain("must be a string");
  });

  it("brakes one address before the key is looked at, right key or wrong", async () => {
    const counts = new Map<string, number>();
    const keys: string[] = [];
    const ADDRESS_LIMITER = {
      limit: async ({ key }: { key: string }) => {
        keys.push(key);
        counts.set(key, (counts.get(key) ?? 0) + 1);
        return { success: counts.get(key)! <= 3 };
      },
    };
    const env = { ...baseEnv, ADDRESS_LIMITER };
    const from = (address: string) => ({ "cf-connecting-ip": address });
    const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) statuses.push((await post(ping, { env, key: "wrong-key-entirely", headers: from("203.0.113.7") })).status);
    const blocked = await post(ping, { env, headers: from("203.0.113.7") });
    expect([...statuses, blocked.status]).toEqual([401, 401, 401, 429]);
    expect(await blocked.text()).toBe("");
    // Another address is not affected, and the limiter only ever sees the address.
    expect((await post(ping, { env, headers: from("198.51.100.9") })).status).toBe(200);
    expect(new Set(keys)).toEqual(new Set(["203.0.113.7", "198.51.100.9"]));
    // /health is not counted.
    expect((await handle(new Request("https://server.test/health", { headers: from("203.0.113.7") }), env, makeDeps())).status).toBe(200);
  });

  it("still checks the key when the limiter itself fails", async () => {
    const env = { ...baseEnv, ADDRESS_LIMITER: { limit: () => Promise.reject(new Error("down")) } };
    expect((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { env })).status).toBe(200);
    expect((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { env, key: "wrong-key-entirely" })).status).toBe(401);
  });

  it("caps calls per minute", async () => {
    const deps = makeDeps();
    const env = { ...baseEnv, RATE_LIMIT_PER_MINUTE: "3" };
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await post({ jsonrpc: "2.0", id: i, method: "ping" }, { env, deps })).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
  });

  it("cuts a slow upstream at the bound", async () => {
    let aborted = false;
    const never = (_url: string, init?: RequestInit) =>
      new Promise<Response>(() => {
        init?.signal?.addEventListener("abort", () => (aborted = true));
      });
    const deps = makeDeps({ fetch: never, now: () => Date.now(), upstreamTimeoutMs: 50 });
    const started = Date.now();
    await expect(fetchJsonBounded({ env: baseEnv, deps, deadline: Date.now() + 20_000 }, "https://upstream.test/", {})).rejects.toBeInstanceOf(
      UpstreamUnavailable,
    );
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(aborted).toBe(true);
  });

  it("does not start an upstream request once the call's budget is spent", async () => {
    let called = false;
    const deps = makeDeps({
      fetch: async () => {
        called = true;
        return new Response("{}");
      },
    });
    await expect(fetchJsonBounded({ env: baseEnv, deps, deadline: deps.now() - 1 }, "https://upstream.test/", {})).rejects.toBeInstanceOf(
      UpstreamUnavailable,
    );
    expect(called).toBe(false);
  });
});

describe("the log", () => {
  it("holds the time, the tool, the outcome and the duration, and nothing else", async () => {
    const deps = makeDeps();
    await call("check_connection", { message: "a-private-thing" }, { deps });
    await call("check_connection", { message: 5 }, { deps });
    expect(deps.lines).toHaveLength(2);
    for (const line of deps.lines) {
      expect(Object.keys(JSON.parse(line)).sort()).toEqual(["ms", "outcome", "time", "tool"]);
      expect(line).not.toContain("a-private-thing");
    }
    expect(JSON.parse(deps.lines[0]!)).toMatchObject({ tool: "check_connection", outcome: "ok" });
    expect(JSON.parse(deps.lines[1]!)).toMatchObject({ tool: "check_connection", outcome: "refused" });
  });
});

describe("the version", () => {
  it("is the same in the code and in package.json", () => {
    expect(packageJson.version).toBe(SERVER_VERSION);
  });
});
