// Clip positions and score labels for the Highlights timeline. The time axis is y = 0.
import { measure } from "./city";

export interface Moment {
  id: string;
  /** Seconds into the stream. */
  start: number;
  end: number;
  /** Its score from 0 to 100: the height. */
  level: number;
  /** What its board says: the score, and a word for a good one. */
  figure: string;
  word: string;
}
export interface ClipHouse extends Moment {
  /** Where its first and its last second are on the timeline. */
  from: number;
  to: number;
  x: number;
  w: number;
  h: number;
}
export interface ClipBoard { id: string; x: number; y: number; w: number; h: number; size: number; middle: number; roof: number; poles: number; figure: string; word: string }

const clamp = (low: number, v: number, high: number) => Math.min(high, Math.max(low, v));

/** In minutes: from figure to figure, from longer mark to longer mark, from mark to mark. */
const RULERS = [[1, 0.5, 0.25], [2, 1, 0.25], [5, 1, 0.5], [10, 5, 1], [15, 5, 1], [30, 10, 2], [60, 30, 5], [120, 60, 10], [240, 120, 20]];
/** The app doesn't know how long the video is, only when its clips are: the ruler ends at the first figure after the last one. */
export function ruler(seconds: number) {
  const [step, long, mark] = RULERS.find(([s]) => seconds / 60 / s <= 6) ?? RULERS[RULERS.length - 1];
  return { step, long, mark, minutes: Math.max(5, Math.ceil(seconds / 60 / step) * step) };
}

/** Moves things in a row as little as it takes until none covers the next, between `low` and `high`. They keep their order. */
export function spread(wish: readonly number[], widths: readonly number[], gap: number, low: number, high: number): number[] {
  const before: number[] = [];
  let all = -gap;
  for (const w of widths) { before.push(all + gap); all += w + gap; }
  const groups: { sum: number; n: number }[] = [];
  wish.forEach((x, i) => {
    let last = { sum: x - before[i], n: 1 };
    for (let g = groups[groups.length - 1]; g && g.sum / g.n >= last.sum / last.n; g = groups[groups.length - 1]) {
      last = { sum: g.sum + last.sum, n: g.n + last.n };
      groups.pop();
    }
    groups.push(last);
  });
  return groups.flatMap((g) => Array<number>(g.n).fill(clamp(low, g.sum / g.n, Math.max(low, high - all)))).map((x, i) => x + before[i]);
}

/** Under this much room for each clip a cartridge is only a line, and the rows say it better. */
export const LEAST = 11;

/** `k` is the scale of the chart, `margin` what is free left and right of the ruler. */
export function clipStreet(moments: readonly Moment[], width: number, margin: number, k: number) {
  const list = [...moments].sort((a, b) => a.start - b.start || b.level - a.level);
  const rule = ruler(Math.max(...list.map((m) => m.end)));
  const x = (minute: number) => margin + (minute * (width - 2 * margin)) / rule.minutes;
  const [low, high] = [margin / 4, width - margin / 4];
  const share = (high - low) / list.length;
  // Center each cartridge on its start time. Limit their combined width before separating overlaps.
  const gap = Math.min(6, share / 5);
  const w = Math.min(92 * k, share - gap);
  const lefts = spread(list.map((m) => x(m.start / 60) - w / 2), list.map(() => w), gap, low, high);
  const houses = list.map((m, i): ClipHouse => ({
    ...m, from: x(m.start / 60), to: x(m.end / 60), x: lefts[i], w, h: Math.max(8, Math.round(m.level * 1.75 * k)),
  }));
  const tallest = Math.max(...houses.map((h) => h.h));
  // Boards in two rows need a little more sky.
  const sky = tallest + 47 + (share < 100 ? 24 : 0);
  const middles = lefts.map((left) => left + w / 2);
  const reach = houses.map(() => Math.min(12, w / 4));
  return { houses, boards: boards(houses, middles, reach, sky, width, share), sky, rule, x };
}

type Rect = { x: number; y: number; w: number; h: number };
const meet = (a: Rect, b: Rect, gap: number) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/** Figure size, height, poles, and how far from the letters to the edge. */
const BOARDS = [[28, 37, 8, 11], [18, 26, 7, 8], [14, 20, 6, 5]] as const;

/** The scores over the clips, the best first. One that finds no room hangs higher, then gets smaller, and then leaves the clip unlabelled. */
function boards(houses: readonly ClipHouse[], middles: readonly number[], reach: readonly number[], sky: number, width: number, share: number): ClipBoard[] {
  const placed: ClipBoard[] = [];
  const taken: Rect[] = [];
  const order = houses.map((_, i) => i).sort((a, b) => houses[b].level - houses[a].level || a - b);
  for (const i of order) {
    const house = houses[i];
    search: for (const [size, h, pole, side] of BOARDS.slice(share >= 100 ? 0 : share >= 45 ? 1 : 2)) {
      const word = size === 28 ? house.word : "";
      const w = Math.round(measure(house.figure, size) + (word ? 7 + measure(word, 14) : 0) + 2 * side);
      const x = clamp(6, middles[i] - w / 2, width - 16 - w);
      for (let lift = 0; lift <= (share < 60 ? 24 : 60); lift += 6) {
        const y = -house.h - pole - lift - h;
        if (y < 1 - sky) break;
        const board = { x, y, w, h };
        const poles = { x: middles[i] - 5, y: y + h, w: 10, h: pole + lift };
        if (taken.some((r) => meet(r, board, 4) || (lift > 0 && meet(r, poles, 1))) || houses.some((o) => o !== house && (meet({ x: o.x, y: -o.h, w: o.w, h: o.h }, board, 2)))) continue;
        placed.push({ id: house.id, ...board, size, middle: middles[i], roof: -house.h, poles: size === 28 ? reach[i] : Math.min(reach[i], 4), figure: house.figure, word });
        taken.push(board, poles);
        break search;
      }
    }
  }
  return placed;
}
