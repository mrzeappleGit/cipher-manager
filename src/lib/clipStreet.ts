// The street of a stream (components/ClipStreet.tsx): every clip is a house at its minute, as tall as its score.
// In pixels: the street is y = 0, up is negative. The windows are dark, a light would mean a session.

import { box, measure } from "./city";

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
  /** Where its first and its last second are on the street. */
  from: number;
  to: number;
  x: number;
  w: number;
  h: number;
  /** The drawing is made at its own size and then scaled. */
  scale: number;
  paths: { face: string; roof: string; outline: string; kit: string; trim: string; windows: string; blinds: string; bars: string };
}
export interface ClipBoard { id: string; x: number; y: number; w: number; h: number; size: number; middle: number; roof: number; poles: number; figure: string; word: string }

const clamp = (low: number, v: number, high: number) => Math.min(high, Math.max(low, v));

// ---------------------------------------------------------------------------
// The houses
// ---------------------------------------------------------------------------

interface Shape {
  w: number;
  /** Its middle: it stands on the second its clip starts, and its board stands over it. */
  axis: number;
  /** The roof from left to right: x, and how far below the top. */
  roof: [number, number][];
  window: [w: number, h: number];
  columns: number[];
  /** From the top to the first window, and from floor to floor. */
  first: number;
  floor: number;
  /** `t` is the y of the top. */
  /** How much room the door takes below the lowest windows. */
  door?: number;
  trim: (t: number, rows: number) => string;
  kit?: (t: number) => string;
}
const each = (n: number, line: (i: number) => string) => Array.from({ length: Math.max(0, n) }, (_, i) => line(i)).join("");

const WIDE: Shape[] = [
  { w: 124, axis: 62, roof: [[0, 47], [12, 35], [26, 35], [26, 0], [84, 0], [98, 14], [98, 35], [124, 35]], window: [13, 15], columns: [9, 40, 71, 102], first: 16, floor: 22,
    trim: (t) => `M26 ${t + 9}H93M31 ${t + 43}V-36M62 ${t + 43}V-36M93 ${t + 43}V-36M46 0V-24H78V0M62 -24V0` },
  { w: 138, axis: 69, roof: [[0, 28], [28, 0], [138, 0]], window: [26, 10], columns: [9, 39, 74, 104], first: 49, floor: 24,
    trim: (t, rows) => `M8 ${t + 20}H138${each(rows + 1, (i) => `M0 ${t + 42 + i * 24}H138`)}M69 ${t + 42}v${rows * 24}M20 0V-26H64V0M20 -18H64M20 -10H64M84 0V-24H104V0` },
  { w: 150, axis: 84, roof: [[0, 18], [18, 0], [50, 0], [50, 18], [68, 0], [100, 0], [100, 18], [118, 0], [150, 0]], window: [12, 15], columns: [10, 28, 60, 78, 110, 128], first: 38, floor: 26,
    trim: (t) => `M0 ${t + 30}H150M50 ${t + 28}V-38M100 ${t + 28}V-38M18 0V-30H70V0M18 -22H70M18 -14H70M100 0V-24H120V0` },
  { w: 112, axis: 56, roof: [[0, 0], [88, 0], [112, 24]], window: [13, 14], columns: [10, 29, 74, 92], first: 21, floor: 22,
    trim: (t, rows) => `M0 ${t + 9}H97M48 ${t + 14}V-36M66 ${t + 14}V-36${each(rows, (i) => `M48 ${t + 36 + i * 22}H66`)}${each(rows - 1, (i) => `M50 ${t + 58 + i * 22}L64 ${t + 36 + i * 22}`)}M74 0V-24H94V0M14 0V-24H40V0` },
  { w: 146, axis: 82, roof: [[0, 28], [42, 28], [42, 0], [122, 0], [146, 24]], window: [22, 9], columns: [52, 80, 108], first: 17, floor: 26,
    trim: (t) => `M42 ${t + 9}H131M42 ${t + 36}H146M12 0V-26H34V0M60 0V-24H120V0M60 -16H120M60 -8H120`,
    kit: (t) => `M12 ${t + 28}V${t + 14}H24V${t + 28}Z` },
];
/** Where many clips share the street. */
const SLIM: Shape[] = ([[[0, 12], [12, 0], [44, 0]], [[0, 22], [22, 0], [44, 22]], [[0, 0], [32, 0], [44, 12]]] as [number, number][][]).map((roof) => (
  { w: 44, axis: 22, roof, window: [10, 12], columns: [9, 25], first: roof[0][1] + 14, floor: 20, door: 24, trim: (t) => `M0 ${t + roof[0][1] + 6}H44M16 0V-20H28V0` }
));
const FACES = ["#0b0b12", "#0e0f18", "#0b0b12", "#0d0e16", "#0e0f18"];

/** How far the roof lies below the top at `x`. */
function dropAt(roof: Shape["roof"], x: number): number {
  const i = Math.max(1, roof.findIndex(([at]) => at > x));
  const [[a, from], [b, to]] = [roof[i - 1], roof[i]];
  return from + ((to - from) * clamp(0, x - a, b - a)) / (b - a || 1);
}

