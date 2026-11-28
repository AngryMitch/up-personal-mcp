import type { Args, Ctx, Tool } from "./types";
import { ToolError } from "./types";
import { validateArgs } from "./validate";
import { SERVER_NAME, SERVER_VERSION } from "./version";

/** The protocol versions this server answers, newest first. */
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_VERSION = "2025-06-18";

/** A call's arguments may be at most this many bytes as JSON. */
export const MAX_ARGUMENT_BYTES = 16 * 1024;
/** An answer is kept under this many characters, below the 16,000 a model reads. */
export const MAX_ANSWER_CHARS = 15_000;

type Id = string | number;
type Reply =
  | { jsonrpc: "2.0"; id: Id | null; result: unknown }
  | { jsonrpc: "2.0"; id: Id | null; error: { code: number; message: string } };

const fail = (id: Id | null, code: number, message: string): Reply => ({ jsonrpc: "2.0", id, error: { code, message } });
const ok = (id: Id, result: unknown): Reply => ({ jsonrpc: "2.0", id, result });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Answers one JSON-RPC message. Returns null for a notification, which gets no
 * reply. Only the methods an MCP client needs for tools are served, plus ping.
 */
export async function handleRpc(message: unknown, tools: Tool[], ctx: Ctx): Promise<Reply | null> {
  if (!isObject(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return fail(null, -32600, "Not a JSON-RPC 2.0 request.");
  }
  if (!("id" in message)) return null;
  const id = message.id;
  if (typeof id !== "string" && typeof id !== "number") return fail(null, -32600, "The request id must be a string or a number.");
  const params = isObject(message.params) ? message.params : {};

  switch (message.method) {
    case "initialize": {
      const asked = params.protocolVersion;
      const version = typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked) ? asked : DEFAULT_VERSION;
      return ok(id, {
        protocolVersion: version,
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      });
    }
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, {
        tools: tools.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: { readOnlyHint: true },
        })),
      });
    case "tools/call":
      return callTool(id, params, tools, ctx);
    default:
      return fail(id, -32601, "Method not found.");
  }
}

async function callTool(id: Id, params: Record<string, unknown>, tools: Tool[], ctx: Ctx): Promise<Reply> {
  const started = ctx.deps.now();
  const tool = tools.find((t) => t.name === params.name);
  // The log line holds the time, the tool, the outcome and the duration.
  // Nothing of the arguments or the answer is ever written.
  const log = (outcome: "ok" | "refused" | "failed") =>
    ctx.deps.log(
      JSON.stringify({
        time: new Date(started).toISOString(),
        tool: tool?.name ?? "unknown",
        outcome,
        ms: ctx.deps.now() - started,
      }),
    );
  const refuse = (text: string): Reply => {
    log("refused");
    return ok(id, { content: [{ type: "text", text }], isError: true });
  };

  if (!tool) {
    log("refused");
    return fail(id, -32602, "Unknown tool.");
  }
  const args = params.arguments ?? {};
  if (!isObject(args)) return refuse("Arguments must be an object.");
  if (new TextEncoder().encode(JSON.stringify(args)).length > MAX_ARGUMENT_BYTES) {
    return refuse("Arguments are too large (at most 16 KiB).");
  }
  const problem = validateArgs(tool.inputSchema, args as Args);
  if (problem) return refuse(problem);

  try {
    const text = JSON.stringify(await tool.run(args as Args, ctx));
    if (text.length > MAX_ANSWER_CHARS) return refuse("The answer was too large. Ask for a shorter date range or fewer rows.");
    log("ok");
    return ok(id, { content: [{ type: "text", text }], isError: false });
  } catch (error) {
    // Only a ToolError's message is shown. Anything else could carry upstream
    // detail, so it is replaced and never logged.
    const known = error instanceof ToolError;
    log(known ? "refused" : "failed");
    const text = known ? error.message : "Something went wrong inside the server. Try again.";
    return ok(id, { content: [{ type: "text", text }], isError: true });
  }
}
