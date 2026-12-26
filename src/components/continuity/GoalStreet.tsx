// The goals as buildings on a street: one floor is one stage, lit once it is accepted, the first one at the bottom.
// The words are plain HTML. This measures them and draws the houses round them, in the hand of the city (city.css, goals.css).

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { box } from "../../lib/city";
import { cn } from "../ui";

/** open: there is a result or a run. launch: next, nothing built yet. failed: it has to be looked at. */
export type FloorKind = "accepted" | "open" | "launch" | "failed" | "waiting";
export interface Site { id: string; /** Which of the three roofs and windows it has. */ look: number; crane: boolean; /** The first stage first. */ floors: FloorKind[] }

interface House { x: number; w: number; street: number; end: number; floors: { y: number; h: number }[] }
interface Measured { left: number; wide: number; high: number; houses: House[] }

const BAY = 58, WIN = 50, OUT = 12, HANG = 44;
const TALL = { at: [0, 19, 38], size: [12, 15], step: 22 }, WIDE = { at: [0, 28], size: [22, 10], step: 19 };
type Glass = typeof TALL;
/** Unlit blocks behind, for a window 1440 wide: from here to there, how high above the street. */
const BLOCKS = [[0, 30, 194], [30, 486, 148], [486, 640, 378], [640, 724, 410], [724, 800, 426], [800, 884, 378], [884, 950, 450], [950, 1040, 400], [1040, 1180, 374], [1180, 1262, 420], [1262, 1337, 458], [1337, 1440, 390]];

/** The edge the house will have, from its left end down `h` on both sides. 0 is the top of its highest floor. */
function roof(look: number, w: number, h: number) {
  const tooth = Math.round((w - 72) / 3);
  return [
    `M0 ${h}V26L26 0H${w}V${h}`,
    `M0 ${h}V0${[0, 1, 2].map((i) => `L${i * tooth + 14} -14H${(i + 1) * tooth}V0`).join("")}H${w}V${h}`,
    `M0 ${h}V26L26 0H${w - 138}V-20H${w - 58}V0H${w}V${h}`,
  ][look % 3];
}

/** As many rows as fit. Lit as in Calendar & tasks: a little dimmer, so that the light stays behind the button. */
function Windows({ x, y, rows, glass: { at, size: [w, h], step }, lit }: { x: number; y: number; rows: number; glass: Glass; lit?: boolean }) {
  const all = Array.from({ length: Math.max(0, rows) }, (_, r) => at.map((a) => [x + a, y + r * step])).flat();
  const d = all.map(([a, b]) => box(a, b, w, h)).join("");
  return (
    <g className={cn("glass", lit && "on")}>
      {lit && <><path className="glow" d={d} strokeWidth="13" opacity=".06" /><path className="glow" d={d} strokeWidth="6" opacity=".13" /></>}
      <path className={lit ? "lit" : "dark"} d={d} />
      <path className="blinds" d={all.filter((_, i) => i % 3 === 1).map(([a, b], i) => box(a, b, w, Math.round(h * (i % 2 ? 0.55 : 0.3)))).join("")} />
      <path className="bars" d={all.map(([a, b]) => (w > h ? `M${a + w / 2} ${b}v${h}` : `M${a} ${b + Math.round(h * 0.4)}h${w}`)).join("")} />
    </g>
  );
}
const fit = (room: number, { size: [, h], step }: Glass) => Math.floor((room + step - h) / step);

function stairs(x: number, y: number, h: number, left: boolean) {
  const [from, to] = left ? [x + BAY, x] : [x, x + BAY], step = left ? -10 : 10, run = (to - step - from) / h;
  const treads = Array.from({ length: Math.max(0, Math.floor((h - 6) / 10)) }, (_, i) => `M${(from + run * (i + 1) * 10).toFixed(1)} ${y + h - (i + 1) * 10}h${step}`).join("");
  return `M${x} ${y}V${y + h}M${from} ${y + h}L${to - step} ${y}M${from + step} ${y + h}L${to} ${y}${treads}`;
}

