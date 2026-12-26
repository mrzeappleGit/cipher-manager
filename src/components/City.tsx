// The night city, drawn: houses, boards with names, the tall sign, and the day's track with its train.
// The shapes come from lib/city.ts, the counts from lib/cityData.ts, the colours from city.css. What means what is in DESIGN.md.

import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { crane, HILL, hourX, placeBoards, plate, platform, pylon, quietBlocks, TRAIN, type Board, type House, type Rect, type Street } from "../lib/city";
import { signOf, stopsOf, type Day, type Stop } from "../lib/day";
import { cn } from "./ui";

const projectHref = (id: string) => `/projects/${encodeURIComponent(id)}`;

/** Two soft rings and the light itself. */
export function Light({ d }: { d: string }) {
  return (
    <>
      <path className="glow" d={d} strokeWidth="13" opacity=".06" />
      <path className="glow" d={d} strokeWidth="6" opacity=".13" />
      <path className="lit" d={d} />
    </>
  );
}

function HouseShape({ house: h, look, onPick, onHover }: { house: House; look?: string | false; onPick?: (id: string) => void; onHover?: (id: string | null) => void }) {
  return (
    <g
      className={cn("house", look, onPick && "cursor-pointer")}
      transform={`translate(${h.x} 0)`}
      onClick={onPick && (() => onPick(h.id))}
      onPointerEnter={onHover && (() => onHover(h.id))}
      onPointerLeave={onHover && (() => onHover(null))}
    >
      <path className="kit" d={h.kit} />
      <path d={h.outline} style={{ fill: h.face }} />
      <path className="trim" d={h.trim} />
      <path className="roof" d={h.roof} />
      <path className="dark" d={h.windows.dark} />
      {h.lit > 0 && <Light d={h.windows.lit} />}
      <path d={h.windows.blinds} style={{ fill: h.face }} opacity=".6" />
      <path d={h.windows.bars} stroke={h.face} strokeWidth="1.6" />
    </g>
  );
}

/**
 * The street, back to front: a dark block for every project behind it, the cranes, the houses. Units of lib/city.ts, the street is y = 0.
 * With one `chosen` the others shine in the deeper teal, and those in `dark` stand back. `children` lie behind the houses.
 */
export function Houses({ street, behind, chosen, dark, children, onPick, onHover }: { street: Street; behind: number; chosen?: string; dark?: ReadonlySet<string>; children?: ReactNode; onPick?: (id: string) => void; onHover?: (id: string | null) => void }) {
  const blocks = useMemo(() => quietBlocks(behind, street.width), [behind, street.width]);
  return (
    <>
      <path className="far" d={blocks.far} />
      <path className="mid" d={blocks.mid} />
      {children}
      <g transform={`translate(0 ${-HILL})`}>
        {street.houses.filter((h) => h.running).map((h) => {
          const x = h.x + h.w * 0.4;
          return <path key={h.id} className="crane" d={crane(x, -h.h, 110, x + 110 > street.width)} />;
        })}
        {street.houses.map((h) => <HouseShape key={h.id} house={h} look={chosen !== undefined && cn(chosen === h.id ? "chosen" : "away", dark?.has(h.id) && "off")} onPick={onPick} onHover={onHover} />)}
      </g>
    </>
  );
}

/** The poles of the boards belong to the drawing, the boards themselves are links. */
export const Poles = ({ boards }: { boards: readonly Board[] }) => <path className="poles" d={boards.flatMap((b) => b.poles.map((x) => `M${x} ${b.y + b.h}V${b.roof}`)).join("")} />;