function draw(shape: Shape, face: string, h: number, scale: number): ClipHouse["paths"] {
  const t = -h / scale; // the top at the drawing's own size
  const [w, high] = shape.window;
  const low = Math.min(1, (-t - 4) / (2 * Math.max(...shape.roof.map(([, d]) => d)))); // a house lower than its roof would hang below the street
  const roof = `M${shape.roof.map(([x, d]) => `${x} ${+(t + d * low).toFixed(1)}`).join("L")}`;
  const rows = Math.max(0, Math.floor((-t - shape.first - (shape.door ?? 42) - high) / shape.floor) + 1);
  const all = Array.from({ length: rows * shape.columns.length }, (_, i) => ({ x: shape.columns[i % shape.columns.length], drop: shape.first + Math.floor(i / shape.columns.length) * shape.floor }))
    .filter((p) => p.drop >= Math.max(dropAt(shape.roof, p.x), dropAt(shape.roof, p.x + w)) + 6)
    .map((p) => ({ x: p.x, y: +(t + p.drop).toFixed(1) }));
  const fine = scale >= 0.6; // smaller, and the lines would fill the house
  return {
    face,
    roof,
    outline: `M0 0L${roof.slice(1)}V0`,
    kit: shape.kit && low === 1 ? shape.kit(t) : "",
    trim: fine && -t > 40 ? shape.trim(+t.toFixed(1), rows) : "",
    windows: all.map((p) => box(p.x, p.y, w, high)).join(""),
    // Blinds pulled to different heights and a bar in every window, so no two rooms match.
    blinds: all.filter((_, i) => i % 3 === 1).map((p, i) => box(p.x, p.y, w, Math.round(high * (0.25 + (i % 3) * 0.16)))).join(""),
    bars: fine ? all.map((p) => (w > high ? `M${p.x + w / 2} ${p.y}v${high}` : `M${p.x} ${p.y + Math.round(high * 0.4)}h${w}`)).join("") : "",
  };
}

// ---------------------------------------------------------------------------
// The street
// ---------------------------------------------------------------------------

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

/** Under this much room for each clip a house is only a line, and the rows say it better. */
export const LEAST = 11;

/** `k` is the scale of the city, `margin` what is free left and right of the ruler. */
export function clipStreet(moments: readonly Moment[], width: number, margin: number, k: number) {
  const list = [...moments].sort((a, b) => a.start - b.start || b.level - a.level);
  const rule = ruler(Math.max(...list.map((m) => m.end)));
  const x = (minute: number) => margin + (minute * (width - 2 * margin)) / rule.minutes;
  const [low, high] = [margin / 4, width - margin / 4];
  const share = (high - low) / list.length;
  // As wide as drawn while the neighbours are far enough away, never so wide that they don't all fit.
  const parts = list.map((m, i) => {
    const near = Math.min(...[list[i - 1], list[i + 1]].map((o) => (o ? (Math.abs(o.start - m.start) / 60) * (x(1) - x(0)) : Infinity)));
    const w = Math.min(WIDE[i % 5].w * k, Math.max(Math.min(0.6 * share, 52), Math.min(near + 12, share * 1.6)));
    return w < 60 ? { w: Math.min(w, share), shape: SLIM[i % 3] } : { w, shape: WIDE[i % 5] };
  });
  const fit = Math.min(1, (high - low) / parts.reduce((n, p) => n + p.w, 0));
  const scales = parts.map((p) => (p.w * fit) / p.shape.w);
  const lefts = spread(list.map((m, i) => x(m.start / 60) - parts[i].shape.axis * scales[i]), parts.map((p) => p.w * fit), 0, low, high);
  const houses = list.map((m, i): ClipHouse => {
    const h = Math.max(8, Math.round(m.level * 1.75 * k));
    return { ...m, from: x(m.start / 60), to: x(m.end / 60), x: lefts[i], w: parts[i].w * fit, h, scale: scales[i], paths: draw(parts[i].shape, FACES[i % 5], h, scales[i]) };
  });
  const tallest = Math.max(...houses.map((h) => h.h));
  // Boards in two rows need a little more sky.
  const sky = tallest + 47 + (share < 100 ? 24 : 0);
  const middles = houses.map((_, i) => lefts[i] + parts[i].shape.axis * scales[i]);
  // Two poles stand apart on a flat roof and close together on a pointed one.
  const reach = houses.map((_, i) => (parts[i].w >= 34 && dropAt(parts[i].shape.roof, parts[i].shape.axis - 15 / scales[i]) * scales[i] < 3 ? 15 : 3));
  return { houses, boards: boards(houses, middles, reach, sky, width, share), sky, rule, x };
}

type Rect = { x: number; y: number; w: number; h: number };
const meet = (a: Rect, b: Rect, gap: number) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/** Figure size, height, poles, and how far from the letters to the edge. */
const BOARDS = [[28, 37, 8, 11], [18, 26, 7, 8], [14, 20, 6, 5]] as const;

/** The scores over the houses, the best first. One that finds no room hangs higher, then gets smaller, and then the house stands without. */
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
