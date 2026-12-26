// The building of one project: one window for every session it ever had, the newest at the upper left, lit when it is from the last 7 days.
// It is drawn like the houses of the city (lib/city.ts, city.css), only large enough to give every session its own window.

import type { SessionSummary } from "../types";
import type { CSSProperties } from "react";
import { box, plate } from "../lib/city";
import { WEEK } from "../lib/cityData";
import { formatRelative } from "../lib/format";

type Session = Pick<SessionSummary, "id" | "title" | "firstPrompt" | "startTime" | "endTime">;

export const sessionName = (s: Pick<Session, "title" | "firstPrompt">) => s.title || s.firstPrompt || "Untitled session";
const lastAt = (s: Session) => Date.parse(s.endTime ?? s.startTime ?? "") || 0;
/** The order of the windows and of the list beside them. */
export const newestFirst = <S extends Session>(sessions: readonly S[]) => [...sessions].sort((a, b) => lastAt(b) - lastAt(a));
export const isRecent = (s: Session, now: number) => now - lastAt(s) < WEEK;

/** Blinds pulled to different heights, so no two rooms match. The row of a session has the same one as its window. */
const blind = (i: number, h: number) => (i % 3 === 1 ? h * (0.22 + ((((i - 1) / 3) * 7) % 4) * 0.13) : 0);

const ROOF = 84;
/** The size of everything for `n` windows: `per` in a full row, and more, smaller ones as soon as the house would be higher than `high`. */
export function plan(n: number, width: number, { per, high }: { per: number; high: number }) {
  for (let cols = per; ; cols += 2) {
    const s = (width - 16) / cols / 44; // 1 where 8 stand in a row 368 wide
    const [w, h, sx, sy] = [20 * s, 24 * s, 44 * s, 35 * s];
    // The roof is cut at both ends, so the first row has one window less on each side.
    const rows = Math.max(1, Math.ceil((n + 2) / cols));
    const height = Math.round(ROOF + 20 + rows * sy + 45);
    if (height > high && cols < 40) continue; // ponytail: from about 5,900 sessions on a house 368 wide gets higher than `high`, then draw only the newest
    const at = (i: number) => ({ x: 8 + ((i + 1 + (i >= cols - 2 ? 1 : 0)) % cols) * sx + (sx - w) / 2, y: ROOF + 20 + Math.floor((i + 1 + (i >= cols - 2 ? 1 : 0)) / cols) * sy });
    return { cols, rows, w, h, sx, sy, height, at };
  }
}

const Light = ({ d, wide = 16 }: { d: string; wide?: number }) => (
  <>
    <path className="glow" d={d} strokeWidth={wide} opacity=".06" />
    <path className="glow" d={d} strokeWidth={wide / 2} opacity=".13" />
    <path className="lit" d={d} />
  </>
);

/** The window of a session, as it stands in the house, in front of its row. */
export function SessionWindow({ i, lit, first }: { i: number; lit: boolean; first: boolean }) {
  const d = box(0, 0, 20, 24);
  return (
    <svg className={`city house-one${first ? "" : " away"}`} width="20" height="24" aria-hidden="true">
      {lit ? <Light d={d} /> : <path className="dark" d={d} />}
      <path className="blinds" d={box(0, 0, 20, blind(i, 24))} />
      <path className="bars" d="M0 10h20" />
    </svg>
  );
}

/**
 * `over` is the session that is pointed at here or in the list. Everything here is said by the list too, which is also the way in for the keyboard:
 * the windows are only for the pointer.
 */
