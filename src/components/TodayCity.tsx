// The city on top of Today: the projects as houses, the day as the track in front of them, and both in words.

import { useMemo, type CSSProperties } from "react";
import { Link, useNavigate } from "react-router-dom";
import { boardSize, buildStreet, hourX, placeBoards, placeNames, type Lot, type Rect } from "../lib/city";
import { useCity } from "../lib/cityData";
import { headline, sayDay, sayNext, signOf, stopsOf, useDay, type Stop } from "../lib/day";
import * as deck from "../lib/deck";
import { cityScale, heroHeight, isPhone, marginOf, useWindowSize } from "../lib/frame";
import { Boards, Houses, Platforms, Poles, signSize, TallSign, Track, Train, useTip } from "./City";
import { AskField } from "./Layout";
import { cn, TryAgain } from "./ui";

type Day = ReturnType<typeof useDay>;
type City = ReturnType<typeof useCity>;

const hourOf = (d: Date) => d.getHours() + d.getMinutes() / 60;
const fmtHour = (h: number) => `${h % 12 || 12} ${h % 24 < 12 ? "AM" : "PM"}`;
/** With more live projects than this only those where something waits carry their name. */
const NAMED = 10;

/** The street, its boards and the tall sign for a picture this wide, in units of the street and in pixels. */
function useStreet(lots: readonly Lot[], { width, k, ground, words, low, signed, avoid }: { width: number; k: number; ground: number; words: number; low: number; signed: false | number; avoid: Rect[] }) {
  const street = useMemo(() => buildStreet(lots, width / k, { words: words / k, low, sign: signed ? signSize(k, signed) : null }), [lots, width, k, words, low, signed]);
  const sign = street.sign && { x: street.sign.x * k, y: ground + street.sign.y * k, w: street.sign.w * k, h: street.sign.h * k };
  const all = lots.filter((l) => l.lit || l.needs || l.running).length <= NAMED;
  const boards = placeBoards(street, new Set(street.houses.filter((h) => h.needs || (all && h.lit)).map((h) => h.id)), { k, ground, avoid: sign ? [...avoid, sign] : avoid });
  return { street, sign, boards };
}

/** How many sessions the picture shows, and what a lit window is. */
function Count({ city: { projects, loading, error, reload, sessions, quiet, behind, countedAt }, drawn }: { city: City; drawn: number }) {
  if (loading && !projects) return <p className="count">Reading your projects…</p>;
  if (error && !projects) return <p className="count">Your projects couldn't load. <TryAgain label="Try again to load the projects" onRetry={reload} /></p>;
  if (!projects?.length) return <p className="count">No projects yet. Each one you open with Claude Code gets a building here.</p>;
  return (
    <p className="count">
      {drawn < sessions ? `${drawn} of ` : ""}{sessions} {sessions === 1 ? "session" : "sessions"} in the last 7 days{sessions > 0 && ", one lit window each"}{countedAt && Date.now() - countedAt > 3_600_000 && `, counted at ${deck.fmtTime(new Date(countedAt))}`}
      {quiet > 0 && <span className="behind">{quiet} quiet {quiet === 1 ? "project stands" : "projects stand"} dark{behind > 0 && " behind"}</span>}
    </p>
  );
}

const timeOf = ({ kind, event }: Stop) => (kind === "now" ? `now, until ${deck.fmtTime(event.end)}` : deck.fmtTime(event.start));

