// The city as a map: every project a house with its name and its open work, cables between those that belong together,
// and on the track the days that were recorded. The street and its cables come from lib/city.ts and lib/mapCity.ts.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Maximize2, Minus, Plus } from "lucide-react";
import { buildStreet, HILL, measure, placeBoards, plate, platform, relight, type Lot, type Rect, type Street } from "../lib/city";
import { sayDay, signOf, useDay } from "../lib/day";
import { fmtTime } from "../lib/deck";
import { formatStamp } from "../lib/format";
import { cityScale, heroHeight, marginOf, useWindowSize } from "../lib/frame";
import { hangCables, knob } from "../lib/mapCity";
import type { GraphEdge, GraphNode } from "../lib/continuity/knowledgeGraph";
import { Houses, Poles, signSize, TallSign, Track, Train } from "./City";
import { PlacePages } from "./Layout";
import { cn, Here, IconButton, Mark, TryAgain } from "./ui";

/** Told apart by pattern, never by colour. `says` is the key, `reads` the sentence for screen readers. */
const LINKS: Record<GraphEdge["kind"], { dash?: string; says: string; reads: string }> = {
  saved: { says: "Saved link", reads: "is linked to" },
  depends: { says: "Depends on", reads: "depends on" },
  ai: { dash: "1 6", says: "AI match", reads: "is an AI match for" },
  shared: { dash: "10 4 2 4", says: "Shared work", reads: "shares work with" },
  timing: { dash: "6 5", says: "Worked on within 1 hour", reads: "was worked on within 1 hour of" },
};
/** With more houses than this only the chosen one, its neighbours and those where something waits carry their name. */
const NAMED = 10;

export interface House extends GraphNode {
  /** The line under its name: "6 open". */
  note: string;
  /** Its lit windows at the chosen moment of the past. */
  past?: number;
  /** Doesn't match the search, the kind of work or the neighbours. */
  off?: boolean;
}

export interface MapCityProps {
  /** What stands in the street now. In the past it keeps its place. */
  lots?: readonly Lot[];
  houses?: ReadonlyMap<string, House>;
  behind?: number;
  /** Why there are no windows yet: the sessions are still being read, or couldn't be. */
  sessions?: { loading: boolean; error?: string | null; reload: () => void };
  edges?: readonly GraphEdge[];
  lit?: (e: GraphEdge) => boolean;
  /** Linked projects side by side: the pairs that stand together. */
  links?: readonly (readonly [string, string])[];
  chosen?: string;
  onPick?: (id: string) => void;
  time?: { ticks: number[]; at?: number; now: number; move: (value: number) => void };
  /** The field and the kinds of work, under the names of the pages. */
  children?: ReactNode;
}

/** Where the row of words over the picture is free: right of the field, left of the states. */
function useFree(): [left: number, right: number] {
  const { width } = useWindowSize();
  const [free, setFree] = useState<[number, number]>([0, 0]);
  useLayoutEffect(() => {
    const [ask, states] = [".top .ask", ".top .states"].map((s) => document.querySelector(s));
    if (!ask || !states) return;
    const read = () => {
      if (ask.closest(".docked")) return; // up there it is another row
      const now: [number, number] = [ask.getBoundingClientRect().right + 34, states.getBoundingClientRect().left - 14];
      setFree((old) => (old[0] === now[0] && old[1] === now[1] ? old : now));
    };
    read();
    const watch = new ResizeObserver(read);
    watch.observe(states);
    return () => watch.disconnect();
  }, [width]);
  return free;
}

/** How many sessions the picture shows, in as many words as there is room for. */
function caption({ lots, drawn, sessions, behind, at, linked }: { linked: boolean; lots: readonly Lot[]; drawn: number; sessions?: MapCityProps["sessions"]; behind: number; at?: number }): string[] {
  if (!lots.length || (sessions && !sessions.error && sessions.loading)) return [];
  const all = lots.reduce((n, l) => n + l.lit, 0);
  const said = `${drawn < all ? `${drawn} of ` : ""}${all} ${all === 1 ? "session" : "sessions"} in the ${at === undefined ? "last 7 days" : `7 days before ${formatStamp(at)}`}`;
  const each = all ? ", one lit window each" : "";
  return [`${said}${each}${linked ? ". A cable links two projects." : ""}`, `${said}${each}`, said,
    ...(behind ? [`${behind} quiet ${behind === 1 ? "project stands" : "projects stand"} dark behind`] : [])];
}

