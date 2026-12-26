import { expect, it } from "vitest";
import { clipStreet, ruler, type Moment } from "./clipStreet";

const WINDOWS = [[390, 20, 0.6], [940, 24, 0.75], [1440, 48, 1], [1920, 80, 1.2]] as const;
/** `n` clips spread over `hours`, or the first half of them within a few seconds. */
const clips = (n: number, hours: number, together = false): Moment[] => Array.from({ length: n }, (_, i) => {
  const start = together && i < n / 2 ? 600 + i : ((i * 7919) % 1000) / 1000 * (hours * 3600 - 60);
  const level = (i * 37) % 101;
  return { id: `c${i}`, start, end: start + 30, level, figure: String(level), word: level > 80 ? "hot" : "" };
});

it("keeps every house and every board apart and in the window, whatever the stream is like", () => {
  for (const [width, margin, k] of WINDOWS) for (const n of [1, 2, 5, 12, 25, 50]) for (const hours of [5 / 60, 1.2, 12]) for (const together of [false, true]) {
    if ((width - 2 * margin) / n < 11) continue; // rows only
    const { houses, boards } = clipStreet(clips(n, hours, together), width, margin, k), where = `${n} clips in ${hours} h at ${width}`;
    expect(houses, where).toHaveLength(n);
    expect(houses.map((h) => h.from), where).toEqual(houses.map((h) => h.from).sort((a, b) => a - b));
    houses.forEach((h, i) => {
      expect(h.x, where).toBeGreaterThanOrEqual(-0.01);
      expect(h.x + h.w, where).toBeLessThanOrEqual(width + 0.01);
      if (i) expect(h.x - houses[i - 1].x - houses[i - 1].w, where).toBeGreaterThan(-0.5);
    });
    expect(boards.length, where).toBeGreaterThan(0);
    for (const a of boards) {
      expect(a.x >= 0 && a.x + a.w <= width, where).toBe(true);
      for (const b of boards) if (a !== b) expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h, `${a.id} on ${b.id}, ${where}`).toBe(false);
    }
    if (n <= 6 && !together && hours > 1 && width > 900) expect(boards, where).toHaveLength(n);
  }
});

it("rules five minutes and twelve hours in a few round steps", () => {
  expect([20, 290, 4166, 43100].map((s) => { const r = ruler(s); return [r.minutes, r.step]; })).toEqual([[5, 1], [5, 1], [75, 15], [720, 120]]);
});
