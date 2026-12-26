import { expect, it } from "vitest";
import type { DayUsage } from "../types";
import { dayTotals, figures, round, tokenStreet, weeksSince, weeksUntil, windowsOf, windowUnit } from "./usage";

const used = (day: string, output: number): DayUsage => ({ day, messageCount: 1, costUsd: 0, tokens: { input: 0, output, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 } });
const tuesday = new Date(2026, 11, 22, 21);
/** 28 days with these tokens, today last. */
const month = (...tokens: number[]) => dayTotals(tokens.map((t, i) => used(`2026-12-${String(22 - tokens.length + 1 + i).padStart(2, "0")}`, t)), 28, tuesday);

it("cuts whole weeks from Sunday and ends today, with work filed under a later UTC day counted to today", () => {
  const weeks = weeksUntil([used("2026-12-12", 999), used("2026-12-13", 5), used("2026-12-22", 10), used("2026-12-23", 20), used("unknown", 7)], 2, tuesday);
  expect(weeks.map((w) => w.length)).toEqual([7, 3]);
  expect(weeks[0][0]).toEqual({ key: "2026-12-13", tokens: 5, messages: 1 });
  expect(weeks[1][2]).toEqual({ key: "2026-12-22", tokens: 30, messages: 2 });
  expect(weeks.flat().reduce((n, d) => n + d.tokens, 0)).toBe(35);
});

it("goes back to the week of the first day", () => {
  expect(weeksSince([], tuesday)).toBe(1);
  expect(weeksSince([used("2026-12-20", 1), used("unknown", 1)], tuesday)).toBe(1);
  expect(weeksSince([used("2026-12-19", 1)], tuesday)).toBe(2);
  expect(weeksSince([used("2025-12-21", 1)], tuesday)).toBe(53);
});

it("picks a round window that fits the highest day", () => {
  expect([2.7e6, 100e6, 140e6, 540e6].map((n) => round(windowUnit(n)))).toEqual(["100K", "2M", "5M", "20M"]);
  expect([0, 1, 7, 52, 53].map(windowUnit)).toEqual([1, 1, 1, 1, 2]);
  for (let most = 1; most < 1e12; most *= 1.37) {
    const windows = windowsOf(most, windowUnit(most));
    expect(windows).toBeLessThanOrEqual(52);
    if (most > 53) expect(windows).toBeGreaterThanOrEqual(20);
  }
  expect(windowsOf(500_000, 2e6)).toBe(1);
  expect(windowsOf(0, 2e6)).toBe(0);
});

it("writes numbers that are never rounded to nothing", () => {
  const { word, say } = figures(100e6);
  expect(word).toBe("millions");
  expect([0, 20_000, 500_000, 9_960_000, 64_300_000, 100e6].map(say)).toEqual(["0", "<0.1", "0.5", "10", "64", "100"]);
  expect(figures(64.3e6).say(12_340_000)).toBe("12.3");
  expect(figures(64.3e6, true).say(12_340_000)).toBe("12");
  expect(figures(40)).toMatchObject({ word: "" });
  expect(figures(40).say(40)).toBe("40");
});

it("keeps the order of the days in the heights, inside its room, for any amounts", () => {
  const cases = [[], [1], [500_000, 100e6], [500_000, 310e6, 2e6, 64e6, 63e6, 0, 12e6], Array.from({ length: 22 }, (_, i) => (i * 7919 * 1e4) % 1e8)];
  for (const tokens of cases) for (const [width, high] of [[1344, 290], [892, 210], [1760, 420]]) {
    const days = month(...tokens);
    const texts = days.map((d) => figures(Math.max(...days.map((x) => x.tokens))).say(d.tokens));
    const { towers, unit, lot } = tokenStreet(days, texts, width, high);
    expect(towers).toHaveLength(28);
    expect(towers[27].x + lot).toBeLessThanOrEqual(width);
    towers.forEach((t, i) => {
      expect(t.windows).toBe(windowsOf(days[i].tokens, unit));
      expect(t.lit.split("M").length - 1).toBe(t.windows);
      expect(t.top).toBeLessThanOrEqual(high + 10);
      towers.forEach((other, j) => { if (days[j].tokens > days[i].tokens) expect(other.top).toBeGreaterThanOrEqual(t.top); });
      const next = towers[i + 1];
      if (next && t.label === next.label) expect(next.x - t.x).toBeGreaterThan(20);
    });
  }
});
