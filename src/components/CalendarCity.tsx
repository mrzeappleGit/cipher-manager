// The city on top of Calendar & tasks: the day's meetings as plates that hang from the track, or seven days as seven tracks.
// On a phone the same day and week are lists.

import { useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { dayRange, hourOf, mergeSpans } from "../lib/chart";
import { buildStreet, hourX, measure, pylon, type Rect } from "../lib/city";
import { useCity } from "../lib/cityData";
import { stopsOf, type Stop, type useDay } from "../lib/day";
import * as deck from "../lib/deck";
import { formatDay } from "../lib/format";
import { cityScale, heroHeight, marginOf, useWindowSize } from "../lib/frame";
import { buttonRow, nameLine, placePlates, placeRows, plateSpace, type PlateStop } from "../lib/plates";
import { Houses, Platforms, Track, Train } from "./City";
import { openMeeting } from "./DeckReminders";
import { RecordMeetingButton } from "./MeetingRecorder";
import { Button, cn, focusGroup, Menu, Spinner, Status } from "./ui";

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

/** All-day events by name, as many as fit in `room`. The others are in a list. */
function AllDay({ events, room = Infinity, onOpen }: { events: Event[]; room?: number; onOpen: (e: Event) => void }) {
  let used = measure("All day: , 9 more", 15);
  const fit = events.findIndex((e, i) => (used += measure(`${e.title}, `, 15)) > room && i > 0);
  const rest = fit < 0 ? [] : events.slice(fit);
  return events.length > 0 && (
    <span className="all-day">
      All day: {events.slice(0, events.length - rest.length).map((e, i) => <span key={i}>{i > 0 && ", "}<button type="button" className="row-link" title={e.title} onClick={() => onOpen(e)}>{e.title}</button></span>)}
      {rest.length > 0 && <>, <Menu title={`All day: ${rest.map((e) => e.title).join(", ")}`} label={`${rest.length} more`}>{rest.map((e, i) => <button key={i} type="button" onClick={() => onOpen(e)}>{e.title}</button>)}</Menu></>}
    </span>
  );
}

/** What stands there instead of meetings: that they are being read, why they are missing, or that there are none. */
function without({ day, error, view, onOpen }: CalendarProps): { say: string; more?: ReactNode; wide?: string } | null {
  if (day.state === "loading") return { say: "Reading your calendar…" };
  if (day.state === "down") return {
    say: "Your calendar couldn't load.",
    wide: error ?? undefined,
    more: <>{error && <span className="selectable why">{error}</span>}<Button size="sm" onClick={(e) => { focusGroup(e.currentTarget); day.reload(); }}>Try again</Button><Link to="/settings?tab=calendar" className="link">Calendar settings</Link></>,
  };
  if (day.state === "off") return { say: "Connect your calendar to see your day here.", more: <Link to="/settings?tab=calendar" className="link">Calendar settings</Link> };
  const all = view === "week" ? weekOf(day).flatMap((d) => [...d.timed, ...d.allDay]) : day.timed;
  if (all.length) return null;
  return {
    say: view === "week" ? "Nothing on your calendar in the next 7 days." : day.allDay.length ? "No meetings today." : "Nothing on your calendar today.",
    wide: day.later && `${deck.dueLabel(day.later.start, day.now)}: ${day.later.title}`,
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

/** A roof on two posts over a platform. The one where the train stands is higher than the train. */
const Shelters = ({ stops, y, x, k }: { stops: readonly Stop[]; y: number; x: (hour: number) => number; k: number }) => (
  <g className="shelter">
    {stops.filter((s) => s.kind !== "past").map((s, i) => {
      const [a, b] = [x(s.from), x(s.to)];
      if (b - a < 40 * k) return null;
      const [foot, high, post] = [y - 12 * k, (s.kind === "now" ? 55 : 38) * k, Math.min(20 * k, (b - a) * 0.3)];
      return (
        <g key={i}>
          <path className="posts" d={`M${a + post} ${foot}V${foot - high}M${b - post} ${foot}V${foot - high}`} />
          <path className="top" d={`M${a + 6 * k} ${foot - high}L${a + 12 * k} ${foot - high - 6 * k}H${b - 12 * k}L${b - 6 * k} ${foot - high}Z`} />
        </g>
      );
    })}
  </g>
);

interface Note { key: string; x: number; text: string; tone?: "now" | "soon" }
/** The figures on the girder: what is left of the current meeting, and the free time between two. */
function notesOf(day: Day, x: (hour: number) => number): Note[] {
  const at = hourOf(day.now, day.now);
  const stops = stopsOf(day);
  const notes: (Note & { w: number })[] = [];
  const add = (from: number, to: number, note: Omit<Note, "x">) => {
    const [mid, w] = [(x(from) + x(to)) / 2, measure(note.text, 14)];
    if (w <= x(to) - x(from) + 16 && notes.every((n) => Math.abs(n.x - mid) >= (n.w + w) / 2 + 12)) notes.push({ ...note, x: mid, w });
  };
  for (const s of stops.filter((s) => s.kind === "now").sort((a, b) => a.to - b.to)) add(s.from, s.to, { key: `left ${s.to}`, tone: "now", text: `${deck.durLabel(deck.minutesBetween(day.now, s.event.end))} left` });
  if (day.state !== "ready" || !stops.length) return notes;
  const booked = mergeSpans(stops.map((s) => ({ start: s.from, end: s.to })));
  const gaps = [{ end: day.range[0] }, ...booked].map((b, i) => ({ from: Math.max(at, b.end), to: booked[i]?.start ?? day.range[1] })).filter((g) => (g.to - g.from) * 60 >= 15);
  gaps.forEach((g, i) => add(g.from, g.to, { key: `free ${g.to}`, tone: i ? undefined : "soon", text: `${deck.durLabel((g.to - g.from) * 60)} free` }));
  return notes;
}

/** The hours along the ground, and where now is among them. */
function Hours({ range, x, now, end }: { range: readonly [number, number]; x: (hour: number) => number; now: number; end: number }) {
  const step = x(range[0] + 1) - x(range[0]) < 58 ? 2 : 1;
  const at = x(now);
  const right = at < 50; // "now" stands before its line, or behind it at the left end
  const [from, to] = right ? [at, at + 42] : [at - 42, at];
  return (
    <div aria-hidden="true">
      {Array.from({ length: range[1] - range[0] + 1 }, (_, i) => range[0] + i)
        .filter((h) => (h - range[0]) % step === 0)
        .map((h) => ({ h, left: Math.min(x(h), end - 26) }))
        .filter(({ left }) => left + 26 < from || left - 26 > to)
        .map(({ h, left }) => <span key={h} className="hour" style={{ left }}>{fmtHour(h)}</span>)}
      <span className={cn("hour now", right && "right")} style={{ left: at }}>now</span>
    </div>
  );
}

function useDayPlates({ day, x, box, k, left, onOpen, onPrepare }: Pick<CalendarProps, "day" | "onOpen" | "onPrepare"> & { x: (hour: number) => number; box: { left: number; right: number; top: number; bottom: number }; k: number; left: number }) {
  const { now, timed } = day;
  const stops = stopsOf(day);
  const next = nextOf(day);
  const lead = leadOf(day);
  const wants = timed.map((e, i) => {
    const kind = next.includes(e) ? "next" : stops[i].kind;
    return kind === "now" ? [e.url && "Join", e === day.current && e.kind !== "Block" && "Record"] : kind === "next" ? [e.url && "Join", onPrepare && "Prepare"] : [];
  }).map((words) => words.filter((w): w is string => !!w));
  const plan = placePlates(stops.map((s, i): PlateStop => ({
    from: x(s.from), to: x(s.to), kind: next.includes(s.event) ? "next" : s.kind, name: s.event.title, time: deck.fmtRange(s.event.start, s.event.end), start: deck.fmtTime(s.event.start),
    place: deck.whereOf(s.event), soon: next.includes(s.event) ? soonOf(s.event, now) : undefined, buttons: wants[i],
  })), box, k);
  const keys = keysOf(timed);
  const kept = useKeptFocus();
  const [padY, padX] = plateSpace(k);
  const say = (i: number) => {
    const { event: e, kind } = stops[i];
    return [e.title, kind === "now" ? "now" : kind === "past" ? "over" : next.includes(e) && soonOf(e, now), deck.fmtRange(e.start, e.end), deck.whereOf(e)].filter(Boolean).join(", ");
  };
  // Every plate hangs from the ends of its own platform, whatever its own place is.
  const hangers = plan.plates.map((p) => {
    const [a, b] = [x(stops[p.i].from), x(stops[p.i].to)];
    const slim = b - a < 40;
    const ends = slim ? [(a + b) / 2 - 9, (a + b) / 2 + 9] : [Math.min(b - 29, Math.max(a + 11, p.x + 16)), Math.max(a + 29, Math.min(b - 11, p.x + p.w - 16))];
    const [low, high] = [p.x + 16, p.x + p.w - 16];
    // Both lean the same way, so they never cross.
    const lean = Math.max(low - ends[0], Math.min(0, high - ends[1]));
    return ends.map((at) => `M${at} ${left}L${at + lean} ${box.top}V${p.y}`).join("");
  }).join("");
  return {
    plates: plan.plates as readonly Rect[],
    hangers,
    list: (
      <>
        <ol className={cn("plates", plan.compact && "compact")} aria-label="Meetings today" {...kept}>
          {plan.plates.map((p) => {
            const { event: e, kind } = stops[p.i];
            const soon = next.includes(e) && soonOf(e, now);
            return (
              <li key={keys[p.i]} data-key={keys[p.i]} className={cn("plate", kind, next.includes(e) && "next", e.kind === "Block" && "held")} style={{ left: p.x, top: p.y, width: p.w, height: p.h, padding: plan.compact ? undefined : `${padY}px ${padX - 2}px 0 ${padX}px` }}>
                <div>
                  <p className="what" style={{ fontSize: p.size, lineHeight: `${nameLine(p.size)}px` }}>
                    <button type="button" aria-label={say(p.i)} title={plan.compact || p.lines.some((l) => l.endsWith("…")) ? say(p.i) : undefined} onClick={() => onOpen(e)}>
                      {p.lines.map((l, i) => <span key={i}>{l}{soon && i === p.lines.length - 1 && !p.small[0]?.startsWith(soon) && !plan.compact && <small>{soon}</small>}</span>)}
                    </button>
                  </p>
                  {p.small.map((l, i) => <p key={i} className="small" title={l === p.small[p.small.length - 1] ? deck.whereOf(e) || undefined : undefined}>{l}</p>)}
                </div>
                {p.buttons && (
                  <div className="does" style={plan.compact ? undefined : { height: buttonRow(k), "--btn": k < 0.9 ? "32px" : "36px" } as CSSProperties}>
                    {wants[p.i].includes("Join") && <Join e={e} main={e === lead} />}
                    {wants[p.i].includes("Record") && <RecordMeetingButton title={e.title} />}
                    {wants[p.i].includes("Prepare") && <Button aria-label={`Prepare for ${e.title}`} onClick={() => onPrepare!(e)}>Prepare</Button>}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
        {plan.more && (
          <div className="more" style={{ left: plan.more.x, top: plan.more.y, width: plan.more.w, height: plan.more.h }}>
            <Menu title="More meetings today" label={`${plan.rest.length} more`}>
              {plan.rest.map((i) => <button key={keys[i]} type="button" onClick={() => onOpen(timed[i])}><span className="num flex-none text-muted">{deck.fmtTime(timed[i].start)}</span>{timed[i].title}</button>)}
            </Menu>
          </div>
        )}
      </>
    ),
  };
}

/** Seven thin tracks, today's on top. The meetings without room for their names are in a list at the end of the track. */
function weekTracks({ day, width, margin, top, foot, low, onOpen }: { day: Day; width: number; margin: number; top: number; foot: number; low: boolean; onOpen: (e: Event) => void }) {
  const week = weekOf(day);
  const at = hourOf(day.now, day.now);
  const range = dayRange(week.flatMap((d) => d.timed.map((e) => hoursOn(e, d.day))), at);
  const side = low ? 108 : 150;
  const x = (hour: number) => side + hourX(hour, range, width - side, margin);
  const step = Math.floor((foot - top - 27) / 6);
  const rows = week.map((d, i) => {
    const y = top + i * step;
    const stops = d.timed.map((event) => ({ event, from: hoursOn(event, d.day).start, to: hoursOn(event, d.day).end, kind: event.end <= day.now ? "past" as const : event.start <= day.now ? "now" as const : "ahead" as const }));
    const names = placeRows(stops.map((s) => ({ from: x(s.from), to: x(s.to), kind: s.kind, name: s.event.title, time: "", start: "", place: "", buttons: [deck.fmtTime(s.event.start)] })), { left: margin + side - 6, right: width - margin + 6, top: 0, bottom: 22 }, { most: 1, height: 22, sizes: [260, 190, 130, 84], side: 2, lean: 110 });
    return { ...d, y, stops, names };
  });
  return {
    x, range, at,
    drawing: (
      <>
        <path className="grid" d={Array.from({ length: range[1] - range[0] + 1 }, (_, i) => `M${x(range[0] + i)} ${top}V${foot}`).join("")} />
        {rows.map((r) => <g key={r.y}><Track width={width} y={r.y} deep={5} /><Platforms stops={r.stops} y={r.y} h={6} x={x} /></g>)}
      </>
    ),
    list: (
      <ol className="week" aria-label="Next 7 days">
        {rows.map((r, i) => (
          <li key={r.name} style={{ top: r.y }}>
            <p className={cn("name", !i && "first")} style={{ left: margin, width: side - 14 }}>
              <span>{low ? r.name.replace(/, \w+/, "") : r.name}</span>
              {r.allDay.length > 0 && <Menu title={`All day: ${r.allDay.map((e) => e.title).join(", ")}`} label={<><span className="sr-only">{r.name}, </span>all day</>}>{r.allDay.map((e, j) => <button key={j} type="button" onClick={() => onOpen(e)}>{e.title}</button>)}</Menu>}
              {!r.timed.length && !r.allDay.length && <span className="sr-only">Free</span>}
            </p>
            {r.stops.length > 0 && (
              <ol>
                {r.names.plates.map((name) => {
                  const { event, kind } = r.stops[name.i];
                  const said = `${event.title}, ${deck.fmtRange(event.start, event.end)}`;
                  return (
                    <li key={name.i}>
                      <button type="button" className={kind} style={{ left: name.x, width: name.w }} title={said} aria-label={said} onClick={() => onOpen(event)}>
                        <span>{name.lines[0]}</span>
                        {name.buttons && <small>{deck.fmtTime(event.start)}</small>}
                      </button>
                    </li>
                  );
                })}
              </ol>
            )}
            {r.names.more && (
              <div className="others" style={{ left: r.names.more.x, width: r.names.more.w }}>
                <Menu title={`More meetings, ${r.name}`} label={<>{r.names.rest.length} more<span className="sr-only">, {r.name}</span></>}>
                  {r.names.rest.map((j) => <button key={j} type="button" onClick={() => onOpen(r.stops[j].event)}><span className="num flex-none text-muted">{deck.fmtTime(r.stops[j].event.start)}</span>{r.stops[j].event.title}</button>)}
                </Menu>
              </div>
            )}
          </li>
        ))}
      </ol>
    ),
  };
}

/** The picture between the head and the signs. */
export function CalendarCity(props: CalendarProps) {
  const { day, view, onView, onOpen, onPrepare } = props;
  const size = useWindowSize();
  const { width } = size;
  const [k, margin] = [cityScale(size), marginOf(size)];
  const city = useCity();
  const small = Math.max(0, 1 - k);
  const high = heroHeight(k);
  // A low window gives the plates more of the sky and of the ground.
  const foot = high - Math.round(52 - small * 20);
  const rail = Math.round(252 * k - small * (view === "week" ? 115 : 30));
  const deep = Math.max(24, Math.round(34 * k));
  const scale = 1.8 * k;
  const words = margin + (small ? 610 : 640 * k);
  const street = useMemo(() => buildStreet(city.lots, width / k, { words: words / k, low: Math.max(60, (rail - 106) / k - 20) }), [city.lots, width, k, words, rail]);

  const none = without(props);
  const hung = { left: margin, right: width - margin, top: rail + deep + Math.round(10 * Math.max(0.8, k)), bottom: foot - 8 };
  const hour = (h: number) => hourX(h, day.range, width, margin);
  const plates = useDayPlates({ day, x: hour, box: hung, k, left: rail + deep, onOpen, onPrepare });
  const week = view === "week" ? weekTracks({ day, width, margin, top: rail, foot, low: k < 0.8, onOpen }) : null;
  const x = week?.x ?? hour;
  const range = week?.range ?? day.range;
  const now = hourOf(day.now, day.now);
  const wide = none && Math.min(width - 2 * margin, Math.max(260, Math.ceil(Math.max(measure(none.say, 22) + (day.state === "loading" ? 28 : 0), Math.min(420, measure(none.wide ?? "", 15))) + 36)));
  // A pylon needs room for its head: behind a plate only its leg goes down.
  const reach = Math.max(13, 22 * k);
  const hours = Array.from({ length: range[1] - range[0] + 1 }, (_, i) => x(range[0] + i));
  const covered = (at: number) => (wide ? [{ x: margin, w: wide }] : plates.plates).some((p) => p.x < at + reach + 2 && p.x + p.w > at - reach - 2);
  const facts = none ? [] : week ? [weekFacts(weekOf(day))] : dayFacts(day);
  const over = !week && !none && !day.current && !day.next && day.later;

  return (
    <section aria-label={week ? "Next 7 days" : "Today"} className={cn("picture calendar-city", view)} style={{ height: high, "--ground": `${foot}px` } as CSSProperties}>
      <svg className="city" width={width} height={high} aria-hidden="true">
        <g className="back" transform={`translate(0 ${rail}) scale(${k})`}><Houses street={street} behind={city.behind} /></g>
        <path className="ground" d={`M0 ${foot}H${width}`} />
        {week ? week.drawing : (
          <>
            <g className="track"><path className="girder edge" d={hours.filter(covered).map((h) => pylon(h, rail + deep, foot, 4)).join("")} /></g>
            <Track width={width} y={rail} deep={deep} foot={foot} reach={reach} pylons={hours.filter((h) => !covered(h))} />
            <path className="hangers" d={wide ? `M${margin + 30} ${rail + deep}V${hung.top}M${margin + wide - 30} ${rail + deep}V${hung.top}` : plates.hangers} />
            <Shelters stops={stopsOf(day)} y={rail} x={x} k={k} />
          </>
        )}
        <Train x={x(now)} y={rail} k={week ? Math.max(0.86, 1.2 * k) : scale} />
        {week ? <Platforms stops={stopsOf(day)} y={rail} h={6} x={x} /> : <Platforms stops={stopsOf(day)} y={rail} h={12 * k} x={x} />}
        <path className="now" d={`M${x(now)} ${foot}v${high - foot - 20}`} />
      </svg>
      <i data-track style={{ top: rail }} />
      <h1 className="sr-only">Calendar & tasks</h1>
      <div className="when">
        <p className="clock"><time>{deck.fmtTime(day.now)}</time> {day.now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}</p>
        <Controls day={day} view={view} onView={onView} />
        <div className="sky">
          {!week && <AllDay events={day.allDay} room={(size.height < 720 ? width - 2 * margin - 530 : width - 2 * margin) / (over ? 2 : 1)} onOpen={onOpen} />}
          {over && <span className="later"><Later e={over} now={day.now} onOpen={onOpen} /></span>}
          {facts.map((f) => <span key={f}>{f}</span>)}
        </div>
      </div>
      {!week && (
        <ul className="notes" aria-hidden="true" style={{ top: rail, height: deep }}>
          {notesOf(day, x).map((n) => <li key={n.key} className={n.tone} style={{ left: n.x }}>{n.text}</li>)}
        </ul>
      )}
      {none ? (
        <div className="plate none" style={{ left: week ? x(range[0]) : margin, top: hung.top, width: wide! }} role={day.state === "loading" ? "status" : undefined}>
          <p className="what">{day.state === "loading" && <Spinner className="mr-2.5 inline" />}{day.state === "down" ? <Status tone="bad">{none.say}</Status> : none.say}</p>
          {none.more && <div>{none.more}</div>}
        </div>
      ) : !week && plates.list}
      {week && day.state === "ready" && week.list}
      <Hours range={range} x={x} now={now} end={width - 10 /* its scrollbar */} />
    </section>
  );
}

/** One meeting in the lists of a phone. */
function Line({ e, id, day, onOpen, children }: { e: Event; id?: string; day: Day; onOpen: (e: Event) => void; children?: ReactNode }) {
  const now = e.start <= day.now && e.end > day.now && !deck.isAllDay(e);
  const place = deck.whereOf(e);
  return (
    <li data-key={id} className={cn(now && "now", e.end <= day.now && "past", e.kind === "Block" && "held")}>
      <button type="button" className="row" onClick={() => onOpen(e)}>
        <span className="at num">{deck.isAllDay(e) ? "All day" : deck.fmtTime(e.start)}</span>
        <span className="min-w-0 flex-1">
          <b>{e.title}</b>
          <small>{deck.isAllDay(e) ? place : [now ? `until ${deck.fmtTime(e.end)}` : e.end > e.start && `to ${deck.fmtTime(e.end)}`, place, e.end <= day.now && "over"].filter(Boolean).join(", ")}</small>
          {now && <small className="left">{deck.durLabel(deck.minutesBetween(day.now, e.end))} left</small>}
          {children && nextOf(day).includes(e) && soonOf(e, day.now) && <small className="text-text">{soonOf(e, day.now)}</small>}
        </span>
      </button>
      {children}
    </li>
  );
}

/** The day, or the next 7 days, as a list. */
export function CalendarList(props: CalendarProps) {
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
    <section className="day-list" aria-label={view === "day" ? "Today" : "Next 7 days"}>
      <div className="when">
        <Controls day={day} view={view} onView={onView} />
        <p>{day.now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}</p>
        {!none && <p>{view === "week" ? weekFacts(week) : dayFacts(day).join(". ")}</p>}
        {view === "day" && <p><AllDay events={day.allDay} onOpen={onOpen} /></p>}
      </div>
      {none && <div className="py-3" role={day.state === "loading" ? "status" : undefined}><p>{day.state === "loading" && <Spinner className="mr-2.5 inline" />}{day.state === "down" ? <Status tone="bad">{none.say}</Status> : none.say}</p>{none.more && <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-3 text-muted">{none.more}</div>}</div>}
      {!none && view === "day" && (
        <ol {...kept}>
          {stops.map((s, i) => {
            const e = s.event;
            const from = booked;
            booked = Math.max(booked, s.to);
            const free = (s.from - from) * 60 >= 15 && `${deck.durLabel((s.from - from) * 60)} free`;
            const buttons = s.kind === "now" || next.includes(e);
            return [
              free && <li key={`${keys[i]} free`} className="free"><span>{free}</span></li>,
              <Line key={keys[i]} id={keys[i]} e={e} day={day} onOpen={onOpen}>
                {buttons && (e.url || (next.includes(e) && onPrepare)) && <div className="does">{e.url && <Join e={e} main={e === lead} />}{next.includes(e) && onPrepare && <Button aria-label={`Prepare for ${e.title}`} onClick={() => onPrepare(e)}>Prepare</Button>}</div>}
              </Line>,
            ];
          })}
        </ol>
      )}
      {!none && view === "day" && !day.next && !day.current && day.later && <p className="pt-3 text-muted"><Later e={day.later} now={day.now} onOpen={onOpen} /></p>}
      {!none && view === "week" && week.map((d) => (
        <section key={d.name}>
          <h2>{d.name}</h2>
          {d.timed.length + d.allDay.length === 0 ? <p className="text-muted">Free</p> : <ol>{[...d.allDay, ...d.timed].map((e, i) => <Line key={i} e={e} day={day} onOpen={onOpen} />)}</ol>}
        </section>
      ))}
    </section>
  );
}
