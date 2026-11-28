import { handle } from "../src/server";
import { createLimiter } from "../src/limiter";
import type { Deps, Env } from "../src/types";

/** A made-up key for tests. It opens nothing anywhere. */
export const TEST_KEY = "test-key-for-unit-tests";

/** A fixed "now" so made-up data and date maths do not move between runs. */
export const NOW = Date.parse("2026-11-28T03:00:00Z");

export const baseEnv: Env = { SERVER_KEY: TEST_KEY, ENABLE_UP: "1", UP_FAKE: "1", TIMEZONE: "Australia/Melbourne" };

export function makeDeps(over: Partial<Deps> = {}): Deps & { lines: string[] } {
  const lines: string[] = [];
  return {
    fetch: () => Promise.reject(new Error("no network in tests")),
    now: () => NOW,
    upstreamTimeoutMs: 8_000,
    callBudgetMs: 20_000,
    log: (line) => lines.push(line),
    limiter: createLimiter(),
    lines,
    ...over,
  };
}

export interface PostOptions {
  env?: Env;
  deps?: Deps;
  key?: string | null;
  headers?: Record<string, string>;
  path?: string;
}

export function post(body: unknown, options: PostOptions = {}): Promise<Response> {
  const key = options.key === undefined ? TEST_KEY : options.key;
  const request = new Request(`https://server.test${options.path ?? "/mcp"}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(key === null ? {} : { authorization: `Bearer ${key}` }),
      ...options.headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return handle(request, options.env ?? baseEnv, options.deps ?? makeDeps());
}

export interface CallResult {
  isError: boolean;
  /** The text an MCP client would hand to a model. */
  text: string;
  /** The text parsed as JSON, when the call succeeded. */
  data: any;
}

export async function call(name: string, args: Record<string, unknown> = {}, options: PostOptions = {}): Promise<CallResult> {
  const response = await post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, options);
  const reply = (await response.json()) as any;
  if (!reply.result) throw new Error(`no result: ${JSON.stringify(reply.error)}`);
  const text: string = reply.result.content[0].text;
  return { isError: reply.result.isError, text, data: reply.result.isError ? null : JSON.parse(text) };
}
