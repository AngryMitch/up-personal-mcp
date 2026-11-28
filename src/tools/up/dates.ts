import type { Ctx } from "../../types";
import { ToolError } from "../../types";

export const DAY_MS = 86_400_000;
const DEFAULT_ZONE = "Australia/Melbourne";
export const DATE_PATTERN = "^\\d{4}-\\d{2}-\\d{2}$";

/** The configured time zone, or the default when it is missing or unknown. */
export function zoneOf(ctx: Ctx): string {
  const zone = ctx.env.TIMEZONE;
  if (!zone) return DEFAULT_ZONE;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: zone });
    return zone;
  } catch {
    return DEFAULT_ZONE;
  }
}

function parts(ms: number, zone: string): Record<string, number> {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const out: Record<string, number> = {};
  for (const part of formatter.formatToParts(new Date(ms))) {
    if (part.type !== "literal") out[part.type] = Number(part.value);
  }
  return out;
}

/** The calendar day (YYYY-MM-DD) that an instant falls on in the zone. */
export function localDate(ms: number, zone: string): string {
  const p = parts(ms, zone);
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** How far the zone's clock is ahead of UTC at an instant, in ms. */
function offsetMs(ms: number, zone: string): number {
  const p = parts(ms, zone);
  const asUtc = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** The instant a calendar day begins in the zone. */
export function startOfDay(date: string, zone: string): number {
  const wall = Date.parse(`${date}T00:00:00Z`);
  // Two passes settle the offset on days when daylight saving changes.
  const first = wall - offsetMs(wall, zone);
  return wall - offsetMs(first, zone);
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from one calendar day to another. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

function isRealDate(date: string): boolean {
  const ms = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date;
}

export interface Range {
  /** First day, inclusive. */
  from: string;
  /** Last day, inclusive. */
  to: string;
  days: number;
  zone: string;
  /** The instant the first day begins. */
  sinceMs: number;
  /** The instant after the last day ends. */
  untilMs: number;
}

export const MAX_RANGE_DAYS = 366;

/**
 * Turns optional "from" and "to" days into a range. With neither, it is the
 * last 31 days ending today. A range is at most 366 days.
 */
export function resolveRange(from: unknown, to: unknown, ctx: Ctx, defaultDays = 31): Range {
  const zone = zoneOf(ctx);
  const today = localDate(ctx.deps.now(), zone);
  const last = typeof to === "string" ? to : today;
  if (!isRealDate(last)) throw new ToolError('"to" is not a real date. Use YYYY-MM-DD.');
  const first = typeof from === "string" ? from : addDays(last, -(defaultDays - 1));
  if (!isRealDate(first)) throw new ToolError('"from" is not a real date. Use YYYY-MM-DD.');
  const days = daysBetween(first, last) + 1;
  if (days < 1) throw new ToolError('"from" must not be after "to".');
  if (days > MAX_RANGE_DAYS) throw new ToolError(`The date range is too long: at most ${MAX_RANGE_DAYS} days.`);
  return { from: first, to: last, days, zone, sinceMs: startOfDay(first, zone), untilMs: startOfDay(addDays(last, 1), zone) };
}
