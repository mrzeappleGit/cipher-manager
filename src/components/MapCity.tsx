// A shelf of projects. Filtering and revisiting an earlier moment leave the cartridges in place.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Maximize2, Minus, Plus } from "lucide-react";
import { measure, type Lot } from "../lib/city";
import { fmtTime } from "../lib/deck";
import { formatStamp } from "../lib/format";
import { knob } from "../lib/mapCity";
import type { GraphEdge, GraphNode } from "../lib/continuity/knowledgeGraph";
import { CartridgeArt, cartridgeStyle, LabelArt } from "./CartridgeArt";
import { cn, Here, IconButton, Mark, TryAgain } from "./ui";

/** Told apart by pattern, never by colour. `says` is the key, `reads` the sentence for screen readers. */
const LINKS: Record<GraphEdge["kind"], { dash?: string; says: string; reads: string }> = {
  saved: { says: "Saved link", reads: "is linked to" },
  depends: { says: "Depends on", reads: "depends on" },
  ai: { dash: "1 6", says: "AI match", reads: "is an AI match for" },
  shared: { dash: "10 4 2 4", says: "Shared work", reads: "shares work with" },
  timing: { dash: "6 5", says: "Worked on within 1 hour", reads: "was worked on within 1 hour of" },
};

export interface House extends GraphNode {
  /** The line under its name: "6 open". */
  note: string;
  /** Its sessions at the chosen moment of the past. */
  past?: number;
  /** Doesn't match the search, the kind of work or the neighbours. */
  off?: boolean;
}

