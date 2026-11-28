import type { Tool } from "../types";
import { SERVER_NAME, SERVER_VERSION } from "../version";

/**
 * The one tool that is always there: it proves the connection works and says
 * which tool sets are switched on.
 */
export const checkConnection: Tool = {
  name: "check_connection",
  description:
    "Checks that this server is reachable and says which tool sets are switched on. Optionally echoes a short message back. Reads only.",
  inputSchema: {
    type: "object",
    properties: {
      message: { type: "string", description: "Optional short text to echo back.", maxLength: 200 },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    return {
      ok: true,
      server: SERVER_NAME,
      version: SERVER_VERSION,
      time: new Date(ctx.deps.now()).toISOString(),
      tool_sets: { up: { state: "off" } },
      ...(typeof args.message === "string" ? { echo: args.message } : {}),
    };
  },
};