export function ProjectHouse({ sessions, now, width, per = 8, high = 1200, over, onOver, onPick }: {
  /** Newest first. */
  sessions: readonly Session[];
  now: number; width: number; per?: number; high?: number;
  over?: string | null; onOver?: (id: string | null) => void;
  /** Without it the windows are too small to hit, as on a phone. */
  onPick?: (id: string) => void;
}) {
  const n = sessions.length;
  const { cols, rows, w, h, sx, sy, height, at } = plan(n, width, { per, high });
  const windows = sessions.map((s, i) => ({ ...at(i), s, i, lit: isRecent(s, now) }));
  const lit = windows.filter((x) => x.lit);
  const path = (list: { x: number; y: number }[]) => list.map((p) => box(p.x, p.y, w, h)).join("");
  const frame = ({ x, y }: { x: number; y: number }) => plate(x - 0.3 * w, y - 0.25 * h, 1.6 * w, 1.5 * h, Math.max(3, 0.25 * w));
  // The walls stand 16px in from the board on a narrow house, 56 on a wide one.
  const side = Math.max(20, (width - 256) / 2), [left, right] = [side, width - side], cut = Math.min(32, side);
  const door = [Math.round(width * 0.37), Math.round(width * 0.79)];
  const roof = `M0 ${ROOF + cut}L${cut} ${ROOF}H${left}V1H${right - 48}L${right} 49V${ROOF}H${width - cut}L${width} ${ROOF + cut}`;
  const pointed = over ? windows.find((x) => x.s.id === over) : undefined;
  return (
    <div className="building" style={{ width, height, "--high": `${height}px` } as CSSProperties}>
      <svg className="city house-one away" width={width} height={height} aria-hidden="true">
        <path className="wall" d={`${roof}V${height}H0Z`} />
        <path className="trim" d={`M1 ${ROOF + cut}V${height}M${width - 1} ${ROOF + cut}V${height}M${left} ${ROOF}H${right}` +
          Array.from({ length: cols - 1 }, (_, i) => `M${8 + (i + 1) * sx} ${ROOF + 14}V${height - 48}`).join("") +
          // A floor line under every fifth row, but not over the door.
          Array.from({ length: Math.floor((rows - 1) / 5) }, (_, i) => `M0 ${ROOF + 20 + (i + 1) * 5 * sy - (sy - h) / 2}H${width}`).join("") +
          `M${door[0]} ${height}v-40H${door[1]}v40M${door[0]} ${height - 27}H${door[1]}M${door[0]} ${height - 13}H${door[1]}`} />
        <path className="roof" d={roof} />
        <path className="dark" d={path(windows.filter((x) => !x.lit))} />
        <Light d={path(lit.filter((x) => x.i))} wide={0.8 * w} />
        {windows[0]?.lit && <g className="newest"><Light d={path([windows[0]])} wide={0.8 * w} /></g>}
        <path className="blinds" d={windows.map((x) => box(x.x, x.y, w, blind(x.i, h))).join("")} />
        <path className="bars" strokeWidth={Math.max(1, w / 10)} d={windows.map((x) => `M${x.x} ${x.y + 0.42 * h}h${w}`).join("")} />
        {n > 0 && <path className="frame" d={frame(windows[0])} />}
        {pointed && <path className="frame over" d={frame(pointed)} />}
        {onPick && windows.map(({ x, y, s }) => (
          <rect key={s.id} x={x - (sx - w) / 2} y={y - (sy - h) / 2} width={sx} height={sy} onClick={() => onPick(s.id)} onPointerEnter={onOver && (() => onOver(s.id))} onPointerLeave={onOver && (() => onOver(null))}>
            <title>{`${sessionName(s)}\n${formatRelative(s.endTime ?? s.startTime)}`}</title>
          </rect>
        ))}
      </svg>
      <div className="facts-board" style={{ left: left + 16 }}>
        <p>{n} {n === 1 ? "session" : "sessions"}</p>
        {n === 0 ? <p>Each one gets a window here.</p> : (
          <>
            <p>{n === 1 ? "One window for it." : "One window each, newest on top."}</p>
            <p>{!lit.length ? "None is from the last 7 days." : lit.length === n ? `${n === 1 ? "It is" : "All are"} lit: from the last 7 days.` : `The ${lit.length} of the last 7 days ${lit.length === 1 ? "is" : "are"} lit.`}</p>
          </>
        )}
      </div>
      <i className="ground" />
    </div>
  );
}