export function MapCity({ lots = [], houses = new Map(), behind = 0, sessions, edges = [], lit = () => false, links, chosen, onPick, time, children }: MapCityProps) {
  const size = useWindowSize();
  const day = useDay();
  const { width } = size;
  const [k, margin] = [cityScale(size), marginOf(size)];
  const ground = Math.round(484 * k);
  const rail = ground - Math.round(48 * k);
  const words: Rect = { x: 0, y: 0, w: margin + Math.max(492, 492 * k) + 14, h: 11 + 215 * k + 34 };
  // Room for a board between the words and the houses under them.
  const low = Math.floor((ground - words.h - 62) / k) - HILL;
  // And for one between the head and the tallest house.
  const high = Math.floor((ground - 106) / k) - HILL;
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState(0);
  const signed = !!signOf(day);

  const { street, more } = useMemo(() => {
    const street = buildStreet(lots, (width * zoom) / k, { words: words.w / k, low, high, sign: signed ? signSize(k) : null, room: 62 / k, links });
    // Few houses don't fill a wider street: it ends where they do.
    const spare = Math.max(0, Math.min(street.houses[0]?.x ?? 0, street.width - width / k));
    return {
      more: street.houses.length > 1 && street.houses[0].x < 1,
      street: !spare ? street : { ...street, width: street.width - spare, houses: street.houses.map((h) => ({ ...h, x: h.x - spare })), sign: street.sign && { ...street.sign, x: street.sign.x - spare } },
    };
  }, [lots, width, zoom, k, words.w, low, high, signed, links]);
  const past = time?.at !== undefined;
  // In the past every house keeps its place and its size, only its light is another one.
  const shown: Street = useMemo(() => ({ ...street, houses: street.houses
    .map((h) => (past ? relight({ ...h, needs: 0, running: false }, houses.get(h.id)?.past ?? 0) : h))
    .map((h) => (h.crowned ? { ...h, kit: "" } : h)) }), [street, past, houses]); // an antenna would stand between the board and the cables

  // The words over the city and what is free beside them.
  const [ask, states] = useFree();
  const free = useMemo(() => [Math.max(ask, words.w + 14), states] as const, [ask, words.w, states]);
  const drawn = shown.houses.reduce((n, h) => n + h.lit, 0);
  const said = caption({ lots: past ? lots.map((l) => ({ ...l, lit: houses.get(l.id)?.past ?? 0 })) : lots, drawn, sessions, behind: behind + street.dropped.length, at: time?.at, linked: edges.length > 0 });
  const fits = (text: string) => measure(text, 15) <= free[1] - free[0];
  const first = said.slice(0, 3).find(fits);
  const line = [first, first && said[3] && fits(said[3]) ? said[3] : undefined].filter((t): t is string => !!t);

  // Boards, the sign and the cables find their places together: the sign gives way to the chosen house's board and to a cable's end.
  const wide = Math.max(width, Math.floor(street.width * k));
  const scene = useMemo(() => {
    const near = new Set(edges.flatMap((e) => (e.from === chosen ? [e.to] : e.to === chosen ? [e.from] : [])));
    const named = new Set(shown.houses.filter((h) => shown.houses.length <= NAMED || h.id === chosen || h.needs || (near.has(h.id) && !houses.get(h.id)?.off)).map((h) => h.id));
    const note = (id: string) => { const h = houses.get(id); return h ? measure(h.note, 14) + (h.attention ? 19 : 0) + (h.current ? 19 : 0) : 0; };
    const overhead: Rect[] = [words, { x: 0, y: 0, w: wide, h: zoom > 1 ? 46 : 0 },
      { x: free[0] - 10, y: 0, w: line.length ? Math.max(...line.map((t) => measure(t, 15))) + 20 : 0, h: 24 + 21 * line.length }, { x: free[1], y: 0, w: width, h: 46 }];
    const draw = (sign: Rect | null) => {
      // Low houses in a row can be too narrow for their names: then the boards go from left to right, if that shows more of them.
      const [tall, row] = [false, true].map((inRow) => placeBoards(shown, named, { k, ground, avoid: sign ? [...overhead, sign] : overhead, first: chosen, inRow, note }));
      const names = (list: typeof tall) => list.filter((b) => b.lines.length).length;
      const boards = names(row) > names(tall) ? row : tall;
      const cables = hangCables(edges, lit, { street: shown, k, ground, boards, sign, words, top: line.length ? 24 + 21 * line.length : 48 });
      return { sign, boards, cables, note };
    };
    const at = !past && street.sign && { x: street.sign.x * k, y: ground + street.sign.y * k, w: street.sign.w * k, h: street.sign.h * k };
    const all = draw(at || null);
    const clear = all.boards.some((b) => b.id === chosen && b.lines.length) && !all.cables.some((c) => c.lit && c.blocked);
    return at && chosen && !clear ? draw(null) : all;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, edges, lit, chosen, houses, k, ground, wide, zoom, free, line.join("|"), words.w, words.h]);
  const { sign, boards, cables } = scene;

  // Moving along a street that is wider than the window.
  const most = Math.max(0, Math.round(street.width * k) - width);
  const clamp = (x: number) => Math.min(most, Math.max(0, Math.round(x)));
  const left = clamp(pan);
  const hold = useRef<{ id: string; part: number; x: number } | null>(null); // this point of this house stays where it is while the street grows
  const picture = useRef<HTMLDivElement>(null);
  function zoomBy(factor: number, x?: number) {
    const next = Math.min(4, Math.max(1, zoom * factor));
    if (next === zoom || (factor > 1 && !more)) return;
    const over = x === undefined ? street.houses.find((h) => h.id === chosen) : street.houses.find((h) => x + left < (h.x + h.w) * k) ?? street.houses[street.houses.length - 1];
    hold.current = over ? { id: over.id, part: x === undefined ? 0.5 : ((x + left) / k - over.x) / over.w, x: x ?? (over.x + over.w / 2) * k - left } : null;
    setZoom(next < 1.05 ? 1 : next);
  }
  const fit = () => { setZoom(1); setPan(0); };
  useLayoutEffect(() => {
    const at = hold.current && street.houses.find((h) => h.id === hold.current!.id);
    if (at) setPan(clamp((at.x + at.w * hold.current!.part) * k - hold.current!.x));
    hold.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [street]);
  const show = (id?: string) => {
    const at = most && street.houses.find((h) => h.id === id);
    if (!at) return;
    const [from, to] = [at.x * k, (at.x + at.w) * k];
    setPan((p) => (from - clamp(p) < words.w || to - clamp(p) > width - margin ? clamp((from + to - words.w - width) / 2) : p));
  };
  useEffect(() => { show(chosen); }, [chosen]); // eslint-disable-line react-hooks/exhaustive-deps
  const wheel = useRef(zoomBy);
  wheel.current = zoomBy;
  useEffect(() => {
    const el = picture.current!;
    // The plain wheel scrolls the page, the picture is part of it.
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      wheel.current(Math.exp(-Math.sign(e.deltaY) * 0.16), e.clientX);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  const drag = useRef<{ x: number; pan: number; on?: boolean } | null>(null);
  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || (!d.on && Math.abs(e.clientX - d.x) < 5)) return;
    if (!d.on) e.currentTarget.setPointerCapture?.(e.pointerId); // from here on it is no click on a house any more
    d.on = true;
    setPan(clamp(d.pan + d.x - e.clientX));
  }

  // The street is one stop for the keyboard, from there the arrows go from house to house.
  const [cursor, setCursor] = useState<string>();
  const [over, setOver] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const stop = [cursor, chosen].find((id) => shown.houses.some((h) => h.id === id)) ?? shown.houses[0]?.id;
  const pick = (id: string) => { setCursor(id); onPick?.(id); };
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.ctrlKey || e.metaKey || e.altKey || (e.target instanceof HTMLInputElement && e.target.type !== "range") || !shown.houses.length) return;
    const i = shown.houses.findIndex((h) => h.id === stop);
    const to = !(e.target as Element).closest?.("[role=option]") ? undefined
      : { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: shown.houses.length - 1 }[e.key];
    if (to !== undefined) (list.current!.children[Math.min(shown.houses.length - 1, Math.max(0, to))] as HTMLElement).focus({ preventScroll: true });
    else if (e.key === "+" || e.key === "=") zoomBy(1.3);
    else if (e.key === "-") zoomBy(1 / 1.3);
    else if (e.key === "0") fit();
    else return;
    e.preventDefault();
  }

  // Pointing at a house shows its board, also where there was no room for one.
  const tipOf = over && !boards.some((b) => b.id === over && b.lines.length) && shown.houses.find((h) => h.id === over);
  const tips = tipOf ? placeBoards({ ...shown, houses: [tipOf] }, new Set([tipOf.id]), { k, ground, note: scene.note }) : [];
  const off = useMemo(() => new Set([...houses.values()].filter((h) => h.off).map((h) => h.id)), [houses]);
  const layer = { transform: `translateX(${-left}px)` };
  const say = sayDay(day);
  const dark = cables.filter((c) => !c.lit), bright = cables.filter((c) => c.lit);
  const name = (id: string) => houses.get(id)?.label;

  return (
    <div ref={picture} className={cn("picture map-city", most > 0 && "wider")} style={{ height: heroHeight(k), "--ground": `${ground}px`, "--words": `${words.w}px`, "--under": `${words.h}px` } as CSSProperties}
      onKeyDown={onKey}
      onPointerDown={(e) => { if (e.button === 0 && most && !(e.target as Element).closest(".map-words, .map-time, .map-tools")) drag.current = { x: e.clientX, pan: left }; }}
      onPointerMove={move} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
      <h1 className="sr-only">Project map</h1>
      <svg className="city" width={width} height={heroHeight(k)} aria-hidden="true">
        <g style={layer}>
          <g transform={`translate(0 ${ground}) scale(${k})`}>
            <Houses street={shown} behind={behind + street.dropped.length} chosen={chosen ?? ""} dark={off} onPick={onPick && pick} onHover={setOver}>
              <g transform={`scale(${1 / k}) translate(0 ${-ground})`}><path className="mast" d={bright.map((c) => c.masts).join("")} /><Cables cables={dark} /></g>
            </Houses>
          </g>
          <Cables cables={bright} />
          {sign && <><path className="behind" d={plate(sign.x, sign.y, sign.w, sign.h, (14 * sign.w) / 86)} /><g opacity=".62"><TallSign at={sign} day={day} arm={5 * k} /></g></>}
          <Poles boards={[...boards, ...tips]} />
        </g>
        <path className="ground" d={`M0 ${ground}H${width}`} />
        <Days time={time} width={width} margin={margin} rail={rail} ground={ground} k={k} />
      </svg>
      <i data-track style={{ top: rail }} />
      <div className="map-layer" style={layer}>
        {/* The names over the houses, for the mouse. The keyboard and screen readers have the houses themselves. */}
        <div aria-hidden="true">
          {[...boards, ...tips.map((t) => ({ ...t, tip: true }))].map((b) => {
            const h = houses.get(b.id), needs = shown.houses.find((x) => x.id === b.id)!.needs;
            return (
              <button key={b.id} type="button" tabIndex={-1} className={cn("board", !b.lines.length && "bare", b.id === chosen && "on", h?.off && "off", "tip" in b && "tip")}
                style={{ left: b.x, top: b.y, width: b.w, height: b.h }} title={b.lines.length && b.lines.join("") === h?.label ? undefined : h?.label}
                onMouseDown={(e) => e.preventDefault()} onClick={() => pick(b.id)}>
                {b.lines.map((l, i) => <span key={i}>{l}</span>)}
                {!!b.lines.length && h && <small>{h.note}{h.attention && <Mark tone="warn" />}{h.current && <Here />}</small>}
                {needs > 0 && <b className="needs">{needs}</b>}
              </button>
            );
          })}
        </div>
        {!!shown.houses.length && (
          <ul ref={list} role="listbox" aria-label="Projects on the map" title="+ and - zoom, 0 shows the whole street">
            {shown.houses.map((h) => {
              const p = houses.get(h.id);
              return (
                <li key={h.id} role="option" tabIndex={h.id === stop ? 0 : -1} aria-selected={h.id === chosen}
                  aria-label={[h.name, p?.note, h.needs > 0 && `${h.needs} ${h.needs === 1 ? "needs" : "need"} you`, p?.attention && "blocked or waiting", p?.current && "working on", p?.off && "not in this view"].filter(Boolean).join(", ")}
                  style={{ left: h.x * k, top: ground - (h.h + HILL) * k, width: h.w * k, height: (h.h + HILL) * k - (ground - rail) }}
                  onFocus={() => { setCursor(h.id); setOver(h.id); show(h.id); }} onBlur={() => setOver(null)}
                  onClick={() => pick(h.id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); if (!e.repeat) pick(h.id); } }} />
              );
            })}
          </ul>
        )}
      </div>
      <div className="map-words">
        <p className="clock"><time>{fmtTime(day.now)}</time> <span className={cn("on", day.current && "text-cyan")} title={say.join(" ")}><span className="truncate">{say[0]}</span> {say[1]}</span></p>
        <PlacePages />
        {children}
      </div>
      {!!lots.length && sessions?.error ? <p className="map-count" style={{ left: free[0] }}>Sessions couldn't load. <TryAgain label="Try again to load the sessions" onRetry={sessions.reload} /></p>
        : line.length > 0 && <p className="map-count" style={{ left: free[0] }}>{line.map((t) => <span key={t}>{t}</span>)}</p>}
      {/* What had no room above is still said. */}
      <p className="sr-only">{[said[0], said[3]].filter((t) => t && !line.includes(t)).join(". ")}</p>
      {time && <TimeTrack {...time} width={width} margin={margin} rail={rail} ground={ground} k={k} />}
      {shown.houses.length > 1 && (
        <div className="map-tools" role="group" aria-label="Zoom">
          <IconButton title="Zoom out" disabled={zoom <= 1} onClick={() => zoomBy(1 / 1.3)}><Minus /></IconButton>
          <IconButton title="Zoom in" disabled={!more || zoom >= 4} onClick={() => zoomBy(1.3)}><Plus /></IconButton>
          <IconButton title="Fit map" disabled={zoom <= 1} onClick={fit}><Maximize2 /></IconButton>
        </div>
      )}
      <ul className="sr-only" aria-label="Links on the map">
        {edges.map((e, i) => <li key={i}>{name(e.from)} {e.label === "Possible dependency" ? "possibly " : ""}{LINKS[e.kind].reads} {name(e.to)}</li>)}
      </ul>
    </div>
  );
}

