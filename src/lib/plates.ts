// Where the plates of Calendar & tasks hang: each under its own platform, none on another, all between the margins. In pixels.
// One row of full plates while they fit, then up to three rows of small ones, and what is left goes into a list.

import { measure, wrapName, type Rect } from "./city";

export type PlateKind = "past" | "now" | "next" | "ahead";
export interface PlateStop {
  /** Its platform, left and right end. */
  from: number;
  to: number;
  kind: PlateKind;
  name: string;
  /** "10:00 to 11:00 AM" */
  time: string;
  /** "10:00 AM", where there is only room for that. */
  start: string;
  place: string;
  /** "in 50 min", behind the name. */
  soon?: string;
  /** The words on its buttons. */
  buttons: string[];
}
export interface Plate extends Rect {
  /** Which of the stops it belongs to. */
  i: number;
  row: number;
  /** The name as it is written, and how big. A small plate has it whole, and cuts it off where it ends. */
  lines: string[];
  size: number;
  /** The lines below the name. */
  small: string[];
  /** Whether there is room for its buttons. */
  buttons: boolean;
}
export interface Plates {
  /** Small ones: a line for the name, a line for the time. */
  compact: boolean;
  plates: Plate[];
  /** The stops without a plate, and where the button for their list hangs. */
  rest: number[];
  more: Rect | null;
}

/** How far a hanger may lean to reach its plate. */
const KINK = 28;
const GAP = 10;
/** One row of small plates, and the space below it: less where that makes room for one more row. */
const ROW = 50;
const BETWEEN = [3, 7] as const;
/** Wider plates and bigger names first, then tighter. */
const LEVELS = [
  { lead: 28, long: 25, other: 21, lines: 3, cap: 330 },
  { lead: 25, long: 21, other: 18, lines: 4, cap: 250 },
  { lead: 21, long: 18, other: 16, lines: 4, cap: 176 },
];
const clamp = (low: number, v: number, high: number) => Math.min(high, Math.max(low, v));
/** Buttons in a row: 15px words, their sides and edges, 8 between them. */
const buttonsWide = (words: string[]) => words.reduce((n, w) => n + measure(w, 15) + 26, 0) + Math.max(0, words.length - 1) * 8;

/** Where a plate this wide may start, and where it likes to: under the middle of its platform. */
function reach({ from, to }: PlateStop, w: number, left: number, right: number, lean = KINK) {
  const mid = (from + to) / 2;
  const [low, high] = [Math.max(left, mid - w + 14 - KINK), Math.min(right - w, mid - 14 + lean)];
  return { low, high, best: clamp(low, mid - w / 2, high) };
}

