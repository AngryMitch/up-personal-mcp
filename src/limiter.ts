import type { Limiter } from "./types";

/**
 * A per-minute cap held in memory. A Worker may run as several instances, each
 * with its own count, so this is a brake and not an exact limit.
 */
export function createLimiter(): Limiter {
  let minute = -1;
  let used = 0;
  return {
    take(nowMs, perMinute) {
      const current = Math.floor(nowMs / 60_000);
      if (current !== minute) {
        minute = current;
        used = 0;
      }
      if (used >= perMinute) return false;
      used++;
      return true;
    },
  };
}