function Cables({ cables }: { cables: ReturnType<typeof hangCables> }) {
  if (!cables.length) return null;
  return (
    <g className={cn("cables", cables[0].lit && "lit-up")}>
      {!cables[0].lit && <path className="mast" d={cables.map((c) => c.masts).join("")} />}
      {cables.map((c, i) => <path key={i} data-kind={c.edge.kind} d={c.d} strokeDasharray={LINKS[c.edge.kind].dash} strokeLinecap={c.edge.kind === "ai" ? "round" : "butt"} />)}
      <path className="knob" d={cables.map((c) => c.head + c.ends.map((p) => knob(p)).join("")).join("")} />
    </g>
  );
}

// ---------------------------------------------------------------------------
// The track: from the first recorded moment to now
// ---------------------------------------------------------------------------

const HOUR = 3_600_000;
const HINT = "Take the train back to see the city as it was that day.";

/** The ruled hours or days between two moments, each with its figure as far as there is room. */
export function timeMarks(from: number, to: number, width: number): { at: number; text?: string }[] {
  const hours = (to - from) / HOUR, days = hours > 40, room = Math.max(1, width / 64);
  const every = days ? [1, 2, 7, 14].find((n) => hours / 24 / n <= room) ?? 30 : [1, 3, 6, 12].find((n) => hours / n <= room) ?? 24;
  const marks: { at: number; text?: string }[] = [];
  const d = new Date(from);
  d.setMinutes(0, 0, 0);
  if (days) d.setHours(0);
  for (;;) {
    if (days) d.setDate(d.getDate() + 1); else d.setHours(d.getHours() + 1);
    if (d.getTime() >= to) return marks;
    const nth = days ? marks.length : d.getHours();
    if (days || nth % every === 0) marks.push({ at: d.getTime(), text: nth % every ? undefined :
      d.getHours() ? fmtTime(d).replace(":00", "") : formatStamp(d.getTime()).split(", ")[0] });
  }
}

