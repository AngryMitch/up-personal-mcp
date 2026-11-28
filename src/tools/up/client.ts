import type { Ctx, Env } from "../../types";
import { ToolError } from "../../types";
import { fetchJsonBounded, UpstreamUnavailable } from "../../upstream";
import { FAKE_TOKEN, fakeUpFetch } from "./fake";
import type { UpList } from "./types";

/** Up's API. The token is only ever sent to an address that starts with this. */
export const UP_BASE = "https://api.up.com.au/api/v1";

/** Up allows at most 100 records a page. */
export const UP_MAX_PAGE = 100;

/**
 * Upstream requests one tool call may make. A Worker on the free plan may
 * make 50 subrequests a request; this stays under it.
 */
export const MAX_UPSTREAM_REQUESTS = 40;

/** Below this much of the call's budget, no further page is started. */
const MIN_MS_FOR_ANOTHER_PAGE = 2_000;

export type UpMode = "off" | "fake" | "on";

export function upMode(env: Env): UpMode {
  if (env.ENABLE_UP !== "1") return "off";
  return env.UP_FAKE === "1" ? "fake" : "on";
}

/** How a scan over pages ended. */
export type ScanEnd = "end" | "stopped" | "capped";

/** A reader of Up's API for one tool call. It only ever sends GET. */
export class Up {
  private requests = 0;
  private readonly token: string;
  private readonly ctx: Ctx;

  constructor(ctx: Ctx) {
    const mode = upMode(ctx.env);
    if (mode === "fake") {
      // Made-up data from inside the Worker. The bank is never contacted.
      this.token = FAKE_TOKEN;
      this.ctx = { ...ctx, deps: { ...ctx.deps, fetch: fakeUpFetch(ctx.deps.now) } };
      return;
    }
    if (mode === "off" || !ctx.env.UP_TOKEN) {
      throw new ToolError("Up is not set up on this server yet: its owner needs to set the UP_TOKEN secret.");
    }
    this.token = ctx.env.UP_TOKEN;
    this.ctx = ctx;
  }

  /** GET one path under the API, or one "next" link the API itself returned. */
  async get(pathOrLink: string, query: Record<string, string> = {}): Promise<unknown> {
    let url: string;
    if (pathOrLink.startsWith("/")) {
      const search = new URLSearchParams(query).toString();
      url = UP_BASE + pathOrLink + (search ? `?${search}` : "");
    } else {
      url = pathOrLink;
    }
    // The token never goes anywhere but Up's API, whatever a response says.
    if (!url.startsWith(`${UP_BASE}/`)) throw new ToolError("Up answered with an unexpected link.");
    if (this.requests >= MAX_UPSTREAM_REQUESTS) throw new ToolError("That needs too many requests to Up. Ask for a shorter date range.");
    this.requests++;

    let answer;
    try {
      answer = await fetchJsonBounded(this.ctx, url, { authorization: `Bearer ${this.token}`, accept: "application/json" });
    } catch (error) {
      if (error instanceof UpstreamUnavailable) throw new ToolError("Up did not answer in time. Try again in a minute.");
      throw error;
    }
    // Up's own error body is never passed on.
    switch (answer.status) {
      case 200:
        if (answer.body === null) throw new ToolError("Up answered in a way this server did not understand.");
        return answer.body;
      case 401:
        throw new ToolError("Up refused this server's token. Its owner needs to set a new UP_TOKEN secret.");
      case 404:
        throw new NotFound();
      case 429:
        throw new ToolError("Up is limiting requests right now. Try again in a minute.");
      default:
        throw new ToolError(
          answer.status >= 500 ? "Up is having trouble right now. Try again in a few minutes." : `Up refused the request (status ${answer.status}).`,
        );
    }
  }

  /** Every record of a short list, following "next" links. */
  async all<T>(path: string, query: Record<string, string> = {}): Promise<T[]> {
    const rows: T[] = [];
    const end = await this.scan<T>(path, query, (row) => {
      rows.push(row);
      return true;
    });
    if (end !== "end") throw new ToolError("Up has more records than this server reads in one call.");
    return rows;
  }

  /**
   * Walks a paged list, newest first, handing each record to `visit` until it
   * returns false ("stopped"), the list ends ("end"), or the call's request or
   * time budget runs low ("capped").
   */
  async scan<T>(path: string, query: Record<string, string>, visit: (row: T) => boolean): Promise<ScanEnd> {
    let next: string | null = path;
    let first = true;
    while (next !== null) {
      if (!first && (this.requests >= MAX_UPSTREAM_REQUESTS || this.ctx.deadline - this.ctx.deps.now() < MIN_MS_FOR_ANOTHER_PAGE)) {
        return "capped";
      }
      const page = (await this.get(next, first ? query : {})) as UpList<T>;
      first = false;
      if (!Array.isArray(page.data)) throw new ToolError("Up answered in a way this server did not understand.");
      for (const row of page.data) {
        if (!visit(row)) return "stopped";
      }
      next = page.links?.next ?? null;
    }
    return "end";
  }
}

/** Up has no record with that id. */
export class NotFound extends ToolError {
  constructor() {
    super("Up has no such record.");
  }
}

/** True when Up answers a ping with this server's token. Never throws. */
export async function upReachable(ctx: Ctx): Promise<boolean> {
  try {
    await new Up(ctx).get("/util/ping");
    return true;
  } catch {
    return false;
  }
}
