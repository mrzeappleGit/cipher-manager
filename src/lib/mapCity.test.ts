import { describe, expect, it } from "vitest";
import { buildStreet, placeBoards, type Lot, type Rect } from "./city";
import type { GraphEdge } from "./continuity/knowledgeGraph";
import { frontOf, hangCables, homesOf, pageOf, sessionsBefore, type Point } from "./mapCity";

const lot = (id: string, all: number, over: Partial<Lot> = {}): Lot => ({ id, name: id, all, lit: 0, needs: 0, running: false, ...over });
const known = (id: string, path: string, times: number[] = []) => ({ id, path, sessionCount: times.length, sessionTimes: times.map((t) => new Date(t).toISOString()), lastActivity: null });
const place = (id: string, path?: string, work: string[] = []) => ({ id, path, work: work.map((w) => ({ id: w })) }) as Parameters<typeof homesOf>[0][number];

describe("which sessions belong to which house", () => {
  const projects = [place("s1", "C:\\work\\Studio"), place("root", "C:\\work\\clips"), place("loose", undefined, ["c1"])];
  const list = [known("s1", "C:\\work\\Studio"), known("s2", "c:/work/clips"), known("s3", "C:\\work\\clips\\old"), known("s4", "D:\\else"), known("s5", "E:\\unknown")];
  const routes = new Map([["c1", { projectId: "s4" }]]);
  const homes = homesOf(projects, list, routes);

  it("finds them by id, by folder and by the handoff's link, each only once", () => {
    expect([...homes].map(([id, all]) => [id, all.map((s) => s.id)])).toEqual([["s1", ["s1"]], ["root", ["s2", "s3"]], ["loose", ["s4"]]]);
  });

  it("opens the project's own page, not one of a folder below it", () => {
    expect(projects.map((p) => pageOf(p, homes.get(p.id), routes)?.id)).toEqual(["s1", "s2", "s4"]);
    expect(pageOf(projects[1], [list[2]], routes)).toBeUndefined();
  });
});

it("counts the sessions of the 7 days before a moment", () => {
  const day = 86_400_000, at = Date.UTC(2026, 11, 15);
  const homes = [known("a", "", [at - 8 * day, at - 6 * day, at - day, at + day]), known("b", "", [at - 2 * day])];
  expect(sessionsBefore(homes, at)).toBe(3);
  expect(sessionsBefore(homes, at + 2 * day)).toBe(3);
  expect(sessionsBefore(undefined, at)).toBe(0);
});

it("stands the quiet projects behind when there are many, never the chosen one, and counts them", () => {
  const lots = Array.from({ length: 60 }, (_, i) => lot(`p${i}`, i, { lit: i % 3 ? 0 : 1 }));
  const { front, behind } = frontOf(lots, (l) => l.id === "p1", "p2");
  expect(front.length + behind).toBe(60);
  expect(front.map((l) => l.id)).toEqual(expect.arrayContaining(["p0", "p1", "p2", "p57"]));
  expect(front).toHaveLength(22);
  // A few quiet ones stand between the others, or the street would be empty.
  expect(frontOf(lots.slice(0, 9), () => false)).toEqual({ front: expect.arrayContaining(lots.slice(0, 9)), behind: 0 });
});

describe("the cables", () => {
  const lots = [2, 4, 6, 9, 14, 30, 61, 128, 212].map((n, i) => lot(`project-${i}`, n));
  const edge = (from: number, to: number, kind: GraphEdge["kind"] = "saved"): GraphEdge => ({ from: `project-${from}`, to: `project-${to}`, kind, label: "", weight: 1 }) as unknown as GraphEdge;
  const edges = [edge(8, 7, "depends"), edge(8, 1), edge(6, 8, "ai"), edge(0, 3, "shared"), edge(2, 5, "timing")];
  for (const [k, width] of [[1, 1440], [0.6, 940], [1.2, 1920]]) {
    it(`hang from roof to roof and over no word at ${width} wide`, () => {
      const ground = 484 * k, words: Rect = { x: 0, y: 0, w: 554, h: 260 * k };
      const street = buildStreet(lots, width / k, { words: words.w / k, low: 140, high: Math.floor((ground - 106) / k) - 20 });
      const boards = placeBoards(street, new Set(lots.map((l) => l.id)), { k, ground, avoid: [words], first: "project-8", note: () => 50 });
      const cables = hangCables(edges, (e) => e.from === "project-8", { street, k, ground, boards, words, top: 40 });
      expect(cables.map((c) => c.edge)).toEqual(edges);
      expect(cables.map((c) => c.lit)).toEqual([true, true, false, false, false]);
      const shut = [...boards, words];
      const inside = (p: Point, r: Rect) => p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;
      for (const c of cables) {
        [c.edge.from, c.edge.to].forEach((id, i) => {
          const h = street.houses.find((x) => x.id === id)!, p = c.ends[i];
          expect(p.x).toBeGreaterThanOrEqual(h.x * k);
          expect(p.x).toBeLessThanOrEqual((h.x + h.w) * k);
          expect(p.y).toBeLessThanOrEqual(ground - (h.h + 20) * k + 0.1); // on its roof, or on a mast over it
          if (!c.blocked) { expect(p.y).toBeGreaterThanOrEqual(40); expect(shut.some((r) => inside(p, r))).toBe(false); }
        });
        expect(!!c.head).toBe(c.edge.kind === "depends");
      }
      expect(cables.filter((c) => c.lit && c.blocked)).toEqual([]);
      // The arrow touches the house it depends on.
      const [x, y] = cables[0].head.slice(1).split("L")[0].split(" ").map(Number);
      expect(Math.hypot(x - cables[0].ends[1].x, y - cables[0].ends[1].y)).toBeLessThan(4);
    });
  }

  it("leaves out what has no house", () => {
    const street = buildStreet(lots, 1440);
    expect(hangCables([{ ...edge(1, 2), to: "gone" }], () => false, { street, k: 1, ground: 484, boards: [], words: { x: 0, y: 0, w: 0, h: 0 }, top: 40 })).toEqual([]);
  });

  it("is quick with hundreds of them", () => {
    const many = Array.from({ length: 300 }, (_, i) => edge(i % 9, (i * 7 + 1) % 9)).filter((e) => e.from !== e.to);
    const street = buildStreet(lots, 1440), start = performance.now();
    hangCables(many, () => false, { street, k: 1, ground: 484, boards: placeBoards(street, new Set(lots.map((l) => l.id)), { k: 1, ground: 484 }), words: { x: 0, y: 0, w: 554, h: 260 }, top: 40 });
    const ms = performance.now() - start;
    expect(ms).toBeLessThan(1500);
  });
});