interface Scale { width: number; margin: number; rail: number; ground: number; k: number }
/** Where a moment lies on the track. */
const placeOn = ({ ticks, now }: NonNullable<MapCityProps["time"]>, { width, margin }: Scale) => (t: number) =>
  margin + Math.min(1, Math.max(0, (t - ticks[0]) / Math.max(1, now - ticks[0]))) * (width - 2 * margin);

/** The girder with a stop for every day, a tick for every recorded moment, and the train at the chosen one. */
function Days({ time, ...scale }: { time: MapCityProps["time"] } & Scale) {
  const { width, margin, rail, ground, k } = scale;
  const deep = Math.max(8, Math.round(13 * k));
  const x = time && placeOn(time, scale);
  const marks = time && x ? timeMarks(time.ticks[0], time.now, width - 2 * margin).filter((m) => m.text).map((m) => x(m.at)) : [];
  const stops = time ? [margin, ...marks.filter((m) => m > margin + 56)] : [];
  const nose = time && x ? x(time.at ?? time.now) : width - margin;
  const even = Array.from({ length: Math.ceil((width - margin) / (134 * k)) }, (_, i) => margin + i * 134 * k);
  return (
    <>
      <Track width={width} y={rail} deep={deep} foot={ground} reach={15 * k} pylons={stops.length > 2 ? [...stops, width - margin] : even} />
      {time && x && <path className="ticks" d={time.ticks.map((t) => `M${Math.round(x(t))} ${rail + 3}v${deep - 6}`).join("")} />}
      {stops.map((s) => <path key={s} className="stop past" d={platform(s, s + 48, rail, 7 * Math.max(0.8, k))} />)}
      <path className="stop now" d={platform(nose - 84 * Math.max(0.8, k), nose + 12, rail, 7 * Math.max(0.8, k))} />
      <Train x={nose} y={rail - 5 * Math.max(0.8, k)} k={Math.max(0.8, k)} />
    </>
  );
}

