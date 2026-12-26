import { describe, expect, it } from "vitest";
import { computeStats, dueOnce, dueWhen, fmtRange, nextFreeBlock, parseEvents, sampleParts, weekAhead, whereOf, withLastGoodCalendar } from "./deck";
import type { DeckDashboard, DeckEvent } from "../types";

const event = (title: string): DeckEvent => ({
  title, start: "2026-11-16T15:00:00Z", end: "2026-11-16T15:30:00Z",
  location: "—", kind: "Other", who: "", url: null, description: "",
});
const dash = (patch: Partial<DeckDashboard>): DeckDashboard => ({
  events: [], tasks: [], source: "", live: true, notes: [], ...patch,
});
const NOW = Date.parse("2026-11-16T15:00:00Z");

it("says where a meeting is in words, also when the calendar has only a link", () => {
  const at = (location: string) => whereOf({ location });
  expect(at("—")).toBe("");
  expect(at("Room 4 (2nd floor)")).toBe("Room 4 (2nd floor)");
  expect(at("https://teams.microsoft.com/l/meetup-join/19%3ameeting_x/0?context=y")).toBe("Microsoft Teams");
  expect(at("Room 4; https://example.zoom.us/j/123?pwd=x")).toBe("Room 4");
  expect(at("https://example.zoom.us/j/123")).toBe("Zoom");
  expect(at("https://www.example.com/call")).toBe("example.com");
});

describe("withLastGoodCalendar", () => {
  it("stamps a live calendar with the fetch time", () => {
    const fresh = dash({ events: [event("Real standup")], eventsLive: true });
    expect(withLastGoodCalendar(fresh, null, true, NOW)).toEqual({ ...fresh, eventsAt: NOW });
  });

  it("keeps the last real events when a configured feed fails, and says how old they are", () => {
    const cached = dash({ events: [event("Real standup")], eventsLive: true, eventsAt: NOW - 20 * 60_000 });
    const fresh = dash({ eventsLive: false, live: false, notes: ["Calendar feed failed: HTTP 500"] });
    const merged = withLastGoodCalendar(fresh, cached, true, NOW);
    expect(merged.events.map((e) => e.title)).toEqual(["Real standup"]);
    expect(merged.eventsAt).toBe(NOW - 20 * 60_000);
    expect(merged.live).toBe(true);
    expect(merged.notes[0]).toBe("Calendar feed failed: HTTP 500");
    expect(merged.notes[1]).toMatch(/20 min ago/);
    expect(fresh.notes).toHaveLength(1); // input untouched
  });

  it("never revives events that were not fetched from a real feed", () => {
    // A cache written before this fix can hold demo meetings: no eventsAt.
    const poisoned = dash({ events: [event("Team standup")] });
    const fresh = dash({ eventsLive: false });
    expect(withLastGoodCalendar(fresh, poisoned, true, NOW).events).toEqual([]);
  });

  it("leaves the demo calendar alone when no feed is configured", () => {
    const fresh = dash({ events: [event("Team standup")], eventsLive: false });
    const cached = dash({ events: [event("Old real")], eventsAt: NOW - 1000 });
    expect(withLastGoodCalendar(fresh, cached, false, NOW)).toBe(fresh);
  });
});

describe("dueOnce", () => {
  const at = (h: number, m: number) => new Date(2026, 10, 30, h, m);
  it("waits for its time, runs once, then waits for tomorrow", () => {
    expect(dueOnce("17:15", null, at(17, 14))).toBe(false);
    expect(dueOnce("17:15", null, at(17, 15))).toBe(true);
    expect(dueOnce("17:15", at(17, 15).toDateString(), at(18, 0))).toBe(false);
    expect(dueOnce("17:15", new Date(2026, 10, 29).toDateString(), at(18, 0))).toBe(true);
  });
  it("is off for a blank or malformed time", () => {
    expect(dueOnce("", null, at(18, 0))).toBe(false);
    expect(dueOnce("soon", null, at(18, 0))).toBe(false);
  });
});

describe("the figures of a day", () => {
  const now = new Date(2026, 11, 21, 10, 40);
  const at = (h: number, m = 0) => new Date(2026, 11, 21, h, m).toISOString();
  const booked = (title: string, start: string, end: string): DeckEvent => ({ ...event(title), start, end });

  it("counts two meetings at once as one stretch, and leaves all-day entries out", () => {
    const events = parseEvents(dash({
      events: [
        booked("Holiday week", at(0), new Date(2026, 11, 22).toISOString()),
        booked("Review", at(10), at(11)),
        booked("Vendor call", at(10, 30), at(11, 30)),
        booked("Planning", at(14), at(15)),
      ],
    }));
    expect(computeStats(events, [], now)).toMatchObject({ meetingsToday: 3, timeBooked: "2h 30m" });
    expect(nextFreeBlock(events, now)?.start).toEqual(new Date(2026, 11, 21, 11, 30));
  });
});

it("says a time once when a meeting has no length", () => {
  const at = (h: number, m = 0) => new Date(2026, 11, 22, h, m);
  expect([fmtRange(at(15), at(15)), fmtRange(at(15), at(15, 30)), fmtRange(at(11), at(12))]).toEqual(["3:00 PM", "3:00 to 3:30 PM", "11:00 AM to 12:00 PM"]);
});

it("knows which half is demo data", () => {
  expect(sampleParts("Sample data — add your calendar feed or Asana token in Settings")).toEqual({ events: true, tasks: true });
  expect(sampleParts("Calendar live · sample tasks")).toEqual({ events: false, tasks: true });
  expect(sampleParts("Calendar sample · live tasks")).toEqual({ events: true, tasks: false });
  expect(sampleParts("Calendar unavailable · live tasks")).toEqual({ events: false, tasks: false });
});

describe("dueWhen", () => {
  const now = new Date(2026, 11, 21, 10, 40); // a Monday
  const due = (day: number, h = 17, m = 0) => dueWhen(new Date(2026, 11, day, h, m), now);

  it("names the day, and the time only when one was set", () => {
    expect(due(21, 15)).toBe("3:00 PM");
    expect(due(21)).toBe("today");
    expect(due(22, 11)).toBe("tomorrow 11:00 AM");
    expect(due(22)).toBe("tomorrow");
    expect(due(23, 9)).toBe("Wed 9:00 AM");
    expect(due(23)).toBe("Wed");
    expect(due(20)).toBe("yesterday");
    expect(due(19, 12)).toBe("Saturday");
    expect(due(30, 12)).toBe("Dec 30");
    expect(due(1)).toBe("Dec 1");
  });
});

it("puts what runs past midnight, and every day of a long entry, on each of its days", () => {
  const day = (d: number, h = 0) => new Date(2026, 11, d, h).toISOString();
  const events = parseEvents(dash({ events: [
    { ...event("Late stream"), start: day(21, 22), end: day(22, 1) },
    { ...event("Convention"), start: day(21), end: day(24) },
  ] }));
  expect(weekAhead(events, new Date(2026, 11, 22, 0, 40)).map((d) => d.events.map((e) => e.title))).toEqual([["Convention", "Late stream"], ["Convention"], [], [], [], [], []]);
});
