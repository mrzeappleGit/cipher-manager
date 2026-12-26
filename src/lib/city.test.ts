import { describe, expect, it } from "vitest";
import { boardSize, buildStreet, houseAlone, hourX, measure, placeBoards, placeNames, quietBlocks, relight, wrapName, type Lot, type Rect } from "./city";

const lot = (name: string, all: number, lit: number, needs = 0): Lot => ({ id: name, name, all, lit, needs, running: false });
/** A typical spread: many small projects, a few huge ones. */
const real = [1, 1, 2, 1, 1, 3, 1, 2, 1, 3, 4, 6, 6, 8, 9, 10, 12, 15, 16, 20, 25, 35, 60, 120, 240].map((all, i) => lot(`project-${i}`, all, Math.min(all, [1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 3, 3, 4, 5, 6, 7, 9, 10, 12, 15, 20, 40, 50, 70][i]), i % 6 === 0 ? 1 : 0));
const windows = (path: string) => path.split("Z").length - 1;
const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const CASES: [string, Lot[], number][] = [
  ["many small, a few huge", real, 1440],
  ["a small window", real, 1567],
  ["a wide screen", real, 2130],
  ["one project", [lot("alone", 12, 5)], 1440],
  ["three projects", [lot("a", 3, 1), lot("b", 40, 20), lot("c", 9, 0)], 1440],
  ["all the same size", Array.from({ length: 12 }, (_, i) => lot(`twin-${i}`, 10, 3)), 1440],
  ["one giant", [lot("giant", 4000, 600), lot("tiny", 1, 1)], 1440],
  ["more than fit", Array.from({ length: 160 }, (_, i) => lot(`p${i}`, i + 1, Math.min(i + 1, 12))), 1200],
];

describe("the street", () => {
  for (const [what, lots, width] of CASES) {
    it(`tells the truth: ${what}`, () => {
      const street = buildStreet(lots, width, { words: 560, sign: { w: 86, h: 206 } });
      expect(street.houses.length + street.dropped.length).toBe(lots.length);
      // One lit window for every session of the last 7 days, not one more or less.
      for (const h of street.houses) expect(windows(h.windows.lit), h.name).toBe(h.lit);
      // Taller never means fewer sessions.
      const byAll = [...street.houses].sort((a, b) => a.all - b.all);
      byAll.forEach((h, i) => i && expect(h.h).toBeGreaterThanOrEqual(byAll[i - 1].h));
      // Side by side, inside the street, and low where the words stand.
      street.houses.forEach((h, i) => {
        expect(h.x).toBeGreaterThanOrEqual(0);
        expect(h.x + h.w).toBeLessThanOrEqual(width);
        if (i) expect(h.x).toBeGreaterThanOrEqual(street.houses[i - 1].x + street.houses[i - 1].w);
        if (h.x < 560) expect(h.h).toBeLessThanOrEqual(160);
      });
      // Only the smallest are left out.
      if (street.dropped.length) expect(Math.max(...street.dropped.map((d) => d.all))).toBeLessThanOrEqual(Math.min(...street.houses.map((h) => h.all)) + 1);
      // The sign hangs free: over no window and no house.
      if (street.sign) for (const h of street.houses) expect(overlap(street.sign, { x: h.x, y: -h.h - 20, w: h.w, h: h.h }), `${h.name} under the sign`).toBe(false);
    });
  }

  it("fills the street and hangs the sign with many small and a few huge", () => {
    const street = buildStreet(real, 1440, { words: 560, sign: { w: 86, h: 206 } });
    expect(street.dropped).toEqual([]);
    expect(street.houses[0].x).toBe(0);
    expect(street.houses.reduce((n, h) => n + h.w, 0)).toBe(1440);
    expect(street.sign).not.toBeNull();
  });

  it("stands linked projects side by side and loses none of them", () => {
    const lots = Array.from({ length: 9 }, (_, i) => lot(`p${i}`, 3 + i * 4, i));
    const street = buildStreet(lots, 1440, { links: [["p0", "p8"], ["p0", "p4"], ["p1", "p6"]] });
    const at = (id: string) => street.houses.findIndex((h) => h.id === id);
    expect(street.houses.map((h) => h.id).sort()).toEqual(lots.map((l) => l.id));
    expect(Math.abs(at("p1") - at("p6"))).toBe(1);
    expect(Math.max(at("p0"), at("p4"), at("p8")) - Math.min(at("p0"), at("p4"), at("p8"))).toBe(2);
  });

  it("leaves room for a board under the sign and over the tallest house", () => {
    const lots = Array.from({ length: 9 }, (_, i) => lot(`p${i}`, 3 + i * i * 3, i));
    const street = buildStreet(lots, 1440, { words: 554, low: 140, high: 340, sign: { w: 86, h: 206 }, room: 62 });
    expect(street.sign).not.toBeNull();
    expect(Math.max(...street.houses.map((h) => h.h))).toBeLessThanOrEqual(340);
    for (const h of street.houses) if (h.x < street.sign!.x + 86 && h.x + h.w > street.sign!.x) expect(-h.h - 20 - (street.sign!.y + 206)).toBeGreaterThanOrEqual(62);
  });

  it("changes the light of a house, never its place or size", () => {
    for (const h of buildStreet(real, 1440).houses) {
      const dark = relight(h, 0);
      expect([dark.x, dark.w, dark.h, dark.outline, dark.roof]).toEqual([h.x, h.w, h.h, h.outline, h.roof]);
      expect(windows(dark.windows.lit)).toBe(0);
      expect(windows(relight(h, 1).windows.lit)).toBe(1);
    }
  });

  it("draws the same picture for the same projects", () => {
    expect(buildStreet(real, 1440, { words: 560 })).toEqual(buildStreet([...real].reverse(), 1440, { words: 560 }));
  });

  it("has nothing to draw without projects", () => {
    expect(buildStreet([], 1440).houses).toEqual([]);
    expect(quietBlocks(0, 1440)).toEqual({ far: "", mid: "" });
    const blocks = quietBlocks(36, 1440);
    expect(windows(blocks.far) + windows(blocks.mid)).toBe(36);
  });
});

