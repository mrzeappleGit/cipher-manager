// One agenda layout for the desktop and phone. The bars and the meeting rows share the same clock.
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { dayRange, hourOf, mergeSpans } from "../lib/chart";
import { stopsOf, type useDay } from "../lib/day";
import * as deck from "../lib/deck";
import { formatDay } from "../lib/format";
import { openMeeting } from "./DeckReminders";
import { RecordMeetingButton } from "./MeetingRecorder";
import { Button, cn, focusGroup, Spinner, Status } from "./ui";

type Day = ReturnType<typeof useDay>;
type Event = deck.ParsedEvent;
export type View = "day" | "week";
export interface CalendarProps {
  day: Day;
  /** Why the calendar couldn't be read, if somebody said it. */
  error?: string | null;
  view: View;
  onView: (view: View) => void;
  onOpen: (e: Event) => void;
  /** Opens the meeting and looks up the notes for it. Left out where there are no notes. */
  onPrepare?: (e: Event) => void;
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const fmtHour = (h: number) => `${h % 12 || 12} ${h % 24 < 12 ? "AM" : "PM"}`;
/** The next one that is a meeting and not only blocked time, or all that begin with it. */
const nextOf = ({ timed, now }: Day) => {
  const ahead = timed.filter((e) => e.start > now && e.kind !== "Block");
  return ahead.filter((e) => e.start.getTime() === ahead[0].start.getTime());
};
/** The one cyan button: the call you can walk into next, or the one that is on. */
const leadOf = (day: Day) => nextOf(day).find((e) => e.url) ?? day.timed.find((e) => e.start <= day.now && e.end > day.now && e.url);
/** "in 50 min", as long as that is something to plan by. */
const soonOf = (e: Event, now: Date) => (deck.minutesBetween(now, e.start) < 100 ? deck.relLabel(e.start, now) : undefined);
const weekOf = ({ events, now }: Day) => deck.weekAhead(events, now).map(({ day, events }) => ({ day, name: deck.sameDay(day, now) ? "Today" : formatDay(day.toISOString()), timed: events.filter((e) => !deck.isAllDay(e)), allDay: events.filter(deck.isAllDay) }));
type WeekDay = ReturnType<typeof weekOf>[number];
/** The part of a meeting that is on this day. */
const hoursOn = (e: Event, day: Date) => ({ start: Math.max(0, hourOf(e.start, day)), end: Math.min(24, hourOf(e.end, day)) });

const Join = ({ e, main }: { e: Event; main: boolean }) => <Button variant={main ? "primary" : "subtle"} aria-label={`Join ${e.title}`} onClick={() => openMeeting(e.url)}>Join</Button>;

/** What the day adds up to, and when you are free. */
function dayFacts({ events, timed, now }: Day): string[] {
  if (!timed.length) return [];
  const { meetingsToday, timeBooked } = deck.computeStats(events, [], now);
  const free = deck.nextFreeBlock(events, now);
  const already = free.start.getTime() - now.getTime() < 60_000;
  return [
    `${meetingsToday ? `${count(meetingsToday, "meeting")}, ` : ""}${timeBooked} booked`,
    free.end
      ? already ? `Free until ${deck.fmtTime(free.end)}` : `Next free ${deck.fmtRange(free.start, free.end)}`
      : already ? "Free for the rest of the day" : `Free from ${deck.fmtTime(free.start)}`,
  ];
}
function weekFacts(week: WeekDay[]): string {
  const meetings = new Set(week.flatMap((d) => d.timed.filter((e) => e.kind !== "Block"))).size;
  const hours = week.reduce((n, d) => n + mergeSpans(d.timed.map((e) => hoursOn(e, d.day))).reduce((m, s) => m + s.end - s.start, 0), 0);
  return hours ? `${count(meetings, "meeting")}, ${deck.durLabel(hours * 60)} booked` : "Nothing booked";
}

const Later = ({ e, now, onOpen }: { e: Event; now: Date; onOpen: (e: Event) => void }) => (
  <>{deck.dueLabel(e.start, now)}: <button type="button" className="link text-text" onClick={() => onOpen(e)}>{e.title}</button></>
);

/** Day or Week, and Record. */
const Controls = ({ day, view, onView }: Pick<CalendarProps, "day" | "view" | "onView">) => (
  <>
    <div role="group" aria-label="View" className="views">
      {(["day", "week"] as const).map((v) => <button key={v} type="button" className="btn btn-sm" aria-pressed={v === view} onClick={() => onView(v)}>{v === "day" ? "Day" : "Week"}</button>)}
    </div>
    <RecordMeetingButton title={deck.currentOrNext(day.events.filter((e) => !deck.isAllDay(e)), day.now)?.event.title} />
  </>
);

/** What stands there instead of meetings: that they are being read, why they are missing, or that there are none. */
function without({ day, error, view, onOpen }: CalendarProps): { say: string; more?: ReactNode } | null {
  if (day.state === "loading") return { say: "Reading your calendar…" };
  if (day.state === "down") return {
    say: "Your calendar couldn't load.",
    more: <>{error && <span className="selectable why">{error}</span>}<Button size="sm" onClick={(e) => { focusGroup(e.currentTarget); day.reload(); }}>Try again</Button><Link to="/settings?tab=calendar" className="link">Calendar settings</Link></>,
  };
  if (day.state === "off") return { say: "Connect your calendar to see your day here.", more: <Link to="/settings?tab=calendar" className="link">Calendar settings</Link> };
  const all = view === "week" ? weekOf(day).flatMap((d) => [...d.timed, ...d.allDay]) : day.timed;
  if (all.length) return null;
  return {
    say: view === "week" ? "Nothing on your calendar in the next 7 days." : day.allDay.length ? "No meetings today." : "Nothing on your calendar today.",
    more: day.later && <span><Later e={day.later} now={day.now} onOpen={onOpen} /></span>,
  };
}

/** A key for every meeting that stays its own while the clock and the calendar move on. */
const keysOf = (events: readonly Event[]) => {
  const names = events.map((e) => `${e.start.getTime()} ${e.title}`);
  return names.map((n, i) => `${n} ${names.slice(0, i).filter((o) => o === n).length}`);
};

/** A button can go away with the minute, when what comes next begins. The focus then stays with its meeting. */
function useKeptFocus() {
  const list = useRef<HTMLOListElement>(null);
  const last = useRef<{ el: Element; key?: string } | null>(null);
  useLayoutEffect(() => {
    if (!last.current || last.current.el.isConnected || document.activeElement !== document.body) return;
    const { key } = last.current;
    last.current = null;
    const item = [...(list.current?.children ?? [])].find((li) => (li as HTMLElement).dataset.key === key);
    (item ?? list.current)?.querySelector("button")?.focus({ preventScroll: true });
  });
  return { ref: list, onFocus: (e: React.FocusEvent) => { last.current = { el: e.target, key: e.target.closest<HTMLElement>("li[data-key]")?.dataset.key }; }, onBlur: (e: React.FocusEvent) => { if (e.target.isConnected) last.current = null; } };
}

/** A shared clock scale makes free time comparable across days. Overlaps get separate lanes. */
function Ruler({ days, now }: { days: WeekDay[]; now: Date }) {
  const at = hourOf(now, now);
  const rows = days.map(({ day, timed, name }) => {
    const ends: number[] = [];
    const spans = timed.map((event) => {
      const { start, end } = hoursOn(event, day);
      let lane = ends.findIndex((t) => t <= start);
      if (lane < 0) lane = ends.length;
      ends[lane] = end;
      return { start, end, lane, event };
    });
    return { name, spans, lanes: Math.max(1, ends.length) };
  });
  const [from, to] = dayRange(rows.flatMap((row) => row.spans), at);
  const x = (h: number) => (100 * (h - from)) / (to - from) + "%";
  const step = Math.ceil((to - from) / 6);
  return (
    <div className="diary-ruler journal-night" aria-hidden="true">
      <div className="diary-hours">
        <time>{deck.fmtTime(now)}</time>
        <div>
          {Array.from({ length: to - from }, (_, i) => i % step === 0 && i <= to - from - step &&
            <span key={i} style={{ left: x(from + i) }}>{fmtHour(from + i)}</span>)}
        </div>
      </div>
      {rows.map(({ name, spans, lanes }, i) => (
        <div key={name}>
          <b>{name}</b>
          <div className="diary-bars" style={{ height: lanes * 15 + 6, backgroundSize: 100 / (to - from) + "% 100%" }}>
            {spans.map(({ start, end, lane, event }, j) => (
              <i key={j} title={event.title + " · " + deck.fmtRange(event.start, event.end)}
                className={cn(event.kind === "Block" && "block-time", event.end <= now && "past", event.start <= now && event.end > now && "current")}
                style={{ left: x(start), right: 100 * (to - end) / (to - from) + "%", top: lane * 15 + 5 }} />
            ))}
            {i === 0 && <em style={{ left: x(at) }} />}
          </div>
        </div>
      ))}
    </div>
  );
}

function Line({ e, id, day, onOpen, children }: { e: Event; id?: string; day: Day; onOpen: (e: Event) => void; children?: ReactNode }) {
  const now = e.start <= day.now && e.end > day.now && !deck.isAllDay(e);
  const place = deck.whereOf(e);
  const soon = nextOf(day).includes(e) && soonOf(e, day.now);
  const label = [e.title, now ? "now" : e.end <= day.now ? "over" : soon,
    deck.isAllDay(e) ? "All day" : deck.fmtRange(e.start, e.end), place].filter(Boolean).join(", ");
  return (
    <li data-key={id} className={cn(now && "now", e.end <= day.now && "past", e.kind === "Block" && "held")}>
      <button type="button" className="row" aria-label={label} onClick={() => onOpen(e)}>
        <span className="at num">{deck.isAllDay(e) ? "All day" : deck.fmtTime(e.start)}</span>
        <span className="min-w-0 flex-1">
          <b>{e.title}</b>
          <small>{deck.isAllDay(e) ? place : [now ? `until ${deck.fmtTime(e.end)}` : e.end > e.start && `to ${deck.fmtTime(e.end)}`, place, e.end <= day.now && "over"].filter(Boolean).join(", ")}</small>
          {now && <small className="left">{deck.durLabel(deck.minutesBetween(day.now, e.end))} left</small>}
          {children && soon && <small className="text-text">{soon}</small>}
        </span>
      </button>
      {children}
    </li>
  );
}

/** The day, or the next 7 days, as a list. */
export function CalendarCity(props: CalendarProps) {
  const { day, view, onView, onOpen, onPrepare } = props;
  const none = without(props);
  const week = weekOf(day);
  const next = nextOf(day);
  const lead = leadOf(day);
  const at = hourOf(day.now, day.now);
  const stops = stopsOf(day);
  const keys = keysOf(day.timed);
  const kept = useKeptFocus();
  let booked = at;
  return (
    <section className="diary" aria-label={view === "day" ? "Today" : "Next 7 days"}>
      <div className="diary-when">
        <div>
          <h2>{day.now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}</h2>
          {!none && <div className="diary-facts">{(view === "week" ? [weekFacts(week)] : dayFacts(day)).map((f) => <span key={f}>{f}</span>)}</div>}
        </div>
        <Controls day={day} view={view} onView={onView} />
      </div>
      {day.state === "ready" && <Ruler days={view === "week" ? week : week.slice(0, 1)} now={day.now} />}
      {view === "day" && day.allDay.length > 0 && <ol aria-label="All day">{day.allDay.map((e, i) => <Line key={i} e={e} day={day} onOpen={onOpen} />)}</ol>}
      {none && <div className="py-3" role={day.state === "loading" ? "status" : undefined}><p>{day.state === "loading" && <Spinner className="mr-2.5 inline" />}{day.state === "down" ? <Status tone="bad">{none.say}</Status> : none.say}</p>{none.more && <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-3 text-muted">{none.more}</div>}</div>}
      {!none && view === "day" && (
        <ol aria-label="Meetings today" {...kept}>
          {stops.map((s, i) => {
            const e = s.event;
            const from = booked;
            booked = Math.max(booked, s.to);
            const free = (s.from - from) * 60 >= 15 && `${deck.durLabel((s.from - from) * 60)} free`;
            const join = (s.kind === "now" || next.includes(e)) && e.url;
            const record = e === day.current && e.kind !== "Block";
            const prepare = next.includes(e) && onPrepare;
            return [
              free && <li key={`${keys[i]} free`} role="presentation" className="free"><span>{free}</span></li>,
              <Line key={keys[i]} id={keys[i]} e={e} day={day} onOpen={onOpen}>
                {(join || record || prepare) && <div className="does">
                  {join && <Join e={e} main={e === lead} />}
                  {record && <RecordMeetingButton title={e.title} />}
                  {prepare && <Button aria-label={`Prepare for ${e.title}`} onClick={() => prepare(e)}>Prepare</Button>}
                </div>}
              </Line>,
            ];
          })}
        </ol>
      )}
      {!none && view === "day" && !day.next && !day.current && day.later && <p className="pt-3 text-muted"><Later e={day.later} now={day.now} onOpen={onOpen} /></p>}
      {view === "week" && day.state === "ready" && <ol className="diary-week" aria-label="Next 7 days">{week.map((d) => (
        <li key={d.name}>
          <h3>{d.name}</h3>
          {d.timed.length + d.allDay.length === 0 ? <p className="text-muted">Free</p> : <ol>{[...d.allDay, ...d.timed].map((e, i) => <Line key={i} e={e} day={day} onOpen={onOpen} />)}</ol>}
        </li>
      ))}</ol>}
    </section>
  );
}