function fullPlate(s: PlateStop, level: (typeof LEVELS)[number], room: number, k: number): Omit<Plate, "i" | "row" | "x" | "y"> {
  const lead = s.kind === "now" || s.kind === "next";
  const past = s.kind === "past";
  const size = past ? 15 : Math.max(16, Math.round((!lead || s.name.length > 60 ? level.other : s.name.length > 28 ? level.long : level.lead) * Math.min(1.1, k)));
  const [pad, side] = plateSpace(k);
  const own = s.to - s.from + 10;
  const rows = s.buttons.length ? buttonRow(k) : 0;
  const line = nameLine(size);
  // The time stays on one line, unless its plate then is as narrow as the meeting is short.
  const halves = s.time.split(/(?<= to) /);
  const wraps = !lead && !past && !s.place && halves.length === 2 && measure(s.time, 14) > own - 2 * side && measure(halves[0], 14) <= own - 2 * side;
  const times = wraps ? halves : [s.time];
  const place = past ? (s.place ? `${s.place}, over` : "over") : s.place;
  const joined = place && `${s.time}, ${place}`;
  const least = Math.max(s.kind === "past" ? 0 : own - 2 * side, ...times.map((t) => measure(t, 14) + 2), buttonsWide(s.buttons));
  const cap = Math.max(least, level.cap * (s.name.length > 60 ? 1.15 : 1) * Math.max(0.8, k) - 2 * side);
  const height = (names: number, small: number) => 2 * pad + names * line + (small ? 4 + small * 20 : 0) + rows;
  const most = Math.max(1, Math.min(past ? 3 : level.lines + Number(s.name.length > 60), Math.floor((room - height(0, times.length)) / line)));
  const whole = (w: number) => wrapName(s.name, w, size, most);
  const cut = (lines: string[]) => lines.some((l) => l.endsWith("…")) && !s.name.includes("…");
  let inner = least;
  while (inner < cap && cut(whole(inner))) inner = Math.min(cap, inner + 6);
  const lines = whole(inner);
  // "in 50 min" stands behind the name, or it leads the time.
  const last = measure(lines[lines.length - 1], size) + 10 + (s.soon ? measure(s.soon, 16) : 0);
  const behind = !!s.soon && last <= cap;
  if (behind) inner = Math.max(inner, last);
  let small = times;
  if (s.soon && !behind) {
    small = [`${s.soon}, ${s.time}`];
    inner = Math.max(inner, Math.min(cap, measure(small[0], 14) + 2));
  }
  if (place) {
    const two = height(lines.length, small.length + 1) <= room;
    if (two) small = [...small, place];
    else if (joined && !(s.soon && !behind) && measure(joined, 14) <= cap) {
      small = [joined];
      inner = Math.max(inner, measure(joined, 14) + 2);
    }
  }
  return { w: Math.ceil(inner + 2 * side), h: Math.round(height(lines.length, small.length)), lines, size, small, buttons: s.buttons.length > 0 };
}
/** The space inside a plate, above and beside its words. */
export const plateSpace = (k: number): [number, number] => [Math.max(7, Math.round(13 * k)), Math.max(10, Math.round(14 * Math.min(1, k)))];
export const nameLine = (size: number) => (size <= 15 ? 20 : Math.round(size * 1.12) + (size < 25 ? 2 : 0));
/** A row of buttons in a plate with the space above it. */
export const buttonRow = (k: number) => (k < 0.9 ? 32 + 7 : 36 + 11);

function oneRow(stops: readonly PlateStop[], box: Box, k: number): Plate[] | null {
  const room = box.bottom - box.top;
  for (const level of LEVELS) {
    const made = stops.map((s) => fullPlate(s, level, room, k));
    if (made.some((p) => p.h > room)) continue;
    const spots = stops.map((s, i) => reach(s, made[i].w, box.left, box.right));
    // The leftmost and the rightmost each one can stand with all the others in order.
    const low: number[] = [], high: number[] = [];
    spots.forEach((r, i) => (low[i] = Math.max(r.low, i ? low[i - 1] + made[i - 1].w + GAP : -Infinity)));
    for (let i = spots.length - 1; i >= 0; i--) high[i] = Math.min(spots[i].high, i < spots.length - 1 ? high[i + 1] - made[i].w - GAP : Infinity);
    if (low.some((l, i) => l > high[i])) continue;
    let end = -Infinity;
    return made.map((p, i) => {
      const x = Math.round(clamp(Math.ceil(Math.max(low[i], end)), spots[i].best, Math.floor(high[i])));
      end = x + p.w + GAP;
      return { ...p, i, row: 0, x, y: box.top };
    });
  }
  return null;
}

interface Box { left: number; right: number; top: number; bottom: number }
const RANK = { now: 0, next: 1, ahead: 2, past: 3 };