describe("boards", () => {
  for (const [k, width] of [[1, 1440], [0.6, 940], [0.75, 1180], [1.2, 1920]]) {
    it(`cover nothing at ${width} wide`, () => {
      const sign = { w: Math.max(86, 78 / k), h: Math.max(206, 150 / k) };
      const street = buildStreet(real, width / k, { words: 480 / k, sign });
      const ground = 484 * k;
      const words = { x: 0, y: 0, w: 470, h: 296 * k };
      const boards = placeBoards(street, new Set(real.filter((p) => p.needs).map((p) => p.id)), { k, ground, avoid: [words, ...(street.sign ? [{ x: street.sign.x * k, y: ground + street.sign.y * k, w: street.sign.w * k, h: street.sign.h * k }] : [])] });
      // Everything that needs the user is marked, with its name or at least with its number.
      expect(boards.length).toBe(street.houses.filter((h) => h.needs).length);
      const named = boards.filter((b) => b.lines.length);
      expect(named.length).toBeGreaterThan(0);
      named.forEach((b, i) => {
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.x + b.w).toBeLessThanOrEqual(width);
        expect(overlap(b, words)).toBe(false);
        named.slice(i + 1).forEach((o) => expect(overlap(b, o)).toBe(false));
        for (const h of street.houses) expect(overlap(b, { x: h.x * k, y: ground - 20 * k + h.glassTop * k, w: h.w * k, h: 1000 }), `${b.id} over ${h.name}`).toBe(false);
      });
    });
  }

  it("gives the first one its place, room for a second line, and more names to low houses in a row", () => {
    const lots = ["audio-library", "task-board", "media-player", "clip-harvester", "notes-plugin"].map((n, i) => lot(n, 4 + i * 5, 0));
    const street = buildStreet(lots, 560, { high: 110 });
    const ids = new Set(lots.map((l) => l.id));
    const place = { k: 1, ground: 484, avoid: [{ x: 0, y: 0, w: 560, h: 260 }], note: () => 60 };
    const named = (inRow: boolean) => placeBoards(street, ids, { ...place, inRow }).filter((b) => b.lines.length);
    expect(named(true).length).toBeGreaterThanOrEqual(named(false).length);
    expect(boardSize("task-board", 0, 136, 60).h).toBe(boardSize("task-board", 0).h + 18);
    for (const { id } of lots) expect(placeBoards(street, ids, { ...place, first: id })[0].id).toBe(id);
    // In a row a name never stands over the neighbour's house.
    for (const b of named(true)) { const h = street.houses.find((x) => x.id === b.id)!; expect(Math.abs(b.x + b.w / 2 - h.x - h.w / 2)).toBeLessThanOrEqual(h.w / 2 + 1); }
  });

  it("breaks long names after a hyphen and never makes a line too wide", () => {
    expect(wrapName("stream-overlay-toolkit-experimental-v2", 136)).toEqual(["stream-overlay-", "toolkit-", "experimental-v2"]);
    for (const name of ["Unbroken".repeat(20), "a-b", "", "プロジェクト".repeat(9)]) for (const line of wrapName(name, 136)) expect(measure(line, 14)).toBeLessThanOrEqual(136);
    expect(boardSize("raid-planner", 1).w).toBeGreaterThan(boardSize("raid-planner", 0).w);
  });
});

