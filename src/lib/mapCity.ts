// The project map as a street: which sessions belong to which of its houses, and how the cables between them hang.
// What a cable means is in DESIGN.md, "Drawings". Cables are in pixels, like the boards they keep clear of.

import { box, HILL, type Board, type House, type Lot, type Rect, type Street } from "./city";
import { projectOf, recentSessions } from "./cityData";
import type { GraphEdge } from "./continuity/knowledgeGraph";
import type { Project } from "./continuity/projectMap";
import type { ProjectSummary } from "../types";

type Known = Pick<ProjectSummary, "id" | "path" | "sessionCount" | "sessionTimes" | "lastActivity">;
type Place = Pick<Project, "id" | "path" | "work">;
/** Which session project a handoff leads to. */
export type Routes = ReadonlyMap<string, { projectId?: string | null } | null>;

const same = (a = "", b = "") => !!a && !!projectOf([{ path: a }], b) && !!projectOf([{ path: b }], a);

/** The session projects of every project on the map. Each belongs to one house only, so no session is a lit window twice. */
export function homesOf<K extends Known>(projects: readonly Place[], known: readonly K[], routes: Routes): Map<string, K[]> {
  const homes = new Map<string, K[]>();
  const folders = projects.map((p) => ({ id: p.id, path: p.path ?? "" }));
  const led = new Map(projects.flatMap((p) => p.work.map((c) => [routes.get(c.id)?.projectId, p.id] as const)));
  const ids = new Set(projects.map((p) => p.id));
  for (const s of known) {
    const id = ids.has(s.id) ? s.id : projectOf(folders, s.path)?.id ?? led.get(s.id);
    if (id) homes.set(id, [...(homes.get(id) ?? []), s]);
  }
  return homes;
}

/** The one with a page of its own: the same project, not one in a folder below it. */
export const pageOf = <K extends Known>(project: Place, homes: readonly K[] = [], routes: Routes): K | undefined =>
  homes.find((s) => s.id === project.id || same(s.path, project.path)) ??
  (project.path ? undefined : homes.find((s) => project.work.some((c) => routes.get(c.id)?.projectId === s.id)));

/** Sessions of the 7 days before a moment. */
export const sessionsBefore = (homes: readonly Known[] = [], at: number): number =>
  homes.reduce((n, s) => n + recentSessions({ sessionTimes: (s.sessionTimes ?? (s.lastActivity ? [s.lastActivity] : [])).filter((t) => Date.parse(t) <= at), lastActivity: null }, at), 0);

/** With fewer houses than this the quiet projects stand between the others, or the street would be empty. */
const STREET = 14;
/** What stands in the street, and how many more stand dark behind it. `keep` always has its house. */
export function frontOf(lots: readonly Lot[], busy: (l: Lot) => boolean, keep?: string): { front: Lot[]; behind: number } {
  const live = lots.filter((l) => l.lit || l.needs || l.running || busy(l));
  const rest = lots.filter((l) => !live.includes(l)).sort((a, b) => b.all - a.all);
  const front = [...live, ...rest.slice(0, Math.max(0, STREET - live.length))];
  const kept = lots.find((l) => l.id === keep);
  if (kept && !front.includes(kept)) front.push(kept);
  return { front, behind: lots.length - front.length };
}

// ---------------------------------------------------------------------------
// Cables
// ---------------------------------------------------------------------------

export interface Cable {
  edge: GraphEdge;
  lit: boolean;
  d: string;
  /** Where its knobs sit. */
  ends: [Point, Point];
  /** The short posts that lift an end over a board or a roof. */
  masts: string;
  /** The arrow of a dependency, at the project it depends on. */
  head: string;
  /** One of its ends found no free place. */
  blocked: boolean;
}
export interface Point { x: number; y: number }

const MASTS = [0, 10, 22, 36, 54, 76, 102, 132];
const SAGS = [0.03, 0.08, 0.16];
const DOTS = 24;
const SHUT = 1e4;
const inside = (p: Point, r: Rect, gap = 0) => p.x > r.x - gap && p.x < r.x + r.w + gap && p.y > r.y - gap && p.y < r.y + r.h + gap;
const round = (n: number) => Math.round(n * 10) / 10;

/**
 * Every cable from roof to roof. An end moves up a post until its knob is free, and of all ways to hang between two ends the one is
 * taken that shows most of the cable: past boards and the sign, clear of `words`, never higher than `top`.
 * Those that are `lit` hang in front of the houses, the others behind them.
 */