/** It stands in the stairwell, on the last floor that is up. */
function crane(x: number, foot: number, top: number, tip: number, tail: number, rise: number) {
  const [a, b, jib] = [x - 7, x + 7, Math.round(top - rise * 0.68)];
  let brace = `M${a} ${foot}`;
  for (let y = foot - 16, right = true; y >= jib; y -= 16, right = !right) brace += `L${right ? b : a} ${y}`;
  const hook = tip + 116;
  return `M${a - 8} ${foot - 1}H${b + 8}M${a} ${foot}V${jib}M${b} ${foot}V${jib}${brace}M${tip} ${jib}H${tail}M${x} ${jib}V${top - rise}M${tip} ${jib}L${x} ${top - rise}L${tail} ${jib}M${tail - 26} ${jib}v22h24v-22M${hook} ${jib}v22M${hook} ${jib + 22}l-18 18h36Z`;
}

const isUp = (kind: FloorKind) => kind !== "waiting" && kind !== "launch";

function Building({ site, house: { x, w, street, floors }, rise, wide }: { site: Site; house: House; rise: number; wide: number }) {
  const n = Math.min(site.floors.length, floors.length);
  if (!n) return null;
  const top = floors[n - 1].y, bay = x + w - BAY, glass = site.look % 3 === 1 ? WIDE : TALL;
  const up = site.floors.slice(0, n).reduce((y, kind, i) => (isUp(kind) ? floors[i].y : y), street);
  const shape = (h: number) => roof(site.look, w, h);
  const poles = up > top; // a finished house has none
  return (
    <>
      {/* The house as it will be, see-through until its floors are up. */}
      <path className="mid" transform={`translate(${x} ${top})`} d={`${shape(street - top)}Z`} />
      {site.crane && <path className="tower" d={crane(bay + WIN / 2, up, top, x + 36, Math.min(x + w + HANG, wide - 6), rise)} />}
      {floors.slice(0, n).map(({ y, h }, i) => {
        const kind = site.floors[i], last = i === n - 1, d = box(x, y, w, h);
        const wall = <path className={kind === "open" ? "open" : "wall"} {...(last ? { d: `${shape(h)}Z`, transform: `translate(${x} ${y})` } : { d })} />;
        return (
          <g key={i}>
            {kind === "accepted" && <>
              {wall}
              <path className="trim" d={`M${x} ${y + 9}H${x + w}`} />
              {!i && <path className="trim" d={`M${bay} ${y + h}v-46h${WIN}v46${[36, 26, 16].map((a) => `M${bay} ${y + h - a}h${WIN}`).join("")}`} />}
              <Windows lit x={bay} y={y + 21} rows={fit(h - 21 - (i ? 5 : 52), glass)} glass={glass} />
            </>}
            {kind === "open" && <>{wall}<path className="edge" d={`M${x} ${y}V${y + h}M${x + w} ${y}V${y + h}`} /><Windows x={bay} y={y + 22} rows={2} glass={glass} /></>}
            {kind === "failed" && <>
              {wall}
              <path className="gate" d={box(bay, y + h - 46, WIN, 46)} />
              <path className="light" d={`M${bay + 9} ${y + h - 18}v18M${bay + WIN - 9} ${y + h - 18}v18`} />
              <path className="bar" d={box(bay, y + h - 31, WIN, 13)} />
              <path className="stripes" d={[2, 16, 30].map((b) => `M${bay + b} ${y + h - 18}l13 -13h5l-13 13Z`).join("")} />
            </>}
            {kind === "launch" && !site.crane && <path className="light thin" d={stairs(bay, y, h, i % 2 === 1)} />}
            {kind === "waiting" && !site.crane && <path className="steel thin" d={stairs(bay, y, h, i % 2 === 1)} />}
            {kind === "waiting" && i > 0 && !["accepted", "open"].includes(site.floors[i - 1]) && <path className="deck" d={box(x - OUT, y + h - 4, w + 2 * OUT, 4)} />}
          </g>
        );
      })}
      {poles && <path className="steel" d={`M${x - OUT} ${street}V${top - 16}M${x + w + OUT} ${street}V${top - 16}M${x - OUT - 5} ${street - 2}h10M${x + w + OUT - 5} ${street - 2}h10`} />}
      <path className="edge" transform={`translate(${x} ${top})`} d={shape(poles ? up - top : street - top)} />
      <path className="edge" d={floors.slice(0, n - 1).map(({ y }, i) => (site.floors[i] === "accepted" ? `M${x - 5} ${y}h${w + 10}` : "")).join("")} />
      <path className="rail" d={floors.slice(0, n).map(({ y, h }, i) => (site.floors[i] !== "open" ? "" : `${i < n - 1 ? `M${x - 5} ${y}h${w + 10}` : ""}${i ? `M${x - 5} ${y + h}h${w + 10}` : ""}`)).join("")} />
    </>
  );
}