it("puts an hour in the same place on every track", () => {
  expect(hourX(8, [8, 18], 1440, 48)).toBe(48);
  expect(hourX(18, [8, 18], 1440, 48)).toBe(1392);
  expect(hourX(13, [8, 18], 1440, 48)).toBe(720);
});

it("puts the names of the day under their platforms, the nearest first, and none over another", () => {
  const x = (h: number) => hourX(h, [8, 18], 1440, 48);
  const day = [["Team standup", 9, 4], ["Product review", 10, 0], ["1:1 with Sam", 11.5, 1], ["Lunch", 12.5, 2], ["Quarterly planning follow-up with the events team", 13.5, 3], ["Late one", 17.8, 5]] as const;
  const names = placeNames(day.map(([title, h, rank]) => ({ x: x(h), title, time: "11:30 AM", rank })), 48, 1392);
  expect(names.map((n) => n.lines)).toEqual([["Team standup"], ["Product review"], ["1:1 with Sam"], ["Lunch"], ["Quarterly planning follow-up", "with the events team"], ["Late one"]]);
  names.forEach((n, i) => i && expect(n.x).toBeGreaterThan(names[i - 1].x + names[i - 1].w));
  expect(names[1].x).toBe(x(10));
  const last = names[names.length - 1];
  expect(last.x + last.w).toBe(1392);
  // Three pixels short: it starts a little later instead of vanishing.
  const [lunch, sync] = placeNames([{ x: 452, title: "Lunch", time: "now, until 1:15 PM", rank: 0 }, { x: 595, title: "Design sync", time: "2:00 PM", rank: 1 }], 24, 976);
  expect(sync.x).toBe(lunch.x + lunch.w + 18);
  // Thirteen in a row: the next one keeps its name, the others only if there is room.
  const full = Array.from({ length: 13 }, (_, i) => ({ x: x(8 + i * 0.5), title: "A meeting with a name that needs two lines", time: "8:00 AM", rank: Math.abs(i - 5) }));
  const few = placeNames(full, 48, 1392);
  expect(few.some((n) => n.i === 5)).toBe(true);
  few.forEach((n, i) => i && expect(n.x).toBeGreaterThan(few[i - 1].x + few[i - 1].w));
});

it("draws a house by itself at one scale: more sessions, a taller one, and every lit window", () => {
  const houses = [...real].sort((a, b) => a.all - b.all).map((l) => houseAlone(l, 240));
  houses.forEach((h, i) => {
    expect(windows(h.windows.lit), h.name).toBe(h.lit);
    if (i) expect(h.h).toBeGreaterThanOrEqual(houses[i - 1].h);
  });
});

it("writes a long name in full where nothing else begins", () => {
  const long = { x: 650, title: "Neighbourhood Garden and Compost Planning", time: "now, until 1:00 PM", rank: 0 };
  expect(placeNames([long], 48, 1392)[0].lines.join(" ")).toBe(long.title);
  expect(placeNames([long, { x: 900, title: "Lunch", time: "2:00 PM", rank: 1 }], 48, 1392)).toHaveLength(2);
});
