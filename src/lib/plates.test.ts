import { describe, expect, it } from "vitest";
import { placePlates, placeRows, type PlateKind, type PlateStop } from "./plates";

const NAMES = ["Design sync weekly", "Quarterly planning follow-up with the events team", "A long made-up meeting name that has to wrap over several lines on its plate", "1:1 with Sam Rivera", "Vendor call about the new capture cards"];
/** `count` meetings from 8 AM on, `every` hours apart, each `long` hours, with now in the middle of them. */
const day = (count: number, width: number, margin: number, every: number, long: number): PlateStop[] =>
  Array.from({ length: count }, (_, i) => {
    const x = (h: number) => margin + ((h - 8) / 10) * (width - 2 * margin);
    const from = 8 + Math.min(i * every, 10 - long);
    const at = Math.floor(count / 2);
    const kind: PlateKind = i < at ? "past" : i === at ? "now" : i === at + 1 ? "next" : "ahead";
    return { from: x(from), to: x(from + long), kind, name: NAMES[i % NAMES.length], time: "10:00 to 11:00 AM", start: "10:00 AM", place: i % 3 ? "Microsoft Teams" : "", soon: kind === "next" ? "in 50 min" : undefined, buttons: kind === "now" ? ["Join", "Record"] : kind === "next" ? ["Join", "Prepare"] : [] };
  });
const WINDOWS = [[940, 24, 0.6], [1180, 48, 0.78], [1440, 48, 1], [1920, 80, 1.2]] as const;

describe("the plates on the track", () => {
  it("never lie on each other, stay between the margins and keep their order, from 0 to 13 meetings", () => {
    for (const [width, margin, k] of WINDOWS)
      for (const [every, long] of [[0.77, 0.5], [0.7, 1], [2, 1], [0, 0.5], [1.5, 0.25]])
        for (let n = 0; n <= 13; n++) {
          const stops = day(n, width, margin, every, long);
          const box = { left: margin, right: width - margin, top: 296 * k, bottom: 296 * k + 181 * k + 18 };
          const { plates, rest, more, compact } = placePlates(stops, box, k);
          const where = `${n} meetings every ${every}h at ${width}`;
          expect([...plates.map((p) => p.i), ...rest].sort((a, b) => a - b), where).toEqual(stops.map((_, i) => i));
          expect(!!more, where).toBe(rest.length > 0);
          expect(plates.map((p) => p.i), where).toEqual(plates.map((p) => p.i).sort((a, b) => a - b));
          for (const a of [...plates, ...(more ? [{ ...more, i: 99, row: -1 }] : [])]) {
            expect(a.x, where).toBeGreaterThanOrEqual(box.left);
            expect(a.x + a.w, where).toBeLessThanOrEqual(box.right);
            expect(a.y + a.h, where).toBeLessThanOrEqual(box.bottom);
            for (const b of plates) {
              if (a.i === b.i) continue;
              const apart = a.x + a.w < b.x || b.x + b.w < a.x || a.y + a.h < b.y || b.y + b.h < a.y;
              expect(apart, `${where}: ${a.i} on ${b.i}`).toBe(true);
              if (a.row === b.row && a.i < b.i) expect(a.x, where).toBeLessThan(b.x);
            }
          }
          // What comes next always has its plate, and so has what is on, unless the two are closer than a plate is wide.
          const on = Math.floor(n / 2);
          if (compact) expect(rest, where).not.toContain(on + 1);
          if (compact && n > 1 && !(stops[on + 1]?.from - stops[on].from < 116)) expect(rest, where).not.toContain(on);
        }
  });

  it("hangs a few meetings as full plates, each under its platform", () => {
    const { plates, compact } = placePlates(day(4, 1440, 48, 2.4, 1), { left: 48, right: 1392, top: 296, bottom: 480 }, 1);
    expect(compact).toBe(false);
    expect(plates.map((p) => p.lines.join("").replace(/ /g, ""))).toEqual(NAMES.slice(0, 4).map((n) => n.replace(/ /g, ""))); // written in full
    expect(plates.map((p) => p.buttons)).toEqual([false, false, true, true]);
  });

  it("keeps the next meeting and its call when two long ones are on in a low window", () => {
    const at = (h: number) => 24 + ((h - 8) / 10) * 892;
    const stop = (from: number, to: number, kind: PlateKind, buttons: string[] = []): PlateStop => ({ from: at(from), to: at(to), kind, name: NAMES[Math.floor(from) % 5], time: "10:00 to 11:00 AM", start: "10:00 AM", place: "", soon: kind === "next" ? "in 50 min" : undefined, buttons });
    const stops = [stop(8, 8.5, "past"), stop(9, 9.5, "past"), stop(8.5, 17, "now", ["Join"]), stop(10, 11, "now", ["Join", "Record"]), stop(11.5, 12, "next", ["Join", "Prepare"]), stop(12.5, 13, "ahead")].sort((a, b) => a.from - b.from);
    const next = stops.findIndex((s) => s.kind === "next");
    const { plates } = placeRows(stops, { left: 24, right: 916, top: 200, bottom: 292 });
    expect(plates.find((p) => p.i === next)?.buttons).toBe(true);
  });

  it("leaves a list only when three rows are full", () => {
    expect(placeRows(day(13, 1440, 48, 0.75, 0.5), { left: 48, right: 1392, top: 296, bottom: 480 }).rest).toEqual([]);
    expect(placeRows(day(13, 940, 24, 0, 0.5), { left: 24, right: 916, top: 170, bottom: 300 }).rest.length).toBeGreaterThan(5);
  });
});
