import type { Tool } from "../types";
import { SERVER_NAME, SERVER_VERSION } from "../version";
import { upMode, upReachable } from "./up/client";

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
    const mode = upMode(ctx.env);
    const up =
      mode === "off"
        ? { state: "off" }
        : { state: mode === "fake" ? "on_with_made_up_data" : "on", bank_reachable: await upReachable(ctx) };
    return {
      ok: true,
      server: SERVER_NAME,
      version: SERVER_VERSION,
      time: new Date(ctx.deps.now()).toISOString(),
      tool_sets: { up },
      ...(typeof args.message === "string" ? { echo: args.message } : {}),
    };
  },
};
