import { keyAccepted } from "./auth";
import { createLimiter } from "./limiter";
import { handleRpc, PROTOCOL_VERSIONS } from "./mcp";
import { toolsFor } from "./tools";
import type { Deps, Env } from "./types";
import { SERVER_VERSION } from "./version";

/** A request body may be at most this many bytes (arguments are capped at 16 KiB). */
export const MAX_BODY_BYTES = 32 * 1024;

const JSON_HEADERS = { "content-type": "application/json", "cache-control": "no-store" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
const rpcError = (status: number, code: number, message: string) =>
  json({ jsonrpc: "2.0", id: null, error: { code, message } }, status);

export const defaultDeps: Deps = {
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now(),
  upstreamTimeoutMs: 8_000,
  callBudgetMs: 20_000,
  log: (line) => console.log(line),
  limiter: createLimiter(),
};

export async function handle(request: Request, env: Env, deps: Deps = defaultDeps): Promise<Response> {
  const url = new URL(request.url);

  // The only thing answered without the key.
  if (url.pathname === "/health" && request.method === "GET") return json({ status: "ok", version: SERVER_VERSION });

  // A brake on guessing the key: each caller address gets so many requests a
  // minute, right or wrong, counted by Cloudflare before the key is looked at.
  if (env.ADDRESS_LIMITER) {
    let allowed = true;
    try {
      allowed = (await env.ADDRESS_LIMITER.limit({ key: request.headers.get("cf-connecting-ip") ?? "unknown" })).success;
    } catch {
      // If the limiter itself fails, carry on: the key check below still holds.
    }
    if (!allowed) return new Response(null, { status: 429, headers: { "retry-after": "60", "cache-control": "no-store" } });
  }

  // Everything else answers 401 and nothing more until the key is right.
  if (!(await keyAccepted(request.headers.get("authorization"), env))) {
    return new Response(null, { status: 401, headers: { "www-authenticate": "Bearer", "cache-control": "no-store" } });
  }
  if (url.pathname !== "/mcp") return new Response(null, { status: 404 });
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });

  const perMinute = clamp(Number(env.RATE_LIMIT_PER_MINUTE ?? "60"), 1, 600, 60);
  if (!deps.limiter.take(deps.now(), perMinute)) return rpcError(429, -32000, "Too many calls this minute. Try again in a minute.");

  const wanted = request.headers.get("mcp-protocol-version");
  if (wanted !== null && !PROTOCOL_VERSIONS.includes(wanted)) return rpcError(400, -32600, "Unsupported MCP protocol version.");

  const body = await readBounded(request, MAX_BODY_BYTES);
  if (body === null) return rpcError(413, -32600, "The request is too large.");
  let message: unknown;
  try {
    message = JSON.parse(body);
  } catch {
    return rpcError(400, -32700, "The request is not valid JSON.");
  }

  const reply = await handleRpc(message, toolsFor(env), { env, deps, deadline: deps.now() + deps.callBudgetMs });
  // A notification gets no body. No session id is set: every request stands alone.
  return reply === null ? new Response(null, { status: 202 }) : json(reply);
}

function clamp(n: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fallback;
}

/** Reads the body as text, or returns null as soon as it passes the limit. */
async function readBounded(request: Request, max: number): Promise<string | null> {
  if (Number(request.headers.get("content-length") ?? "0") > max) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}