/** The dark blocks and the ground of one row. Every other row has them the other way round. */
function Ground({ street, wide, room, turned }: { street: number; wide: number; room: number; turned: boolean }) {
  const f = Math.min(1, room / 466), at = (x: number) => Math.round(((turned ? 1440 - x : x) / 1440) * wide);
  return <path className="far" d={BLOCKS.map(([a, b, h]) => box(Math.min(at(a), at(b)), street - Math.round(h * f), Math.abs(at(b) - at(a)), Math.round(h * f))).join("")} />;
}

const EMPTY: Measured = { left: 0, wide: 0, high: 0, houses: [] };

/**
 * `children` are the list with one `li` for each site, each with an `ol` whose floors stand from the last down to the first.
 * Without sites they are the words of an empty lot. `rise` is how high a crane reaches over its house.
 */
export function GoalStreet({ sites, rise, legend, children }: { sites: Site[]; rise: number; legend?: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [m, setMeasured] = useState(EMPTY);
  const measure = () => {
    const el = ref.current!, o = el.getBoundingClientRect(), page = el.closest("main");
    const from = (y: number) => Math.round(y - o.top);
    const now: Measured = {
      left: Math.round(o.left - (page?.getBoundingClientRect().left ?? o.left)), wide: page?.clientWidth ?? 0, high: Math.round(o.height),
      houses: [...el.querySelectorAll<HTMLElement>("[data-site]")].map((li) => {
        const ol = li.querySelector("ol")!, r = ol.getBoundingClientRect();
        return { x: Math.round(r.left - o.left), w: Math.round(r.width), street: from(r.bottom), end: from(li.getBoundingClientRect().bottom),
          floors: [...ol.children].reverse().map((f) => { const b = f.getBoundingClientRect(); return { y: from(b.top), h: from(b.bottom) - from(b.top) }; }) };
      }),
    };
    setMeasured((old) => (JSON.stringify(old) === JSON.stringify(now) ? old : now));
  };
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const watch = new ResizeObserver(measure);
    watch.observe(ref.current!);
    ref.current!.querySelectorAll("ol > li").forEach((f) => watch.observe(f));
    return () => watch.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sites.map((s) => s.id + s.floors.length).join()]);

  const rows = [...new Set(m.houses.map((h) => h.street))].map((street) => ({ street, houses: m.houses.filter((h) => h.street === street) }));
  // What a floor means stands once, over the last house of the first row without a crane, or beside the only one.
  const first = rows[0]?.houses ?? [];
  const free = first.filter((_, i) => !sites[i]?.crane).pop();
  const beside = first.length === 1 && m.wide - 2 * m.left - first[0].w >= 260;
  const at = beside ? first[0].x + first[0].w + 60 : free?.x;
  return (
    <div ref={ref} className="goal-street">
      {m.wide > 0 && (
        <svg className="city goal-houses" width={m.wide} height={m.high} style={{ left: -m.left }} aria-hidden="true">
          {(rows.length ? rows : [{ street: m.high - 2, houses: [] }]).map((row, i) => (
            <Ground key={i} street={row.street} wide={m.wide} room={row.street - (i ? Math.max(...rows[i - 1].houses.map((h) => h.end)) : 0)} turned={i % 2 === 1} />
          ))}
          <g transform={`translate(${m.left} 0)`}>
            {sites.map((s, i) => m.houses[i] && <Building key={s.id} site={s} house={m.houses[i]} rise={rise} wide={m.wide - m.left} />)}
          </g>
          <path className="light" d={(rows.length ? rows : [{ street: m.high - 2 }]).map(({ street }) => `M0 ${street}H${m.wide}`).join("")} />
        </svg>
      )}
      {legend && at !== undefined && <p className="legend" style={{ left: at, maxWidth: beside ? 340 : free!.w }}>{legend}</p>}
      {children}
      {legend && at === undefined && <p className="text-sm text-muted">{legend}</p>}
    </div>
  );
}