export function hangCables(edges: readonly GraphEdge[], lit: (e: GraphEdge) => boolean, { street, k, ground, boards, sign, words, top }: {
  street: Street; k: number; ground: number; boards: readonly Board[]; sign?: Rect | null; words: Rect; top: number;
}): Cable[] {
  const base = ground - HILL * k;
  const houses = new Map(street.houses.map((h) => [h.id, h]));
  const drawn = edges.map((edge) => ({ edge, lit: lit(edge), a: houses.get(edge.from)!, b: houses.get(edge.to)! })).filter((c) => c.a && c.b);

  // A cable leaves a roof at the side where it leads to.
  const slot = (h: House, to: House) => {
    const cut = h.w < 30 ? h.w / 2 : (h.w < 80 ? 12 : 20) + 3;
    return round((h.x + (to.x < h.x ? (h.crowned ? h.w * 0.15 : cut) : h.crowned ? h.w * 0.72 : h.w - cut)) * k);
  };
  // The highest wall over every pixel of the street.
  const wall = new Float32Array(Math.ceil(street.width * k) + 1).fill(ground);
  for (const h of street.houses) wall.fill(base - h.h * k, Math.floor(h.x * k), Math.ceil((h.x + h.w) * k));

  const shut = [...boards, ...(sign ? [sign] : [])];
  const price = (p: Point) => (p.y < top || shut.some((r) => inside(p, r, 5)) || inside(p, words, 5) ? SHUT : 0);
  // ponytail: tries every pair of posts for every cable, fine up to some hundred cables; beyond that let each end choose alone.
  return drawn.map(({ edge, lit: on, a, b }): Cable => {
    const ways = [[a, b], [b, a]].map(([h, to]) => MASTS.map((mast) => {
      const p = { x: slot(h, to), y: round(base - h.h * k - mast * Math.max(0.7, k)) };
      return { p, mast, cost: price(p) + mast * 0.22 };
    }));
    let best = { cost: Infinity, from: ways[0][0], to: ways[1][0], bow: { x: 0, y: 0 } };
    for (const from of ways[0]) for (const to of ways[1]) for (const [n, sag] of SAGS.entries()) {
      let cost = from.cost + to.cost + n * 3;
      if (cost >= best.cost) continue;
      const deep = Math.max(4, Math.min(90, sag * Math.abs(to.p.x - from.p.x)));
      const bow = { x: (from.p.x + to.p.x) / 2, y: (from.p.y + to.p.y) / 2 + 2 * deep };
      for (let d = 1; d < DOTS && cost < best.cost; d++) {
        const t = d / DOTS, u = 1 - t;
        const p = { x: u * u * from.p.x + 2 * u * t * bow.x + t * t * to.p.x, y: u * u * from.p.y + 2 * u * t * bow.y + t * t * to.p.y };
        if (p.y < top) cost += 200;
        if (inside(p, words, 3)) cost += 40;
        else if (shut.some((r) => inside(p, r))) cost += 3;
        else if (p.y > wall[Math.round(p.x)] + 2) cost += on ? 1.2 : 0.7; // over windows, or out of sight behind a house
        if (p.y > base - 30 * k) cost += 20;
      }
      if (cost < best.cost) best = { cost, from, to, bow };
    }
    const { bow } = best;
    const ends: [Point, Point] = [best.from.p, best.to.p];
    const [p, q] = ends;
    return {
      edge, lit: on, ends, blocked: best.cost >= SHUT,
      d: `M${p.x} ${p.y}Q${round(bow.x)} ${round(bow.y)} ${q.x} ${q.y}`,
      masts: [best.from, best.to].map((e) => (e.mast ? `M${e.p.x} ${e.p.y}V${round(e.p.y + e.mast * Math.max(0.7, k) + 18 * k)}` : "")).join(""),
      head: edge.kind === "depends" ? arrow(q, Math.atan2(q.y - bow.y, q.x - bow.x)) : "",
    };
  });
}

/** A flat arrow head whose tip touches the knob at `p`. */
function arrow(p: Point, angle: number): string {
  const at = (along: number, aside: number) => `${round(p.x - Math.cos(angle) * along - Math.sin(angle) * aside)} ${round(p.y - Math.sin(angle) * along + Math.cos(angle) * aside)}`;
  return `M${at(3, 0)}L${at(15, 5.5)}L${at(15, -5.5)}Z`;
}

/** A knob: a small square. */
export const knob = ({ x, y }: Point, size = 6) => box(x - size / 2, y - size / 2, size, size);
