import type { Env, Tool } from "../types";
import { checkConnection } from "./core";

/**
 * The tools this server offers, given what is switched on. An MCP client's
 * limit is on the whole list across every tool set: stay well under 50.
 */
export function toolsFor(_env: Env): Tool[] {
  return [checkConnection];
}
