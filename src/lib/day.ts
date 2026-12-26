// The day in words and hours: what is on, what comes next, and how long until then.
// The head of every page, Today, Calendar & tasks and the phone all say it with these words.

import { useSyncExternalStore } from "react";
import { dataMode } from "../api";
import { useDeckData } from "../components/DeckReminders";
import type { DeckDashboard } from "../types";
import { dayRange, hourOf } from "./chart";
import { wrapName } from "./city";
import * as deck from "./deck";
import type { ParsedEvent } from "./deck";
import { useCachedAsync } from "./useAsync";

/** "off": no calendar is connected, what there is are samples. "down": there is one, but nothing came from it. */
export type DayState = "loading" | "down" | "off" | "ready";

export interface Day {
  now: Date;
  state: DayState;
  /** Every real event that is known, in order. */
  events: ParsedEvent[];
  /** Today's, with a time and without one. */
  timed: ParsedEvent[];
  allDay: ParsedEvent[];
  /** Of several at once the one that began last: the long one around it is no news. */
  current?: ParsedEvent;
  /** The next one today. */
  next?: ParsedEvent;
  /** The next one after now on any day. */
  later?: ParsedEvent;
  /** The hours the track shows: 8 AM to 6 PM, or more if there is more. */
  range: [number, number];
}

export function readDay(data: DeckDashboard | null, now: Date, { loading = false, error = false, live = !!data?.live } = {}): Day {
  // One side can be samples while the other is connected: those are not the user's day.
  const sample = deck.sampleParts(data?.source ?? "").events;
  const events = live && data && !sample ? deck.parseEvents(data).sort((a, b) => a.start.getTime() - b.start.getTime()) : [];
  const today = deck.onToday(events, now);
  const timed = today.filter((e) => !deck.isAllDay(e));
  const down = data?.eventsLive === false && !sample && !events.length;
  return {
    now,
    state: loading && !data ? "loading" : error || down ? "down" : live && !sample ? "ready" : "off",
    events,
    timed,
    allDay: today.filter(deck.isAllDay),
    current: timed.filter((e) => e.start <= now && e.end > now).sort((a, b) => b.start.getTime() - a.start.getTime() || a.end.getTime() - b.end.getTime())[0],
    next: timed.find((e) => e.start > now),
    later: events.find((e) => e.start > now && !deck.isAllDay(e)),
    range: dayRange(timed.map((e) => ({ start: hourOf(e.start, now), end: hourOf(e.end, now) })), hourOf(now, now)),
  };
}

/** The day as one sentence in two halves: "Product review," "20 min left". On one line they read just as well. */
export function sayDay({ state, current, next, timed, now }: Day): [string, string] {
  if (current) return [`${current.title},`, `${deck.durLabel(deck.minutesBetween(now, current.end))} left`];
  if (next) return ["Free until", deck.fmtTime(next.start)];
  if (state === "loading") return ["Reading your", "calendar…"];
  if (state === "down") return ["Your calendar", "couldn't load"];
  if (state === "off") return ["No calendar", "connected yet"];
  return timed.length ? ["Nothing else", "on today"] : ["Nothing on your", "calendar today"];
}

/** The sentence as the headline of Today: as big as the name of the meeting lets it be, never higher than two lines at 68. Big letters stand closer than `measure` thinks: 520 become 500. */
export function headline([what, left]: readonly [string, string], width = 520): { size: number; lines: string[] } {
  for (const [size, most] of [[68, 1], [44, 2]] as const) {
    const lines = wrapName(what, width, size, most + 1);
    if (lines.length <= most && lines[0] === what.slice(0, lines[0].length)) return { size, lines: [...lines, left] };
  }
  return { size: 33, lines: [...wrapName(what, width, 33, 3), left] };
}

/** What follows, in the same two halves: a name that may be shortened, and a time that may not. */
export const sayNext = ({ current, next }: Day): [string, string] | null =>
  next ? (current ? [next.title, `at ${deck.fmtTime(next.start)}`] : [`then ${next.title}`, ""]) : null;

/** What the tall sign shows: the time until the next meeting, or until the current one ends. */
export function signOf({ current, next, now }: Day): { figures: string[]; unit: string; words: string[] } | null {
  const to = next?.start ?? current?.end;
  if (!to) return null;
  const mins = Math.max(0, deck.minutesBetween(now, to));
  const [h, m] = [Math.floor(mins / 60), mins % 60];
  const figures = mins < 100 ? [...String(mins)] : m ? [`${h}h`, String(m)] : [`${h}h`];
  const names = next?.title.split(/\s+/) ?? [];
  return {
    figures,
    unit: mins < 100 || m ? "min" : "",
    // Three short words fit. Anything longer is said by the hour it starts.
    words: !next ? ["left"] : names.length <= 3 && names.every((n) => n.length <= 6) ? names : ["until", deck.fmtTime(next.start)],
  };
}

export interface Stop { from: number; to: number; kind: "past" | "now" | "ahead"; event: ParsedEvent }
/** A platform on the track for every meeting. */
export const stopsOf = ({ timed, now }: Day): Stop[] =>
  timed.map((event) => ({ event, from: Math.max(0, hourOf(event.start, now)), to: hourOf(event.end, now), kind: event.end <= now ? "past" : event.start <= now ? "now" : "ahead" }));

// One clock for the whole window, on the minute, so no two parts of it ever say a different time.
let now = new Date();
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const tick = () => {
  now = new Date();
  timer = setTimeout(tick, 60_020 - (Date.now() % 60_000));
  for (const l of listeners) l();
};
function subscribe(l: () => void) {
  listeners.add(l);
  if (listeners.size === 1) tick();
  return () => {
    listeners.delete(l);
    if (!listeners.size) clearTimeout(timer);
  };
}
export const useNow = () => useSyncExternalStore(subscribe, () => now);

export function useDay() {
  const now = useNow();
  const calendar = useDeckData();
  const mode = useCachedAsync("dataMode", dataMode);
  const live = !!calendar.data?.live && mode.data !== "mock";
  return { ...readDay(calendar.data, now, { loading: calendar.loading, error: !!calendar.error, live }), deck: calendar.data, live, reload: calendar.reload };
}