/** Small plates in rows, the current and the next meeting first. `lean` is how far after its platform one may start. */
export function placeRows(stops: readonly PlateStop[], box: Box, { most = 3, height = ROW, sizes = [230, 190, 150, 116], side = 10, lean = KINK } = {}): Plates {
  const room = box.bottom - box.top;
  const rows = clamp(1, Math.floor((room + BETWEEN[0]) / (height + BETWEEN[0])), most);
  const step = height + Math.min(BETWEEN[1], Math.floor((room - rows * height) / Math.max(1, rows - 1)));
  const order = stops.map((_, i) => i).sort((a, b) => RANK[stops[a].kind] - RANK[stops[b].kind] || (stops[a].kind === "past" ? b - a : a - b));
  const fill = (width: number, more: Rect | null, order: readonly number[], bare = false): Plates => {
    const plates: (Plate & { most: number; extra: number })[] = [];
    const rest: number[] = [];
    for (const i of order) {
      const s = stops[i];
      const seconds = height < ROW ? [""] : s.soon ? [`${s.soon}, ${s.time}`, `${s.soon}, ${s.start}`, s.start] : [s.time, s.start];
      const wish = Math.max(measure(s.name, 15), measure(seconds[0], 14)) + 2 * side + 4;
      const buttons = buttonsWide(s.buttons);
      // Its buttons go before the name gets shorter than the others.
      const spot = (s.buttons.length && !(bare && s.kind === "now") ? [buttons + 12, 0] : [0]).flatMap((extra) => {
        const words = Math.min(width, wish);
        const w = Math.ceil(words + extra);
        const r = reach(s, w, box.left, box.right, lean);
        const start = clamp(r.low, s.from - 4, r.high);
        return Array.from({ length: rows }, (_, row) => {
          const y = box.top + row * step;
          const near = [...plates.filter((p) => p.row === row), ...(more && more.y === y ? [{ ...more, i: Infinity }] : [])];
          const spots = [start, ...near.flatMap((p) => [p.x + p.w + GAP, p.x - w - GAP])]
            .map(Math.round)
            .filter((x) => x >= Math.floor(r.low) && x <= Math.ceil(r.high) && x >= box.left && x + w <= box.right && near.every((p) => (p.i < i ? p.x + p.w + GAP <= x : x + w + GAP <= p.x)));
          return spots.sort((a, b) => Math.abs(a - start) - Math.abs(b - start)).slice(0, 1).map((x) => ({ x, y, w, row, most: Math.ceil(wish + extra), extra }));
        }).flat();
      })[0];
      if (!spot) rest.push(i);
      else plates.push({ i, x: spot.x, y: spot.y, w: spot.w, h: height, row: spot.row, lines: [s.name], size: 15, small: seconds, buttons: spot.extra > 0, most: spot.most, extra: spot.extra });
    }
    // What stays free behind a plate goes to its words.
    for (const p of plates) {
      const next = [...plates.filter((o) => o.row === p.row && o.x > p.x), ...(more && more.y === p.y ? [more] : [])].reduce((x, o) => Math.min(x, o.x - GAP), box.right);
      p.w = Math.max(p.w, Math.min(p.most, next - p.x));
      const room = p.w - p.extra - 2 * side - 2;
      p.small = p.small.filter((l, i, all) => l && (measure(l, 14) <= room || i === all.length - 1)).slice(0, 1);
    }
    return { compact: true, plates: plates.sort((a, b) => a.i - b.i), rest: rest.sort((a, b) => a - b), more };
  };
  for (const width of sizes) {
    const all = fill(width, null, order);
    if (!all.rest.length) return all;
  }
  const last = (order: readonly number[], bare?: boolean) => fill(sizes[sizes.length - 1], { x: box.right - 84, y: box.top + (rows - 1) * step, w: 84, h: height }, order, bare);
  // Two long ones that are on can take the place of the next, which has the call to join. Then it goes first, or their buttons go.
  const next = order.filter((i) => stops[i].kind === "next");
  const first = [...next, ...order.filter((i) => !next.includes(i))];
  const whole = (p: Plates) => !p.rest.some((i) => stops[i].kind === "next" || stops[i].kind === "now");
  return [() => last(order), () => last(first), () => last(order, true)].map((plan) => plan()).find(whole) ?? last(first);
}

export function placePlates(stops: readonly PlateStop[], box: Box, k: number): Plates {
  const plates = oneRow(stops, box, k);
  return plates ? { compact: false, plates, rest: [], more: null } : placeRows(stops, box);
}