/** A name over its house, and how much in it waits for the user. */
export function Boards({ boards, street }: { boards: readonly Board[]; street: Street }) {
  return (
    <ul>
      {boards.map((b) => {
        const house = street.houses.find((h) => h.id === b.id)!;
        const waits = house.needs ? `, ${house.needs} ${house.needs === 1 ? "needs" : "need"} you` : "";
        return (
          <li key={b.id}>
            <Link to={projectHref(b.id)} className={cn("board", !b.lines.length && "bare")} style={{ left: b.x, top: b.y, width: b.w, height: b.h }} aria-label={`${house.name}${waits}`} title={b.lines.length && b.lines.join("") === house.name ? undefined : house.name}>
              {b.lines.map((l, i) => <span key={i}>{l}</span>)}
              {house.needs > 0 && <b className="needs">{house.needs}</b>}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** The house under the mouse says its name. Boards that hang there already stay where they are. */
export function useTip(street: Street, boards: readonly Board[], at: { k: number; ground: number }) {
  const [over, setOver] = useState<string | null>(null);
  const house = over === null || boards.some((b) => b.id === over && b.lines.length) ? undefined : street.houses.find((h) => h.id === over);
  const [tip] = house ? placeBoards({ ...street, houses: [{ ...house, needs: 0 }] }, new Set([house.id]), at) : [];
  return {
    onHover: setOver,
    poles: tip ? [tip] : [],
    tip: house && tip && (
      <div className="board tip" aria-hidden="true" style={{ left: tip.x, top: tip.y, width: tip.w, height: tip.h }}>
        {tip.lines.map((l, i) => <span key={i}>{l}</span>)}
      </div>
    ),
  };
}

/** What the tall sign needs, in units of the street: never too small to read. `high` is the least it needs in pixels. */
export const signSize = (k: number, high = 170) => ({ w: Math.max(86, 84 / k), h: Math.max(206, high / k) });

/** The tall sign: how long until the next meeting. In pixels. `arm` is how far its wall is away. */
export function TallSign({ at, day, arm = 5 }: { at: Rect; day: Day; arm?: number }) {
  const sign = signOf(day);
  if (!sign) return null;
  const { figures, unit, words } = sign;
  const s = at.w / 86; // everything below is measured on a sign 86 wide
  const [w, h] = [86, at.h / s];
  const long = Math.max(...figures.map((f) => f.length));
  const lead = long > 1 ? 1.09 : 0.95;
  const size = Math.min(long > 1 ? 44 : 56, 70 / (0.61 * long), (h - 36 - (unit ? 26 : 0) - words.length * 19) / (1 + (figures.length - 1) * lead));
  const first = 10 + size;
  const last = first + (figures.length - 1) * size * lead;
  const shape = plate(0, 0, w, h, 14);
  const letter = Math.min(14.5, 72 / (0.6 * Math.max(...words.map((x) => x.length))));
  return (
    <g className="tall-sign" transform={`translate(${at.x} ${at.y}) scale(${s})`}>
      <path className="arms" d={[0.28, 0.54, 0.8].map((t) => `M${w} ${Math.round(h * t)}h${arm / s}`).join("")} />
      <path className="glow" d={shape} strokeWidth="24" opacity=".05" />
      <path className="glow" d={shape} strokeWidth="11" opacity=".1" />
      <path className="face" d={shape} />
      <path className="inner" d={plate(7, 7, w - 14, h - 14, 10)} />
      <g textAnchor="middle">
        {figures.map((f, i) => <text key={i} className="digits" x={w / 2} y={first + i * size * lead} fontSize={size} strokeWidth={size * 0.055}>{f}</text>)}
        {unit && <text className="digits" x={w / 2} y={last + 26} fontSize="20" strokeWidth=".8">{unit}</text>}
        {words.map((x, i) => <text key={i} className="word" x={w / 2} y={h - 21 - (words.length - 1 - i) * 19} fontSize={letter}>{x}</text>)}
      </g>
    </g>
  );
}

// ---------------------------------------------------------------------------
// The track. Everything from here on is in pixels.
// ---------------------------------------------------------------------------

/** A girder across the whole window on a pylon at every x of `pylons`. */
export function Track({ width, y, deep, foot, pylons = [], reach = 15 }: { width: number; y: number; deep: number; foot?: number; pylons?: number[]; reach?: number }) {
  return (
    <g className="track">
      {foot !== undefined && <path className="girder edge" d={pylons.map((x) => pylon(x, y + deep, foot, reach)).join("")} />}
      <path className="girder" d={`M0 ${y}H${width}V${y + deep}H0Z`} />
      <path className="edge" d={`M0 ${y + deep}H${width}`} />
      <path className="rail" d={`M0 ${y}H${width}`} />
    </g>
  );
}

/** The platforms: one for every meeting, bright cyan for the one that is on. `x` turns an hour into pixels. */
export const Platforms = ({ stops, y, h, x }: { stops: readonly Pick<Stop, "from" | "to" | "kind">[]; y: number; h: number; x: (hour: number) => number }) => (
  <>
    {stops.map((s, i) => <path key={i} className={cn("stop", s.kind)} d={platform(x(s.from), Math.max(x(s.to), x(s.from) + h * 2), y, h)} />)}
  </>
);

/** The train. `x` is its nose: now. `y` is the rail it stands on. */
export function Train({ x, y, k }: { x: number; y: number; k: number }) {
  return (
    <g className="train" transform={`translate(${x} ${y - 4 * k}) scale(${k})`}>
      <path className="wheels" d={TRAIN.wheels} />
      <path className="body" d={TRAIN.roof} strokeWidth="1" />
      <path className="body" d={TRAIN.body} strokeWidth="1.2" />
      <path className="stripe" d={TRAIN.stripe} />
      <path className="glow" d={TRAIN.glass} strokeWidth="7" opacity=".08" />
      <path className="glow" d={TRAIN.glass} strokeWidth="3.5" opacity=".18" />
      <path className="lit" d={TRAIN.glass} />
    </g>
  );
}

/** The day as one line of track in the head of every page, 40 high. */
export function ThinTrack({ day, width, margin }: { day: Day; width: number; margin: number }) {
  const x = (hour: number) => hourX(hour, day.range, width, margin);
  const y = 34;
  return (
    <svg className="city line" width={width} height="40" aria-hidden="true">
      <Train x={x(day.now.getHours() + day.now.getMinutes() / 60)} y={y} k={0.86} />
      <Platforms stops={stopsOf(day)} y={y} h={5} x={x} />
      <Track width={width} y={y} deep={6} />
    </svg>
  );
}
