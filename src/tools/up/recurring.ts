import { DAY_MS, localDate } from "./dates";
import { formatCents } from "./view";

export interface Charge {
  /** The bank's description of who was paid. */
  description: string;
  createdMs: number;
  /** A positive number of cents. */
  cents: number;
  category: string | null;
}

export interface Recurring {
  description_from_bank: string;
  category: string | null;
  cadence: string;
  every_days: number;
  usual_amount: string;
  amount_varies: boolean;
  times_seen: number;
  last_date: string;
  next_expected_date: string;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

function cadenceName(days: number): string {
  if (days >= 6 && days <= 8) return "weekly";
  if (days >= 13 && days <= 15) return "fortnightly";
  if (days >= 27 && days <= 32) return "monthly";
  if (days >= 85 && days <= 95) return "quarterly";
  return `every ${days} days`;
}

/**
 * Finds charges that repeat: the same description at least three times, at a
 * steady interval of five days or more, and still going (the next one is not
 * long overdue). Everyday shopping at one place is left out because its
 * intervals are not steady.
 */
export function findRecurring(charges: Charge[], nowMs: number, zone: string): Recurring[] {
  const groups = new Map<string, Charge[]>();
  for (const charge of charges) {
    const key = charge.description.toLowerCase();
    const group = groups.get(key);
    if (group) group.push(charge);
    else groups.set(key, [charge]);
  }

  const found: Recurring[] = [];
  for (const group of groups.values()) {
    if (group.length < 3) continue;
    group.sort((a, b) => a.createdMs - b.createdMs);
    const gaps: number[] = [];
    for (let i = 1; i < group.length; i++) gaps.push(Math.round((group[i]!.createdMs - group[i - 1]!.createdMs) / DAY_MS));
    const every = median(gaps);
    if (every < 5) continue;
    const slack = Math.max(3, Math.round(every * 0.2));
    if (gaps.some((gap) => Math.abs(gap - every) > slack)) continue;
    const last = group[group.length - 1]!;
    if (nowMs - last.createdMs > (every + slack) * DAY_MS + every * DAY_MS * 0.5) continue;

    const amounts = group.map((c) => c.cents);
    found.push({
      description_from_bank: last.description,
      category: last.category,
      cadence: cadenceName(every),
      every_days: every,
      usual_amount: formatCents(median(amounts)),
      amount_varies: amounts.some((a) => a !== amounts[0]),
      times_seen: group.length,
      last_date: localDate(last.createdMs, zone),
      next_expected_date: localDate(last.createdMs + every * DAY_MS, zone),
    });
  }
  return found.sort((a, b) => (a.next_expected_date < b.next_expected_date ? -1 : a.next_expected_date > b.next_expected_date ? 1 : 0));
}
