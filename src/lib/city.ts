// The night city as numbers and paths. What means what is in DESIGN.md, "Drawings".
// A house is made from its project's name, always the same way. Units: 1 is 1px at full size, the street is y = 0, up is negative.
// Same input, same picture: nothing here looks at the clock or rolls real dice.

export interface Lot {
  id: string;
  name: string;
  /** Sessions in all: the height. */
  all: number;
  /** Sessions of the last 7 days: the lit windows. */
  lit: number;
  /** How many things in it wait for the user. */
  needs: number;
  /** A job is running in it: it gets a crane. */
  running: boolean;
}

export interface House extends Lot {
  x: number;
  w: number;
  /** Wall height above the street, without what stands on the roof. */
  h: number;
  face: string;
  /** Paths, x from the house's left edge. */
  outline: string;
  roof: string;
  kit: string;
  trim: string;
  windows: { lit: string; dark: string; blinds: string; bars: string };
  /** Where its highest windows start. */
  glassTop: number;
  crowned: boolean;
}

export interface Street {
  width: number;
  houses: House[];
  /** Where the tall sign hangs, if there is room for one. */
  sign: { x: number; y: number; w: number; h: number } | null;
  /** The smallest projects, left out because the street is full. */
  dropped: Lot[];
}

/** The houses stand this much higher than the street, so the train passes below their lowest windows. */
export const HILL = 20;
const LOWEST = 84;
const TALLEST = 380;
const FACES = ["#0d0e16", "#0b0b12", "#0e0f18"];

const hash = (s: string) => [...s].reduce((h, c) => Math.imul(h ^ c.codePointAt(0)!, 16777619) >>> 0, 2166136261);
const dice = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const clamp = (low: number, v: number, high: number) => Math.min(high, Math.max(low, v));

export const box = (x: number, y: number, w: number, h: number) => `M${x} ${y}h${w}v${h}h${-w}Z`;
/** The house plate: upper left and lower right corner cut. */
export const plate = (x: number, y: number, w: number, h: number, c: number) =>
  `M${x} ${y + c}L${x + c} ${y}H${x + w}V${y + h - c}L${x + w - c} ${y + h}H${x}Z`;

// ---------------------------------------------------------------------------
// One house
// ---------------------------------------------------------------------------

type Grid = readonly [w: number, h: number, stepX: number, stepY: number];
const HIGH: Grid[] = [[13, 16, 25, 24], [11, 14, 21, 21], [10, 12, 17, 18], [8, 10, 14, 15], [6, 7, 10, 11], [4, 5, 7, 8]];
const WIDE: Grid[] = [[26, 9, 34, 18], [18, 9, 25, 17], [14, 8, 19, 15], ...HIGH.slice(3)];
const HEADROOM = 16;
const FOOT = 62;

const cells = (w: number, h: number, top: number, [gw, gh, sx, sy]: Grid) => ({
  cols: Math.max(1, Math.floor((w - 12 + sx - gw) / sx)),
  rows: Math.max(1, Math.floor((h - top - FOOT + sy - gh) / sy)),
});

type Roof = "flat" | "left" | "right" | "gable" | "saw" | "crown";
const roofDepth = (kind: Roof, w: number) => (kind === "crown" ? 58 : kind === "gable" ? w / 2 : kind === "saw" ? 14 : 0);

/** The width a house needs for its lit windows at the smallest size that still reads as a window. */
function widthFor(lit: number, h: number): number {
  const [gw, gh, sx, sy] = HIGH[3];
  const rows = Math.max(1, Math.floor((h - HEADROOM - FOOT + sy - gh) / sy));
  return Math.ceil((lit * 1.15) / rows) * sx - (sx - gw) + 12;
}

const ANTENNA = (x: number, y: number) => `M${x} ${y}V${y - 66}M${x - 8} ${y - 56}H${x + 8}M${x - 5} ${y - 48}H${x + 5}`;
const TANK = (x: number, y: number) =>
  `M${x} ${y}L${x + 6} ${y - 26}M${x + 36} ${y}L${x + 30} ${y - 26}M${x + 2} ${y - 12}H${x + 34}M${x - 6} ${y - 26}V${y - 58}H${x + 42}V${y - 26}ZM${x - 12} ${y - 58}L${x + 18} ${y - 76}L${x + 48} ${y - 58}Z`;