/** The names of the meetings under their platforms. Those without room are still there for a screen reader. */
function Stops({ day, x, width, margin }: { day: Day; x: (hour: number) => number; width: number; margin: number }) {
  const stops = stopsOf(day);
  // Those that begin together share one place on the track, and so one name.
  const titleOf = (s: Stop) => {
    const more = stops.filter((o) => o.from === s.from && o.kind === s.kind).length - 1;
    return more ? `${s.event.title} and ${more} more` : s.event.title;
  };
  const [left, right] = [margin, width - margin];
  const now = day.now.getTime();
  const names = placeNames(stops.map((s) => ({ x: x(s.from), title: titleOf(s), time: timeOf(s), rank: s.kind === "now" ? 0 : Math.abs(s.event.start.getTime() - now) * (s.kind === "past" ? 1e6 : 1) + 1 })), left, right);
  const text = day.state === "off" ? <>Connect your calendar to see your day here. <Link to="/settings?tab=calendar" className="link">Calendar settings</Link></>
    : day.state === "down" ? <><TryAgain label="Try again to load the calendar" onRetry={day.reload} /> <Link to="/settings?tab=calendar" className="link ml-4">Calendar settings</Link></>
    : day.state === "ready" && !day.next && !day.current && day.later ? `${deck.dueLabel(day.later.start, day.now)}: ${day.later.title}` : null;
  return (
    <>
      {!text && names.every((n) => n.x > left + 54) && <span className="hour" style={{ left }} aria-hidden="true">{fmtHour(day.range[0])}</span>}
      {names.every((n) => n.x + n.w < right - 54) && <span className="hour" style={{ right: `calc(100% - ${right}px)` }} aria-hidden="true">{fmtHour(day.range[1])}</span>}
      {text && <p className="stop none truncate" style={{ left, maxWidth: right - left }}>{text}</p>}
      {stops.length > 0 && (
        <ol aria-label="Meetings today">
          {stops.map((s, i) => {
            const name = names.find((n) => n.i === i);
            const { title, start, end } = s.event;
            const says = `${title}, ${s.kind === "now" ? "now, " : ""}${deck.fmtRange(start, end)}`;
            return (
              <li key={i}>
                {name ? (
                  <Link to="/deck" className={cn("stop", s.kind)} style={{ left: name.x }} title={title} aria-label={says}>
                    {name.lines[0]}
                    {name.lines[1] ? <><br />{name.lines[1]}, <small>{timeOf(s)}</small></> : <><br /><small>{timeOf(s)}</small></>}
                  </Link>
                ) : <span className="sr-only">{says}</span>}
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}

function Wide() {
  const size = useWindowSize();
  const day = useDay();
  const city = useCity();
  const navigate = useNavigate();
  const { width } = size;
  const [k, margin] = [cityScale(size), marginOf(size)];
  const ground = Math.round(484 * k);
  const rail = ground - Math.round(48 * k);
  // The words at the left, and what is drawn under them stays below the field.
  const field = { top: 11 + 237 * k, height: Math.max(34, 48 * k) };
  const words = margin + Math.max(360, 512 * k);
  const low = Math.floor((ground - field.top - field.height - 8) / k) - 20;
  const { street, sign, boards } = useStreet(city.lots, {
    width, k, ground, words, low, signed: !!signOf(day) && 170,
    avoid: [{ x: 0, y: 0, w: words, h: field.top + field.height }, { x: margin + 526 * k, y: 20, w: width < 1400 ? 0 : 350, h: 46 }, { x: width - 480, y: 0, w: 480, h: 42 }],
  });
  const { onHover, poles, tip } = useTip(street, boards, { k, ground });
  const x = (hour: number) => hourX(hour, day.range, width, margin);
  const say = sayDay(day);
  const { size: big, lines } = headline(say);
  return (
    <div className="picture today-city" style={{ height: heroHeight(k), "--ground": `${ground}px`, "--big": `${big}px` } as CSSProperties}>
      <svg className="city" width={width} height={heroHeight(k)} aria-hidden="true">
        <g transform={`translate(0 ${ground}) scale(${k})`}>
          <Houses street={street} behind={city.behind} onPick={(id) => navigate(`/projects/${encodeURIComponent(id)}`)} onHover={onHover} />
        </g>
        <Poles boards={[...boards, ...poles]} />
        {sign && <TallSign at={sign} day={day} arm={5 * k} />}
        <path className="ground" d={`M0 ${ground}H${width}`} />
        <Track width={width} y={rail} deep={Math.max(8, Math.round(13 * k))} foot={ground} reach={15 * k} pylons={Array.from({ length: day.range[1] - day.range[0] + 1 }, (_, i) => x(day.range[0] + i))} />
        <Train x={x(hourOf(day.now))} y={rail} k={Math.max(0.8, 1.1 * k)} />
        <Platforms stops={stopsOf(day)} y={rail} h={7 * Math.max(0.8, k)} x={x} />
      </svg>
      <i data-track style={{ top: rail }} />
      <p className="clock"><time>{deck.fmtTime(day.now)}</time> {day.now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}</p>
      <h1 title={say.join(" ")}><span className="sr-only">Today: {say.join(" ")}</span><span aria-hidden="true">{lines.map((l, i) => <span key={i}>{l}</span>)}</span></h1>
      <AskField />
      <Count city={city} drawn={street.houses.reduce((n, h) => n + h.lit, 0)} />
      <Boards boards={boards} street={street} />
      {tip}
      <Stops day={day} x={x} width={width} margin={margin} />
    </div>
  );
}

/** The two or three houses that matter most, and two hours of track. */
function Narrow() {
  const { width } = useWindowSize();
  const day = useDay();
  const city = useCity();
  const navigate = useNavigate();
  const k = Math.min(1, Math.max(0.68, width / 520));
  const none = !city.loading && !city.projects?.length;
  const ground = none ? 188 : Math.round(54 + 400 * k);
  const rail = ground - 34;
  const lots = useMemo(() => [...city.lots].filter((l) => l.lit || l.needs || l.running).sort((a, b) => Number(b.running) + b.needs - Number(a.running) - a.needs || b.lit - a.lit).slice(0, 3), [city.lots]);
  const { street, sign, boards } = useStreet(lots, { width, k, ground, words: 0, low: 0, signed: !!signOf(day) && 210, avoid: [{ x: 0, y: 0, w: boardSize("Wednesday, September 23", 0, 400).w + 20, h: 62 }] });
  const now = hourOf(day.now);
  const from = Math.floor(now) - (now % 1 < 0.5 ? 1 : 0);
  const x = (hour: number) => 20 + ((hour - from) / 2) * (width - 40);
  const say = sayDay(day);
  const next = day.current && sayNext(day);
  return (
    <div className="picture today-city" style={{ "--ground": `${ground}px` } as CSSProperties}>
      <svg className="city" width={width} height={ground + 1} aria-hidden="true">
        <g transform={`translate(0 ${ground}) scale(${k})`}>
          <Houses street={street} behind={Math.min(city.behind, 8)} onPick={(id) => navigate(`/projects/${encodeURIComponent(id)}`)} />
        </g>
        <Poles boards={boards} />
        {sign && <TallSign at={sign} day={day} arm={5 * k} />}
        <path className="ground" d={`M0 ${ground}H${width}`} />
        <Track width={width} y={rail} deep={11} foot={ground} pylons={[from, from + 1, from + 2].map(x)} />
        <Train x={x(now)} y={rail} k={1.08} />
        <Platforms stops={stopsOf(day).filter((s) => s.to > from - 1 && s.from < from + 3)} y={rail} h={7} x={x} />
      </svg>
      <i data-track style={{ top: rail }} />
      <p className="clock"><time>{deck.fmtTime(day.now)}</time><br />{day.now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}</p>
      {!city.projects?.length && <Count city={city} drawn={0} />}
      <Boards boards={boards} street={street} />
      <div className="say">
        <h1><span className="sr-only">Today: </span><span>{say[0]}</span> <span>{say[1]}</span></h1>
        {next && <p>{next[0]}<br /><small>{deck.fmtTime(day.next!.start)}</small></p>}
        {day.state === "off" && <p>Connect your calendar to see your day here. <Link to="/settings?tab=calendar" className="link">Calendar settings</Link></p>}
        {day.state === "down" && <p><TryAgain label="Try again to load the calendar" onRetry={day.reload} /> <Link to="/settings?tab=calendar" className="link ml-4">Calendar settings</Link></p>}
      </div>
    </div>
  );
}

export const TodayCity = () => (isPhone(useWindowSize()) ? <Narrow /> : <Wide />);
