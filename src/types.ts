/** What the Worker reads from its environment. Secrets are never logged or returned. */
export interface Env {
  /** Secret: the key an MCP client presents as a Bearer token. */
  SERVER_KEY?: string;
  /** Secret, optional: a second key accepted while rotating. */
  SERVER_KEY_NEXT?: string;
  /** Secret: the Up personal access token. */
  UP_TOKEN?: string;
  /** "1" registers the Up tools. */
  ENABLE_UP?: string;
  /** "1" answers the Up tools from made-up data. Local development only. */
  UP_FAKE?: string;
  /** IANA time zone for dates. */
  TIMEZONE?: string;
  RATE_LIMIT_PER_MINUTE?: string;
  /**
   * Cloudflare's rate limiting binding, counted per caller address before the
   * key is checked. Optional: without it that brake is simply absent.
   */
  ADDRESS_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
}

/** Everything the code takes from outside, so tests can replace it. */
export interface Deps {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  now: () => number;
  /** One upstream request is cut after this long. */
  upstreamTimeoutMs: number;
  /** A whole tool call stops starting new upstream requests after this long. */
  callBudgetMs: number;
  log: (line: string) => void;
  limiter: Limiter;
}

export interface Limiter {
  /** True when one more call is allowed in the current minute. */
  take(nowMs: number, perMinute: number): boolean;
}

export interface Ctx {
  env: Env;
  deps: Deps;
  /** Epoch ms after which no new upstream request starts. */
  deadline: number;
}

export type Prop =
  | { type: "string"; description: string; maxLength: number; minLength?: number; pattern?: string; enum?: string[] }
  | { type: "integer"; description: string; minimum: number; maximum: number }
  | { type: "boolean"; description: string };

export interface InputSchema {
  type: "object";
  properties: Record<string, Prop>;
  required?: string[];
  additionalProperties: false;
}

export type Args = Record<string, unknown>;

export interface Tool {
  name: string;
  description: string;
  inputSchema: InputSchema;
  run(args: Args, ctx: Ctx): Promise<unknown>;
}

/** An error whose message is safe and useful to show to the caller. */
export class ToolError extends Error {}