const HUT = (x: number, y: number, w: number, h: number) => `M${x} ${y}V${y - h}H${x + w}V${y}Z`;

function makeHouse(lot: Lot, x: number, w: number, h: number, crowned: boolean): House {
  const r = dice(hash(lot.name));
  const pick = <T,>(from: readonly T[]) => from[Math.floor(r() * from.length)];
  const c = w < 30 ? 7 : w < 80 ? 12 : 20;
  const kind: Roof = crowned ? "crown" : w < 30 ? pick(["gable", "flat", "left", "right"]) : pick(["left", "right", "flat", w > 66 && h < 170 ? "saw" : "left"]);
  const grids = w > 60 && r() < 0.45 ? WIDE : HIGH;
  const teeth = Math.max(2, Math.round(w / 44));
  const step = w / teeth;
  const points: [number, number][] =
    kind === "left" ? [[0, c - h], [c, -h], [w, -h]]
    : kind === "right" ? [[0, -h], [w - c, -h], [w, c - h]]
    : kind === "gable" ? [[0, w / 2 - h], [w / 2, -h], [w, w / 2 - h]]
    : kind === "saw" ? [...Array.from({ length: teeth }, (_, i): [number, number][] => [[i * step, 14 - h], [i * step + 14, -h], [(i + 1) * step, -h]]).flat(), [w, 14 - h]]
    : kind === "crown" ? [[0, 58 - h], [16, 42 - h], [w * 0.15, 42 - h], [w * 0.15, -h], [w * 0.72, -h], [w * 0.85, w * 0.13 - h], [w * 0.85, 42 - h], [w - 16, 42 - h], [w, 58 - h]]
    : [[0, -h], [w, -h]];
  const line = points.map((p) => p.map((v) => +v.toFixed(1)).join(" ")).join("L");

  // The first size of window with room for all lit ones and some dark ones; the last one that has room at all otherwise.
  const top = roofDepth(kind, w) + HEADROOM;
  const room = (g: Grid) => { const { cols, rows } = cells(w, h, top, g); return cols * rows; };
  const grid = grids.find((g) => room(g) >= lot.lit * 1.15) ?? HIGH.find((g) => room(g) >= lot.lit) ?? HIGH[HIGH.length - 1];
  const [ww, wh, sx, sy] = grid;
  const { cols, rows } = cells(w, h, top, grid);
  const order = Array.from({ length: cols * rows }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const lit = new Set(order.slice(0, lot.lit));
  const none = new Set(order.slice(lot.lit, lot.lit + Math.floor((order.length - lot.lit) * 0.2)));
  const x0 = Math.round((w - (cols * sx - (sx - ww))) / 2);
  const y0 = Math.round(top - h);
  const all = order.length ? Array.from({ length: cols * rows }, (_, i) => i).filter((i) => !none.has(i)).map((i) => ({ x: x0 + (i % cols) * sx, y: y0 + Math.floor(i / cols) * sy, on: lit.has(i) })) : [];
  const [left, right] = [Math.round(w * 0.2), Math.round(w * 0.72)];
  const trim = w < 30 ? "" :
    (grids === WIDE
      ? Array.from({ length: rows }, (_, i) => `M0 ${y0 - 4 + i * sy}H${w}`).join("")
      : Array.from({ length: cols - 1 }, (_, i) => `M${x0 + ww + (sx - ww) / 2 + i * sx} ${y0 - 6}V-48`).join("") + `M0 ${y0 - 6}H${w}`) +
    `M${left} ${HILL}V-4H${right}V${HILL}M${left} 4H${right}M${left} 12H${right}`;
  const kit = crowned ? ANTENNA(Math.round(w * 0.75), -h)
    : kind === "gable" || kind === "saw" || w < 34 ? ""
    : w > 120 && h > 210 && r() < 0.6 ? TANK(Math.round(w * 0.36), -h)
    : r() < 0.6 ? HUT(Math.round(w * (0.24 + r() * 0.3)), -h, Math.round(clamp(10, w * 0.24, 30)), 9 + Math.round(r() * 6)) : "";
  return {
    ...lot, x, w, h,
    face: FACES[hash(lot.name) % 3],
    outline: `M0 ${HILL}L${line}L${w} ${HILL}Z`,
    roof: `M${line}`,
    kit,
    trim,
    windows: {
      lit: all.filter((p) => p.on).map((p) => box(p.x, p.y, ww, wh)).join(""),
      dark: all.filter((p) => !p.on).map((p) => box(p.x, p.y, ww, wh)).join(""),
      // Blinds pulled to different heights and a bar in every window, so no two rooms match.
      blinds: all.filter((_, i) => i % 3 === 1).map((p, i) => box(p.x, p.y, ww, Math.round(wh * (0.25 + (i % 3) * 0.16)))).join(""),
      bars: all.map((p) => (ww > wh ? `M${p.x + ww / 2} ${p.y}v${wh}` : `M${p.x} ${p.y + Math.round(wh * 0.4)}h${ww}`)).join(""),
    },
    glassTop: y0,
    crowned,
  };
}

/** The same house with another number of lit windows, as it was some days ago. */
export const relight = (h: House, lit: number): House => makeHouse({ id: h.id, name: h.name, all: h.all, lit, needs: h.needs, running: h.running }, h.x, h.w, h.h, h.crowned);

// ---------------------------------------------------------------------------
// The street
// ---------------------------------------------------------------------------

const GAP_LOT = 12;
/** How far a house may stretch, and then how much every one of them gets on top, so that few of them still fill the street. */
const WIDEST = 1.35;
const EXTRA = 70;

/** The same row with linked ones side by side: a group stands where its largest member stood. `null` is the empty lot under the sign, left of `first`. */
function together(row: (Lot | null)[], links: readonly (readonly [string, string])[], first: Lot): (Lot | null)[] {
  const group = new Map(row.map((l) => [l?.id, l ? l.id : first.id]));
  for (const [a, b] of links) {
    const [from, to] = [group.get(a), group.get(b)];
    if (from !== undefined && to !== undefined) group.forEach((g, id) => { if (g === from) group.set(id, to); });
  }
  const last = new Map(row.map((l, i) => [group.get(l?.id), i]));
  return [...row].sort((a, b) => last.get(group.get(a?.id))! - last.get(group.get(b?.id))!); // the sort is stable: inside a group nothing changes
}

/**
 * All houses in a row that fills `width`: small ones at the left, the tallest near the right with the sign on its wall.
 * Left of `words` stands text, so nothing there is higher than `low`. `sign` is the size the tall sign needs.
 * With `links` the projects they join stand side by side. `high` is how high the tallest may be, `room` what stays free under the sign.
 */
export function buildStreet(lots: readonly Lot[], width: number, { words = 0, low = 160, high = TALLEST, sign = null, room = 10, links }: { words?: number; low?: number; high?: number; sign?: { w: number; h: number } | null; room?: number; links?: readonly (readonly [string, string])[] } = {}): Street {
  const sorted = [...lots].sort((a, b) => a.all - b.all || a.lit - b.lit || (a.name < b.name ? -1 : 1));
  const dropped: Lot[] = [];
  if (!sorted.length || width < 40) return { width, houses: [], sign: null, dropped: sorted };
  const most = Math.max(1, sorted[sorted.length - 1].all);

  // Tall and lively first; if towers would stand in the words, the middle ones get lower, then those that still do and all smaller ones.
  const tries = [[high, 0.6], [high, 0.9], [high, 1.4], [Math.min(300, high), 1.4]] as const;
  let cap = -1;
  for (let turn = 0; ; turn++) {
    const [peak, bend] = tries[turn] ?? tries[2];
    const tall = (l: Lot) => Math.min(l.all <= cap ? low : Infinity, Math.round(LOWEST + (peak - LOWEST) * (l.all / most) ** bend));
    const rest = [...sorted];
    const first = rest.pop()!;
    const [second, third, fourth] = [rest.pop(), rest.pop(), rest.pop()];
    // The sign hangs on the tallest house, over a house that is low enough, or over an empty lot.
    const under = sign && tall(first) - 4 - sign.h - room;
    const hangs = !!sign && under! >= 0;
    let gap: Lot | undefined;
    if (hangs && !links) {
      const i = rest.map(tall).reduce((best, h, j) => (h <= under! && widthFor(rest[j].lit, h) <= sign!.w + 60 ? j : best), -1);
      if (i >= 0) [gap] = rest.splice(i, 1);
    }
    // On a phone the tallest one ends the street, so its sign hangs clear of the clock.
    let order: (Lot | null)[] = [...rest, fourth, ...(width < 700 ? [third] : []), second, ...(hangs ? [gap ?? null] : []), first, ...(width < 700 ? [] : [third])].filter((l) => l !== undefined);
    if (links) order = together(order, links, first);
    const least = (l: Lot | null) => l === null ? sign!.w + GAP_LOT : Math.max(l === gap ? sign!.w + GAP_LOT : 20, widthFor(l.lit, tall(l)));
    const wish = (l: Lot | null) => l === null ? sign!.w + GAP_LOT : clamp(20, 12 + 16 * Math.sqrt(l.all), 190);
    dropped.length = 0;
    const sum = (f: number) => order.reduce((n, l) => n + Math.max(least(l), l === null ? 0 : wish(l) * f), 0);
    while (order.length > 1 && sum(0) > width) {
      const i = order.findIndex((l) => l !== null && l !== gap);
      dropped.push(order.splice(i, 1)[0]!);
    }
    let [from, to] = [0, WIDEST];
    if (sum(to) > width) for (let i = 0; i < 30; i++) { const f = (from + to) / 2; if (sum(f) > width) to = f; else from = f; }
    const f = sum(WIDEST) <= width ? WIDEST : from;
    const widths = order.map((l) => Math.floor(Math.max(least(l), l === null ? 0 : wish(l) * f)));
    // What is left over goes to all of them, and what rounding left to the widest one, unless the street is not full anyway.
    let left = width - widths.reduce((n, w) => n + w, 0);
    const extra = clamp(0, Math.floor(left / widths.length), EXTRA);
    order.forEach((l, i) => { if (l) widths[i] += extra; });
    left = width - widths.reduce((n, w) => n + w, 0);
    if (left > 0 && extra < EXTRA) widths[widths.indexOf(Math.max(...widths))] += Math.floor(left);
    let x = width - widths.reduce((n, w) => n + w, 0);
    const placed: { l: Lot; x: number; w: number }[] = [];
    let at: Street["sign"] = null;
    order.forEach((l, i) => {
      if (hangs && l === first) at = { x: x - sign!.w - 5, y: -(tall(first) + HILL) + 4, w: sign!.w, h: sign!.h };
      if (l) placed.push({ l, x, w: widths[i] });
      x += widths[i];
    });
    const inWords = placed.filter((p) => p.x < words && tall(p.l) > low);
    if (inWords.length && turn >= tries.length - 1 && cap < most) cap = Math.max(...inWords.map((p) => p.l.all));
    else if (!inWords.length || cap >= most) {
      return { width, houses: placed.map(({ l, x, w }) => makeHouse(l, x, w, tall(l), l === first && w >= 110 && tall(l) >= 230)), sign: at, dropped: [...dropped] };
    }
  }
}

/** One project's house by itself, as it stands in the city. `most` are the sessions of the biggest one, so that at one scale taller still means more. */
export function houseAlone(lot: Lot, most: number, wide = WIDEST): House {
  const h = Math.round(LOWEST + (TALLEST - LOWEST) * (lot.all / Math.max(1, most)) ** 0.6);
  const w = Math.round(Math.max(widthFor(lot.lit, h), clamp(20, 12 + 16 * Math.sqrt(lot.all), 190) * wide));
  return makeHouse(lot, 0, w, h, w >= 110 && h >= 300);
}

/** One dark block behind the street for every project without a recent session. Low under the words at the left. */
export function quietBlocks(count: number, width: number): { far: string; mid: string } {
  const r = dice(7);
  const tone = { far: "", mid: "" };
  for (let i = 0; i < count; i++) {
    const far = i % 2 === 0;
    const x = Math.round(((i + 0.5) * (width + 30)) / count - 40 + (r() - 0.5) * 26);
    const w = Math.round(46 + r() * 44);
    const part = x / width;
    const base = part < 0.35 ? 118 : part < 0.49 ? 190 : part < 0.63 ? 262 : 322;
    const h = Math.round(base * (far ? 1.08 : 0.86) + r() * 44);
    const cut = 10 + Math.round(r() * 8);
    tone[far ? "far" : "mid"] += r() < 0.5 ? `M${x} 0V${-h}H${x + w}V0Z` : r() < 0.5 ? `M${x} 0V${cut - h}L${x + cut} ${-h}H${x + w}V0Z` : `M${x} 0V${-h}H${x + w - cut}L${x + w} ${cut - h}V0Z`;
  }
  return tone;
}

/** The crane on the roof of a house where a job is running, x and y are the foot of its mast. `flip` turns the long arm to the left. */
export function crane(x: number, y: number, h: number, flip = false): string {
  const s = flip ? -1 : 1;
  const px = (v: number) => x + s * v;
  const zigzag = Array.from({ length: Math.floor(h / 15) }, (_, i) => `${i ? "L" : "M"}${px(i % 2 ? 11 : 0)} ${y - 6 - i * 15}`).join("");
  return `M${px(0)} ${y}V${y - h}M${px(11)} ${y}V${y - h}${zigzag}M${px(-42)} ${y - h}H${px(104)}M${px(6)} ${y - h - 24}L${px(-42)} ${y - h}M${px(6)} ${y - h - 24}L${px(104)} ${y - h}M${px(6)} ${y - h - 24}V${y - h}M${px(-38)} ${y - h}v16h${18 * s}v-16M${px(82)} ${y - h}v22m0 0l${-15 * s} 15h${30 * s}z`;
}

// ---------------------------------------------------------------------------
// Boards with names. In pixels: letters keep their size when the city gets smaller.
// ---------------------------------------------------------------------------

// Geist, weight 500, in hundredths of the size, from the space to the tilde.
const LETTERS = [24, 23, 36, 52, 64, 81, 65, 19, 29, 29, 43, 56, 21, 42, 21, 49, 67, 41, 63, 63, 63, 64, 60, 53, 62, 61, 30, 30, 55, 54, 55, 57, 93, 69, 69, 71, 70, 61, 60, 71, 72, 28, 61, 66, 58, 89, 75, 75, 66, 75, 68, 65, 57, 69, 69, 97, 63, 59, 56, 36, 47, 36, 44, 56, 26, 57, 61, 56, 61, 58, 41, 61, 59, 26, 28, 61, 28, 89, 59, 59, 61, 61, 39, 54, 41, 59, 56, 83, 61, 55, 55, 40, 27, 40, 52];
/** How wide a text is in the app's face at weight 500. Letters outside plain Latin count as wide ones. */
export const measure = (text: string, size: number) => ([...text].reduce((n, c) => n + (LETTERS[c.codePointAt(0)! - 32] ?? 90), 0) * size) / 100;

function shorten(text: string, width: number, size: number): string {
  if (measure(text, size) <= width) return text;
  let cut = text.replace(/…$/, "");
  while (cut && measure(`${cut}…`, size) > width) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

/** A name on up to `most` lines, broken after a hyphen, dot, underscore or space. */
export function wrapName(name: string, width: number, size = 14, most = 3): string[] {
  const lines: string[] = [""];
  for (const part of name.match(/[^-_. /\\]*[-_. /\\]?/g)!.filter(Boolean)) {
    const at = lines.length - 1;
    if (!lines[at] || measure(lines[at] + part.trimEnd(), size) <= width) lines[at] += part;
    else lines.push(part);
  }
  const kept = lines.slice(0, most).map((l) => l.trimEnd());
  if (lines.length > most) kept[most - 1] += "…";
  return kept.map((l) => shorten(l, width, size));
}

export interface Rect { x: number; y: number; w: number; h: number }
export interface Board extends Rect {
  id: string;
  /** Empty when there was only room for the number. */
  lines: string[];
  /** Where its poles stand, and how far down they go. */
  poles: number[];
  roof: number;
}
const hit = (a: Rect, b: Rect, gap = 0) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/** The size of a board: 18px a line, the number in its upper right corner. `note` is the width of a second, quiet line under the name. */
export function boardSize(name: string, needs: number, width = 136, note = 0): { lines: string[]; w: number; h: number } {
  const lines = wrapName(name, width);
  const mark = needs ? 26 : 0;
  const w = Math.ceil(Math.max(measure(lines[0], 14) + mark, ...lines.slice(1).map((l) => measure(l, 14)), note) + 21);
  return { lines, w, h: (lines.length + (note ? 1 : 0)) * 18 + 8 };
}

/**
 * Boards on poles over their houses, in pixels: `k` is the city's scale, `ground` the street's y. They stay clear of each other,
 * of `avoid`, and of the windows of every house. Where nothing fits, only the number is left.
 * `first` gets its place before all others, the rest those that need the user first, from tall to low, or, `inRow`, from left to right and in smaller steps. `note` is the width of the line under a name.
 */
export function placeBoards(street: Street, ids: ReadonlySet<string>, { k, ground, avoid = [], first, inRow, note }: { k: number; ground: number; avoid?: Rect[]; first?: string; inRow?: boolean; note?: (id: string) => number }): Board[] {
  const base = ground - HILL * k;
  const end = street.width * k;
  const glass = street.houses.map((h): Rect => ({ x: h.x * k, y: base + (h.glassTop - 4) * k, w: h.w * k, h: ground }));
  const taken: Rect[] = [...avoid];
  const boards: Board[] = [];
  for (const house of [...street.houses].filter((h) => ids.has(h.id)).sort((a, b) => Number(b.id === first) - Number(a.id === first) || (inRow ? a.x - b.x : Number(b.needs > 0) - Number(a.needs > 0) || b.h - a.h))) {
    const [hx, hw, roof] = [house.x * k, house.w * k, base - house.h * k];
    const { lines, w, h } = boardSize(house.name, house.needs, undefined, note?.(house.id));
    const free = (b: Rect) => b.x >= 4 && b.x + b.w <= end - 4 && b.y >= 4 && !taken.some((t) => hit(b, t, 4)) && !glass.some((g) => hit(b, g));
    const mid = hx + hw / 2 - w / 2;
    // Straight over the house first, then to the sides as far as the poles still reach the roof, then higher.
    const reach = Math.max(0, inRow ? hw / 2 : (w + hw) / 2 - 14);
    const steps = [0, ...(inRow ? [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1] : [0.25, 0.5, 0.75, 1]).flatMap((p) => [-p * reach, p * reach])];
    let spot: Rect | undefined;
    for (const pole of [12, 24, 38, 54, 72, 92, 114]) {
      spot = steps.map((dx): Rect => ({ x: Math.round(mid + dx), y: Math.round(roof - pole - h), w, h })).find(free);
      if (spot) break;
    }
    if (!spot && !house.needs) continue;
    const board: Board = spot
      ? { ...spot, id: house.id, lines, roof, poles: [] }
      : { id: house.id, lines: [], x: Math.round(hx + hw / 2 - 10), y: Math.round(roof - 26), w: 20, h: 20, roof, poles: [] };
    const [from, to] = [Math.max(board.x + 10, hx + 4), Math.min(board.x + board.w - 10, hx + hw - 4)];
    board.poles = to - from < 14 ? [Math.round(clamp(hx + 1, (from + to) / 2, hx + hw - 1))] : [Math.round(from + (to - from) * 0.15), Math.round(to - (to - from) * 0.15)];
    taken.push(board);
    boards.push(board);
  }
  return boards;
}

// ---------------------------------------------------------------------------
// The track
// ---------------------------------------------------------------------------

/** Where an hour lies across the window: the same for the big track, the thin one and the plates that hang from it. */
export const hourX = (hour: number, [from, to]: readonly [number, number], width: number, margin: number) => margin + ((hour - from) / (to - from)) * (width - 2 * margin);

export interface Name {
  /** Which of the stops it belongs to. */
  i: number;
  x: number;
  w: number;
  /** One line, and the time goes below it, or two, and the time follows the second. */
  lines: string[];
}
/**
 * The names under the platforms, in pixels. A name starts where its platform does; close to the right end it moves left until it fits,
 * and it gives way a little to the name before it.
 * The stop with the lowest `rank` gets its room first, and the last ones are only a platform.
 */
export function placeNames(stops: readonly { x: number; title: string; time: string; rank: number }[], left: number, right: number): Name[] {
  const placed: (Name & { from: number })[] = [];
  const gap = 18;
  for (const [i, s] of [...stops.entries()].sort((a, b) => a[1].rank - b[1].rank)) {
    if (placed.some((p) => p.from === s.x)) continue; // at the same time
    const low = Math.max(left, ...placed.filter((p) => p.from < s.x).map((p) => p.x + p.w + gap));
    const high = Math.min(right, ...placed.filter((p) => p.from > s.x).map((p) => p.x - gap));
    const time = measure(s.time, 15);
    // A name that 250 would cut gets more, where nothing else begins.
    const alone = !stops.some((o) => o.x > s.x && o.x < s.x + 400);
    for (const [n, width] of (alone ? [250, 380, 250, 200, 150, 110] : [250, 200, 150, 110]).entries()) {
      const words = s.title.split(/\s+/);
      let first = shorten(words.shift()!, width, 16);
      while (words.length && measure(`${first} ${words[0]}`, 16) <= width) first += ` ${words.shift()}`;
      const second = shorten(words.join(" "), width - time - 8, 16);
      const lines = second ? [first, second] : [first];
      if (alone && n === 0 && lines.join(" ") !== s.title.trim().replace(/\s+/g, " ")) continue;
      const w = Math.ceil(Math.max(measure(first, 16), second ? measure(second, 16) + time + 8 : time)) + 2;
      const x = Math.max(low, Math.min(s.x, high - w));
      if (x + w > high || x + w < s.x + 24 || x > s.x + 24) continue;
      placed.push({ i, x, w, lines, from: s.x });
      break;
    }
  }
  return placed.map(({ i, x, w, lines }) => ({ i, x, w, lines })).sort((a, b) => a.i - b.i);
}

/** A pylon with a head that widens towards the girder. */
export const pylon = (x: number, top: number, foot: number, reach = 15) => `M${x - reach} ${top}L${x - 4} ${top + reach - 4}V${foot}H${x + 4}V${top + reach - 4}L${x + reach} ${top}Z`;
/** A platform: booked time. Its ends slope, so two in a row stay two. */
export function platform(x0: number, x1: number, y: number, h: number): string {
  const slope = Math.min(h, (x1 - x0) * 0.15);
  return `M${x0} ${y}L${x0 + slope} ${y - h}H${x1 - slope}L${x1} ${y}Z`;
}
/** The train, 72 long, its nose at x = 0, its rails at y = 4. */
export const TRAIN = {
  length: 72,
  glass: [-69.5, -58.5, -47.5, -32.5, -21.5].map((x) => box(x, -20, 8, 9)).join("") + "M-10.5 -20H-6L-3 -11H-10.5Z",
  wheels: "M-68 0V4H-58V0M-52 0V4H-42V0M-31 0V4H-21V0M-16 0V4H-6V0",
  roof: "M-63 -26V-29H-47V-26M-27 -26V-29H-11V-26",
  body: "M-72 0V-26H-37.5V0ZM-35.5 0V-26H-7L-1 -10V0Z",
  stripe: "M-72 -6.5H-37.5M-35.5 -6.5H-1",
};
