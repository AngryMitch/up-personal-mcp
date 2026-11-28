import type { Env, Tool } from "../types";
import { checkConnection } from "./core";
import { upMode } from "./up/client";
import { upTools } from "./up/tools";

/**
 * The tools this server offers, given what is switched on. An MCP client's
 * limit is on the whole list across every tool set: stay well under 50.
 */
export function toolsFor(env: Env): Tool[] {
  // A tool set that is off registers no tools.
  return [checkConnection, ...(upMode(env) === "off" ? [] : upTools)];
}
