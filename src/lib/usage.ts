// The maths of the Usage page: a tower for every day, a block for every week. How they look is in components/charts.tsx.

import { tokenTotal, type DayUsage } from "../types";
import { box, measure } from "./city";
import { lastDays } from "./chart";
import { formatCompact } from "./format";

export interface Day {
  key: string;
  tokens: number;
  messages: number;
}

/** The last `n` days, today last. What is filed under a later UTC day (see lastDays) is still today's. */
export function dayTotals(days: DayUsage[], n: number, now: Date): Day[] {
  const keys = lastDays(n, now);
  const today = keys[n - 1];
  const byKey = new Map(keys.map((key) => [key, { key, tokens: 0, messages: 0 }]));
  for (const d of days) {
    const day = byKey.get(d.day > today && /^\d/.test(d.day) ? today : d.day);
    if (!day) continue;
    day.tokens += tokenTotal(d.tokens);
    day.messages += d.messageCount;
  }
  return [...byKey.values()];
}

/** Whole weeks from Sunday on. The last one ends today. */
export function weeksUntil(days: DayUsage[], count: number, now: Date): Day[][] {
  const all = dayTotals(days, (count - 1) * 7 + now.getDay() + 1, now);
  return Array.from({ length: count }, (_, i) => all.slice(i * 7, i * 7 + 7));
}

/** How many of those weeks reach back to the first day with anything in it. */
export function weeksSince(days: DayUsage[], now: Date): number {
  const first = days.reduce((min, d) => (/^\d/.test(d.day) && d.day < min ? d.day : min), lastDays(1, now)[0]);
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(1, Math.ceil(((today - Date.parse(first)) / 864e5 - now.getDay()) / 7) + 1);
}

/** Two windows a floor. */
const FLOORS = 26;

/** What one lit window counts: 1, 2 or 5 times a power of ten, the smallest that keeps the highest day within 26 floors. */
export function windowUnit(most: number): number {
  for (let ten = 1; ; ten *= 10) for (const k of [1, 2, 5]) if (Math.round(most / (k * ten)) <= 2 * FLOORS) return k * ten;
}
/** A day with anything in it has at least one. */
export const windowsOf = (tokens: number, unit: number) => (tokens > 0 ? Math.max(1, Math.round(tokens / unit)) : 0);

/** 100K, 2M: a round number without its ".0". */
export const round = (n: number) => formatCompact(n).replace(".0", "");

/** What the figures over a drawing count, and how each is written. `tight` leaves the tenths out where they aren't needed. */
export function figures(most: number, tight = false): { word: string; say: (tokens: number) => string } {
  const [unit, word] = most >= 1e9 ? [1e9, "billions"] : most >= 1e6 ? [1e6, "millions"] : most >= 1e3 ? [1e3, "thousands"] : [1, ""];
  const tenths = !tight && most / unit < 99.95;
  return {
    word,
    say: (tokens) => {
      const v = tokens / unit;
      if (unit === 1 || v === 0) return `${tokens}`;
      return v < 0.05 ? "<0.1" : v < 9.95 || tenths ? v.toFixed(1) : `${Math.round(v)}`;
    },
  };
}

/** The roofs, 45 wide, one floor is 18: the outline, what stands on it, and how far that reaches over the roof. */
type Roof = [outline: string, kit?: string, over?: number];
const HALF: Roof[] = [
  ["M0 18L18 0H45"],
  ["M0 18H14L22 10V0H45"],
  ["M0 18H22V0H45", "M4 18V11M10 18V11M16 18V11M2 11H22"],
  ["M0 18H22V0H45", "M9 18V1M3 4H15M6 9H12"],
  ["M0 18H22V0H45", "M8 18V13M14 18V13M6 13H16V7H6ZM4.5 7L11 2L17.5 7Z"],
];
const FULL: Roof[] = [
  ["M0 9L9 0H45"],
  ["M0 6L6 0H39L45 6"],
  ["M0 0L8 -8H22.5V0L30.5 -8H45", "", 8],
  ["M0 0H45"],
  ["M0 0H11V-8H29L34 -3V0H45", "", 8],
  ["M0 0H45", "M4 0V-7M13.25 0V-7M22.5 0V-7M31.75 0V-7M41 0V-7M2 -7H43", 7],
];
const DOORS = ["M8 0V-14H18V0M23 0V-14H37V0M23 -9H37M23 -5H37", "M7 0V-15H38V0M7 -10H38M7 -5H38", "M17 0V-16H28V0M22.5 -16V0", "M7 0V-13H26V0M7 -8H26M31 0V-13H39V0"];
const LINE = 4; // between two tens of windows