/** Everything that was recorded, from the first trace to now. A key goes from one moment to the next, a press picks the nearest. */
function TimeTrack({ ticks, at, now, move, ...scale }: NonNullable<MapCityProps["time"]> & Scale) {
  const { width, margin, rail, ground, k } = scale;
  const slider = useRef<HTMLInputElement>(null);
  const live = at === undefined;
  const x = placeOn({ ticks, now, move }, scale);
  const value = live ? ticks.length : Math.max(0, ticks.filter((t) => t <= at).length - 1);
  const nose = x(at ?? now);
  const top = rail - 4;
  function pick(e: PointerEvent<HTMLDivElement>) {
    const t = ticks[0] + ((e.clientX - margin) / (width - 2 * margin)) * (now - ticks[0]);
    const moments = [...ticks, now];
    const nearest = moments.reduce((best, m, i) => (Math.abs(m - t) < Math.abs(moments[best] - t) ? i : best), 0);
    if (nearest !== value) move(nearest);
  }
  // The day of each stop. The chosen moment gets its room first, then "Live", then the days from left to right.
  const end = width - margin - 44;
  const stamp = live ? "" : formatStamp(at);
  const stampW = measure(stamp, 15) + 4;
  const stampX = Math.max(margin, Math.min(end - stampW, nose - 36 - stampW / 2));
  const marks = timeMarks(ticks[0], now, width - 2 * margin).filter((m) => m.text).map((m) => ({ x: x(m.at), text: m.text! }));
  const next = marks.find((m) => m.x > margin + 56)?.x ?? end;
  const start = now - ticks[0] > 40 * HOUR ? formatStamp(ticks[0]).split(", ")[0] : [formatStamp(ticks[0]), fmtTime(new Date(ticks[0]))].find((t) => margin + measure(t, 15) + 12 < next) ?? "";
  let last = 0;
  const days = [{ x: margin, text: start }, ...marks].filter((m) => {
    const right = m.x + measure(m.text, 15);
    if (!m.text || m.x < last || right > end || (!live && right > stampX - 10 && m.x < stampX + stampW + 10)) return false;
    last = right + 12;
    return true;
  });
  return (
    <>
      <div className="map-time" style={{ top, height: ground + 30 - top }}
        onMouseDown={(e) => { if (!(e.target as Element).closest("button")) e.preventDefault(); }}
        onPointerDown={(e) => {
          if (e.button !== 0 || (e.target as Element).closest("button")) return;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          slider.current?.focus();
          pick(e);
        }}
        onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture?.(e.pointerId)) pick(e); }}>
        <input ref={slider} aria-label="Work timeline" type="range" min={0} max={ticks.length} value={value}
          aria-valuetext={live ? "Live" : stamp} onChange={(e) => move(e.target.valueAsNumber)} />
        <i className="nose" style={{ left: nose - 76 * Math.max(0.8, k), top: 0, width: 80 * Math.max(0.8, k), height: 40 * Math.max(0.8, k), marginTop: 5 - 40 * Math.max(0.8, k) }} />
        <div aria-hidden="true" style={{ top: ground + 8 - top }}>
          {days.map((d) => <span key={d.x} style={{ left: d.x }}>{d.text}</span>)}
          {!live && <span className="at" style={{ left: stampX }}>{stamp}</span>}
        </div>
        <button type="button" aria-pressed={live} style={{ right: `calc(100% - ${width - margin + 8}px)`, top: ground + 4 - top }} onClick={() => move(ticks.length)}>Live</button>
      </div>
      <p className="map-hint">{HINT}</p>
    </>
  );
}

/** What the cables and marks stand for. It only lists what is drawn. */
export function MapKey({ houses, edges, children }: { houses: readonly GraphNode[]; edges: readonly GraphEdge[]; children?: ReactNode }) {
  const drawn = new Set(edges.map((e) => e.kind));
  return (
    <ul className="map-key">
      {(Object.keys(LINKS) as GraphEdge["kind"][]).map((kind) => drawn.has(kind) && (
        <li key={kind}>
          <svg className="cables" viewBox="0 0 40 10" aria-hidden="true">
            <path d={`M3 5H${kind === "depends" ? 26 : 37}`} strokeDasharray={LINKS[kind].dash} strokeLinecap={kind === "ai" ? "round" : "butt"} />
            <path className="knob" d={`${knob({ x: 3, y: 5 })}${knob({ x: 37, y: 5 })}${kind === "depends" ? "M34 5L24 .5V9.5Z" : ""}`} />
          </svg>
          {LINKS[kind].says}
        </li>
      ))}
      {houses.some((n) => n.current) && <li><Here />Working on</li>}
      {houses.some((n) => n.attention) && <li><Mark tone="warn" />Blocked or waiting</li>}
      {children}
    </ul>
  );
}