export interface MapCityProps {
  /** Projects on the shelf, in a stable order. */
  lots?: readonly Lot[];
  houses?: ReadonlyMap<string, House>;
  behind?: number;
  /** Why there are no counts yet: the sessions are still being read, or couldn't be. */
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

/** Keep connected groups together without changing the underlying project order. */
function ordered(lots: readonly Lot[], links: MapCityProps["links"]) {
  if (!links?.length) return lots;
  const groups = new Map(lots.map((l) => [l.id, l.id]));
  for (const [a, b] of links) {
    const first = groups.get(a), other = groups.get(b);
    if (first && other && first !== other) groups.forEach((group, id) => {
      if (group === other) groups.set(id, first);
    });
  }
  const rank = new Map(lots.map((l, i) => [groups.get(l.id), i]));
  return [...lots].sort((a, b) => rank.get(groups.get(a.id))! - rank.get(groups.get(b.id))!);
}

export function MapCity({ lots = [], houses = new Map(), behind = 0, sessions, edges = [], lit = () => false, links, chosen, onPick, time, children }: MapCityProps) {
  const picture = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(920);
  useLayoutEffect(() => {
    const el = picture.current!;
    const read = () => { if (el.clientWidth) setWidth(el.clientWidth); };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState(0);
  const past = time?.at !== undefined;
  const projects = useMemo(() => ordered(lots, links), [lots, links]);
  const count = (h: Lot) => past ? houses.get(h.id)?.past ?? 0 : h.lit;
  const all = lots.reduce((n, h) => n + count(h), 0);
  const base = Math.max(width < 650 ? 48 : 30, Math.min(168, (width - 24) / Math.max(1, lots.length)));
  const slot = Math.min(176, base * zoom);
  const wide = Math.max(width, 24 + projects.length * slot);
  const start = (wide - projects.length * slot) / 2;
  const middle = (i: number) => start + slot * (i + .5);
  const positions = new Map(projects.map((h, i) => [h.id, middle(i)]));
  const arcs = edges.flatMap((edge) => {
    const a = positions.get(edge.from), b = positions.get(edge.to);
    if (a == null || b == null) return [];
    const rise = Math.min(80, 18 + 55 * Math.abs(a - b) / Math.max(1, wide - slot));
    return [{ edge, a, b, rise, bright: lit(edge) }];
  }).sort((a,b) => Number(a.bright) - Number(b.bright));
  const most = wide - width;
  const clamp = (n: number) => Math.max(0, Math.min(most, n));
  const left = clamp(pan);
  const show = (id?: string) => {
    const at = id && positions.get(id);
    if (typeof at !== "number") return;
    setPan((p) => at - slot / 2 < clamp(p) || at + slot / 2 > clamp(p) + width ? clamp(at - width / 2) : clamp(p));
  };
  useLayoutEffect(() => { show(chosen); }, [chosen, width, projects]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the chosen project or the point under the pointer fixed when enlarging.
  const maxZoom = 176 / base;
  function zoomBy(factor: number, x?: number) {
    const next = Math.min(maxZoom, Math.max(1, zoom * factor));
    if (next === zoom) return;
    const focus = x ?? (chosen ? (positions.get(chosen) ?? wide / 2) - left : width / 2);
    const nextStart = Math.max(12, (width - projects.length * base * next) / 2);
    const offset = nextStart + (focus + left - start) * next / zoom - focus;
    setPan(Math.max(0, Math.min(24 + projects.length * base * next - width, offset)));
    setZoom(next);
  }
  const fit = () => { setZoom(1); setPan(0); };
  const wheel = useRef(zoomBy);
  wheel.current = zoomBy;
  useEffect(() => {
    const el = picture.current!;
    // The plain wheel scrolls the page, the picture is part of it.
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      wheel.current(Math.exp(-Math.sign(e.deltaY) * 0.16), e.clientX - el.getBoundingClientRect().left);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  const drag = useRef<{ x: number; pan: number; on?: boolean } | null>(null);
  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || (!d.on && Math.abs(e.clientX - d.x) < 5)) return;
    if (!d.on) e.currentTarget.setPointerCapture?.(e.pointerId); // from here on it is no click on a cartridge any more
    d.on = true;
    setPan(clamp(d.pan + d.x - e.clientX));
  }

  // The shelf is one stop for the keyboard, from there the arrows go from project to project.
  const [cursor, setCursor] = useState<string>();
  const [over, setOver] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const stop = [cursor, chosen].find((id) => projects.some((h) => h.id === id)) ?? projects[0]?.id;
  const pick = (id: string) => { setCursor(id); onPick?.(id); };
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.ctrlKey || e.metaKey || e.altKey || (e.target instanceof HTMLInputElement && e.target.type !== "range") || !projects.length) return;
    const i = projects.findIndex((h) => h.id === stop);
    const to = !(e.target as Element).closest?.("[role=option]") ? undefined
      : { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: projects.length - 1 }[e.key];
    if (to !== undefined) (list.current!.children[Math.min(projects.length - 1, Math.max(0, to))] as HTMLElement).focus({ preventScroll: true });
    else if (e.key === "+" || e.key === "=") zoomBy(1.3);
    else if (e.key === "-") zoomBy(1 / 1.3);
    else if (e.key === "0") fit();
    else return;
    e.preventDefault();
  }

  const name = (id: string) => houses.get(id)?.label;
  const active = projects.find((p) => p.id === (over ?? chosen));
  const compact = slot < 108;
  return (
    <div ref={picture} className="map-city" onKeyDown={onKey}>
      {children && <div className="map-filters">{children}</div>}
      {!!lots.length && <div className="journal-night map-shelf">
        <div className="map-toolbar">
          <div>
            {sessions?.error ? <p>Sessions couldn't load. <TryAgain label="Try again to load the sessions" onRetry={sessions.reload} /></p>
              : <p>{sessions?.loading ? "Reading sessions…" : <>{all} {all === 1 ? "session" : "sessions"} in the {time?.at === undefined ? "last 7 days" : "7 days before " + formatStamp(time.at)}</>}</p>}
            {behind > 0 && <small>{behind} other {behind === 1 ? "project" : "projects"} available in search</small>}
          </div>
          {projects.length > 1 && <div className="map-tools" role="group" aria-label="Zoom">
            <IconButton title="Zoom out" disabled={zoom <= 1} onClick={() => zoomBy(1 / 1.3)}><Minus /></IconButton>
            <IconButton title="Zoom in" disabled={zoom >= maxZoom} onClick={() => zoomBy(1.3)}><Plus /></IconButton>
            <IconButton title="Fit map" disabled={zoom <= 1} onClick={fit}><Maximize2 /></IconButton>
          </div>}
        </div>
        <div className={cn("map-window", most > 0 && "wider")}
          onPointerDown={(e) => { if (e.button === 0 && most) drag.current = { x: e.clientX, pan: left }; }}
          onPointerMove={move} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
          <div style={{ width: wide, transform: `translateX(${-left}px)` }}>
            {!!arcs.length && <svg width={wide} height={88} className="map-arcs" aria-hidden="true">
              {arcs.map(({ edge, a, b, rise, bright }, i) => (
                <g key={i} className={bright ? "highlight" : ""}>
                  <path data-kind={edge.kind} d={`M${a} 82 C${a} ${82 - rise * 1.33}, ${b} ${82 - rise * 1.33}, ${b} 82`}
                    fill="none" stroke="currentColor" strokeDasharray={LINKS[edge.kind].dash} strokeLinecap={edge.kind === "ai" ? "round" : "butt"} />
                  <circle cx={a} cy={82} r={3} fill="currentColor" />
                  {edge.kind === "depends" ? <path d={`M${b} 85l-5 -10h10z`} fill="currentColor" /> : <circle cx={b} cy={82} r={3} fill="currentColor" />}
                </g>
              ))}
            </svg>}
            <ul ref={list} role="listbox" aria-label="Projects on the map" title="+ and - zoom, 0 fits the map"
              className={compact ? "spines" : undefined} style={{ height: compact ? 152 : slot * 1.15 + 28 }}>
              {projects.map((h, i) => {
                const p = houses.get(h.id), needs = past ? 0 : h.needs;
                const style = cartridgeStyle(h.name);
                const label = [h.name, p?.note, needs > 0 && `${needs} ${needs === 1 ? "needs" : "need"} you`, p?.attention && "blocked or waiting",
                  p?.current && "working on", p?.off && "not in this view", !past && h.running && "running"].filter(Boolean).join(", ");
                return (
                  <li key={h.id} role="option" tabIndex={h.id === stop ? 0 : -1} aria-selected={h.id === chosen}
                    aria-label={label} title={label + " · " + count(h) + " sessions"} className={cn(p?.off && "off")}
                    style={{ left: start + slot * i, width: slot, "--case-color": style.color } as CSSProperties}
                    onFocus={() => { setCursor(h.id); setOver(h.id); show(h.id); }} onBlur={() => setOver(null)}
                    onMouseEnter={() => setOver(h.id)} onMouseLeave={() => setOver(null)}
                    onClick={() => pick(h.id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); if (!e.repeat) pick(h.id); } }}>
                    {compact ? <span className="map-spine">{slot >= 54 && <LabelArt art={style.art} />}<b>{h.name}</b><strong>{count(h)}</strong></span>
                      : <CartridgeArt name={h.name} count={count(h)} selected={h.id === chosen} {...style} />}
                    <small>{!compact && <span className="truncate">{p?.note}</span>}{p?.attention && <Mark tone="warn" />}{p?.current && <Here />}
                      {!past && h.running && <i className="map-running" />}{needs > 0 && <b>{needs}</b>}</small>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
        {compact && <p className="map-readout">{active && <>{active.name} · {houses.get(active.id)?.note} · {count(active)} sessions</>}</p>}
        {time && <TimeTrack {...time} width={width} margin={18} />}
        <ul className="sr-only" aria-label="Links on the map">
          {edges.map((e, i) => <li key={i}>{name(e.from)} {e.label === "Possible dependency" ? "possibly " : ""}{LINKS[e.kind].reads} {name(e.to)}</li>)}
        </ul>
      </div>}
    </div>
  );
}

const HOUR = 3_600_000;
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

interface Scale { width: number; margin: number }
/** Where a moment lies on the track. */
const placeOn = ({ ticks, now }: NonNullable<MapCityProps["time"]>, { width, margin }: Scale) => (t: number) =>
  margin + Math.min(1, Math.max(0, (t - ticks[0]) / Math.max(1, now - ticks[0]))) * (width - 2 * margin);

/** Everything that was recorded, from the first trace to now. A key goes from one moment to the next, a press picks the nearest. */
function TimeTrack({ ticks, at, now, move, ...scale }: NonNullable<MapCityProps["time"]> & Scale) {
  const { width, margin } = scale;
  const slider = useRef<HTMLInputElement>(null);
  const live = at === undefined;
  const x = placeOn({ ticks, now, move }, scale);
  const value = live ? ticks.length : Math.max(0, ticks.filter((t) => t <= at).length - 1);
  const nose = x(at ?? now);
  function pick(e: PointerEvent<HTMLDivElement>) {
    const t = ticks[0] + ((e.clientX - e.currentTarget.getBoundingClientRect().left - margin) / (width - 2 * margin)) * (now - ticks[0]);
    const moments = [...ticks, now];
    const nearest = moments.reduce((best, m, i) => (Math.abs(m - t) < Math.abs(moments[best] - t) ? i : best), 0);
    if (nearest !== value) move(nearest);
  }
  // The day of each stop. The chosen moment gets its room first, then "Live", then the days from left to right.
  const end = width - margin - 44;
  const stamp = live ? "" : formatStamp(at);
  const stampW = measure(stamp, 15) + 4;
  const stampX = Math.max(margin, Math.min(end - stampW, nose - stampW / 2));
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
      <div className="map-time"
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
        <svg aria-hidden="true" width={width} height={24}>
          <path d={`M${margin} 12H${width - margin}`} stroke="#738ba9" strokeWidth={2} />
          <path d={ticks.map((t) => `M${x(t)} 6v12`).join("")} stroke="#aad3e7" strokeWidth={2} />
          <circle cx={nose} cy={12} r={7} fill="#64f4d8" stroke="#0b2039" strokeWidth={2} />
        </svg>
        <div aria-hidden="true">
          {days.map((d) => <span key={d.x} style={{ left: d.x }}>{d.text}</span>)}
          {!live && <span className="at" style={{ left: stampX }}>{stamp}</span>}
        </div>
        <button type="button" aria-pressed={live} onClick={() => move(ticks.length)}>Live</button>
      </div>
      <p className="map-hint">Drag the timeline or use the arrow keys to revisit earlier work.</p>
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
