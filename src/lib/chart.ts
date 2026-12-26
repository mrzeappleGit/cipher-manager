// The days of a street and the hours of a day.

import { tokenTotal, type TokenTotals } from "../types";
import { daysUntil } from "./deck";

/** The last `n` days as "2026-12-21" keys, today last.
 * shortcut: the backend files tokens under the UTC day, which can differ from the local one.
 * Fix it in parse.rs and the ledger together if that starts to matter. */
export function lastDays(n: number, now = new Date()): string[] {
  return Array.from({ length: n }, (_, k) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (n - 1 - k));
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
}

/** The tokens of each of the last `n` days, today last. What is filed under a later UTC day (see lastDays) is still today's. */
export function tokensPerDay(days: readonly { day: string; tokens: TokenTotals }[], n: number, now = new Date()): { keys: string[]; tokens: number[] } {
  const keys = lastDays(n, now);
  const today = keys[n - 1];
  const byDay = new Map(days.map((d) => [d.day, tokenTotal(d.tokens)]));
  const tokens = keys.map((k) => byDay.get(k) ?? 0);
  for (const [day, t] of byDay) if (day > today) tokens[n - 1] += t;
  return { keys, tokens };
}

export interface Span {
  /** Hours since midnight, as a decimal: 9.25 is 9:15. */
  start: number;
  end: number;
}

/** Hours by the clock since midnight of `day`, so a meeting that runs past midnight ends after 24. */
export const hourOf = (t: Date, day: Date) => daysUntil(t, day) * 24 + t.getHours() + t.getMinutes() / 60;

/** Overlapping or touching spans as one stretch of booked time. */
export function mergeSpans(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}

/** 8 AM to 6 PM, stretched to whole hours that include every meeting and the current time. */
export function dayRange(spans: Span[], now?: number): [number, number] {
  const from = Math.min(8, ...spans.map((s) => Math.floor(s.start)), now === undefined ? 8 : Math.floor(now));
  const to = Math.max(18, ...spans.map((s) => Math.ceil(s.end)), now === undefined ? 18 : Math.ceil(now));
  return [Math.max(0, from), Math.min(24, Math.max(to, from + 1))];
}
