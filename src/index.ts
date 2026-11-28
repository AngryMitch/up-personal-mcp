// The Worker's entry. A Worker's entry module may export only its handlers, so
// everything else lives in server.ts.
import { handle } from "./server";
import type { Env } from "./types";

export default {
  fetch: (request: Request, env: Env) => handle(request, env),
};