export interface Tower {
  x: number;
  windows: number;
  /** The highest wall, and the lower one where half a floor is left over. */
  top: number;
  low: number;
  /** Where its number stands over the street. */
  label: number;
  roof: Roof;
  door: string;
  face: number;
  flip: boolean;
  /** Paths in pixels, the street is y = 0. */
  lit: string;
  blinds: string;
  bars: string;
  lines: string;
}
export interface TokenStreet {
  unit: number;
  lot: number;
  /** One floor, in pixels. */
  floor: number;
  /** From the street to over the highest number. */
  height: number;
  towers: Tower[];
}

/** One tower for each day, weeks with a gap between them. `high` is the room for the highest one. */
export function tokenStreet(days: Day[], texts: string[], width: number, high: number): TokenStreet {
  const weeks = days.length / 7;
  const lot = Math.floor(width / (days.length + (weeks - 1) * 0.62));
  const side = weeks > 1 ? Math.floor((width - days.length * lot) / (weeks - 1)) : 0;
  const most = Math.max(0, ...days.map((d) => d.tokens));
  const unit = windowUnit(most);
  const rows = Math.ceil(windowsOf(most, unit) / 2);
  const breaks = (r: number) => Math.floor(r / 5) * LINE;
  const floor = Math.max(7, Math.min(18 * Math.max(1, lot / 45), Math.floor((high - 7 - breaks(rows - 1)) / (rows + 7 / 6))));
  const [door, pane] = [Math.round(floor * 1.5), Math.round((floor * 2) / 3)];
  const [edge, wide] = [Math.round((7 * lot) / 45), Math.round((13 * lot) / 45)];
  const foot = (r: number) => door + r * floor + breaks(r);

  const towers = days.map((d, i): Tower => {
    const n = windowsOf(d.tokens, unit);
    const seed = Date.parse(d.key) / 864e5; // a day keeps its face
    const odd = n % 2 === 1;
    const roof = odd ? HALF[(seed * 3) % 5] : FULL[(seed * 5) % 6];
    const top = n ? foot(Math.ceil(n / 2) - 1) + pane + 7 : 0;
    const low = n ? top - floor : 0;
    // The last window of an odd number stands under the higher half of the roof.
    const at = Array.from({ length: n }, (_, k) => [(odd && k === n - 1) || k % 2 ? lot - edge - wide : edge, -foot(Math.floor(k / 2)) - pane]);
    return {
      x: i * lot + Math.floor(i / 7) * side,
      windows: n, top, low, roof,
      label: top + ((roof[2] ?? 0) * floor) / 18 + (n ? 8 : 18),
      door: DOORS[(seed * 3) % 4],
      face: seed % 4,
      flip: seed % 2 === 1,
      lit: at.map(([x, y]) => box(x, y, wide, pane)).join(""),
      blinds: at.filter((_, k) => (k * 7 + seed) % 5 === 1).map(([x, y], k) => box(x, y, wide, Math.round((pane * [3, 5, 4][k % 3]) / 12))).join(""),
      bars: pane < 8 ? "" : at.map(([x, y]) => `M${x} ${y + Math.floor(pane * 0.4) + 0.5}h${wide}`).join(""),
      lines: Array.from({ length: Math.floor(rows / 5) }, (_, m) => foot((m + 1) * 5) - LINE / 2 - (floor - pane) / 2).filter((y) => y < low).map((y) => `M0 ${-y}H${lot}`).join(""),
    };
  });
  // Where two numbers are wider than their towers and equally high, the second one stands over the first.
  towers.forEach((t, i) => {
    const before = towers[i - 1];
    if (before && t.x - before.x < (measure(texts[i], 15) + measure(texts[i - 1], 15)) / 2 + 3 && Math.abs(t.label - before.label) < 15) t.label = before.label + 16;
  });
  return { unit, lot, floor, towers, height: Math.max(...towers.map((t) => t.label)) + 14 };
}
