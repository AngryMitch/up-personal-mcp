import type { Ctx } from "./types";

/** The upstream did not answer within the bound, or could not be reached. */
export class UpstreamUnavailable extends Error {}

export interface UpstreamAnswer {
  status: number;
  /** The parsed JSON body, or null when there was none or it was not JSON. */
  body: unknown;
}

const MAX_UPSTREAM_CHARS = 2 * 1024 * 1024;

/**
 * One upstream request, cut at the bound. The bound is the smaller of the
 * per-request timeout and what is left of the whole call's budget, and it
 * covers reading the body too. The request is aborted when the bound passes,
 * and the wait ends then even if the fetch ignores the abort.
 */
export async function fetchJsonBounded(ctx: Ctx, url: string, headers: Record<string, string>): Promise<UpstreamAnswer> {
  const ms = Math.min(ctx.deps.upstreamTimeoutMs, ctx.deadline - ctx.deps.now());
  if (ms <= 0) throw new UpstreamUnavailable();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new UpstreamUnavailable());
    }, ms);
  });
  const answer = (async (): Promise<UpstreamAnswer> => {
    const response = await ctx.deps.fetch(url, { method: "GET", headers, signal: controller.signal, redirect: "error" });
    const text = await response.text();
    if (text.length > MAX_UPSTREAM_CHARS) throw new UpstreamUnavailable();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { status: response.status, body };
  })();
  // If the cut wins, the losing promise must not surface as unhandled.
  answer.catch(() => {});
  try {
    return await Promise.race([answer, cut]);
  } catch (error) {
    // Whatever went wrong (cut, DNS, reset), say only that it was unavailable.
    throw error instanceof UpstreamUnavailable ? error : new UpstreamUnavailable();
  } finally {
    clearTimeout(timer);
  }
}
