import { expect, it, vi } from "vitest";
import type { DeckDashboard } from "../types";

vi.mock("../api", () => ({ dataMode: async () => "tauri", isTauri: () => false, isSnapshot: () => false, isWebServer: () => false, api: { loadAppState: async () => null, saveAppState: async () => {} } }));
import { headline, readDay, sayDay, sayNext, signOf, stopsOf } from "./day";

const at = (h: number, m = 0) => new Date(2026, 11, 22, h, m);
const meeting = (title: string, from: Date, to: Date) => ({ title, start: from.toISOString(), end: to.toISOString(), location: "—", kind: "Video" });
const deck = (events: unknown[], source = "Calendar live · live tasks", eventsLive = true) => ({ events, tasks: [], source, live: true, eventsLive, tasksLive: true, notes: [] }) as unknown as DeckDashboard;
const review = meeting("Product review", at(10), at(11));
const sam = meeting("1:1 with Sam", at(11, 30), at(12));
const long = meeting("Quarterly planning follow-up with the events team", at(13, 30), at(14));

it("says what is on, how long, and what follows", () => {
  const day = readDay(deck([sam, review]), at(10, 40));
  expect(sayDay(day)).toEqual(["Product review,", "20 min left"]);
  expect(sayNext(day)).toEqual(["1:1 with Sam", "at 11:30 AM"]);
  expect(signOf(day)).toEqual({ figures: ["5", "0"], unit: "min", words: ["1:1", "with", "Sam"] });
  expect(stopsOf(day).map((s) => [s.from, s.to, s.kind])).toEqual([[10, 11, "now"], [11.5, 12, "ahead"]]);
});

it("says how long you are free, in hours from 100 minutes on", () => {
  const day = readDay(deck([long]), at(10, 40));
  expect(sayDay(day)).toEqual(["Free until", "1:30 PM"]);
  expect(sayNext(day)).toEqual(["then Quarterly planning follow-up with the events team", ""]);
  expect(signOf(day)).toEqual({ figures: ["2h", "50"], unit: "min", words: ["until", "1:30 PM"] });
  expect(signOf(readDay(deck([long]), at(10, 30)))).toEqual({ figures: ["3h"], unit: "", words: ["until", "1:30 PM"] });
});

it("has a sentence for every other state, and no sign without anything to wait for", () => {
  const free = readDay(deck([]), at(10));
  expect([free.state, ...sayDay(free), signOf(free), free.range]).toEqual(["ready", "Nothing on your", "calendar today", null, [8, 18]]);
  expect(sayDay(readDay(deck([review]), at(15)))).toEqual(["Nothing else", "on today"]);
  expect(signOf(readDay(deck([review]), at(10, 55)))?.words).toEqual(["left"]);
  expect(readDay(null, at(10), { loading: true }).state).toBe("loading");
  expect(readDay(null, at(10), { error: true }).state).toBe("down");
});

it("never takes samples for the user's day, and knows a calendar that is down", () => {
  const sample = readDay(deck([review], "Calendar sample · live tasks"), at(10, 40));
  expect([sample.state, sample.timed.length]).toEqual(["off", 0]);
  expect(readDay(deck([], "Calendar unavailable · live tasks", false), at(10)).state).toBe("down");
  // The last real events are kept when a feed drops out.
  expect(readDay(deck([review], "Calendar unavailable · live tasks", false), at(10, 40)).current?.title).toBe("Product review");
});

it("makes the headline smaller the longer the name is, and never higher", () => {
  const size = (name: string) => { const h = headline([`${name},`, "20 min left"]); return [h.size, h.lines.length]; };
  expect(size("Product review")).toEqual([68, 2]);
  expect(size("Planning the subathon with everyone")).toEqual([44, 3]);
  expect(size("A long made-up meeting name that has to wrap over three lines of the headline")).toEqual([33, 4]);
  for (const s of [["Nothing on your", "calendar today"], ["No calendar", "connected yet"], ["Your calendar", "couldn't load"], ["Free until", "12:30 PM"]] as const) expect(headline(s).size).toBe(68);
});

it("names the meeting that began last when several run at once", () => {
  const day = readDay(deck([meeting("Focus time", at(9), at(12)), review]), at(10, 40));
  expect(day.current?.title).toBe("Product review");
});

it("still knows after midnight what began before it, and the later days of a long entry", () => {
  const late = meeting("Late stream", new Date(2026, 11, 21, 22), at(1));
  const trip = meeting("Convention", new Date(2026, 11, 21), new Date(2026, 11, 24));
  const over = meeting("Yesterday", new Date(2026, 11, 21), at(0));
  const day = readDay(deck([late, trip, over]), at(0, 30));
  expect(day.current?.title).toBe("Late stream");
  expect(day.allDay.map((e) => e.title)).toEqual(["Convention"]);
  expect(stopsOf(day).map((s) => [s.from, s.to, s.kind])).toEqual([[0, 1, "now"]]);
});
