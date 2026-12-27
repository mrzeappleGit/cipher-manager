// A project's cartridge and the index of its session pages. The full, keyboard-accessible list follows it.
import { useMemo } from "react";
import { WEEK } from "../lib/cityData";
import { formatRelative } from "../lib/format";
import type { SessionSummary } from "../types";
import { CartridgeArt, cartridgeStyle } from "./CartridgeArt";

type Session = Pick<SessionSummary, "id" | "title" | "firstPrompt" | "startTime" | "endTime">;

export const sessionName = (s: Pick<Session, "title" | "firstPrompt">) => s.title || s.firstPrompt || "Untitled session";
const lastAt = (s: Session) => Date.parse(s.endTime ?? s.startTime ?? "") || 0;
export const newestFirst = <S extends Session>(sessions: readonly S[]) => [...sessions].sort((a, b) => lastAt(b) - lastAt(a));
export const isRecent = (s: Session, now: number) => now - lastAt(s) < WEEK;

/** Index marks are laid out left to right in the same order as the session list. */
export function plan(n: number, width: number, { per, high }: { per: number; high: number }) {
  const available = Math.max(1, width - 16);
  const limit = Math.max(1, high - 56);
  let cols = per;
  while (Math.ceil(n / cols) * available / cols > limit) cols += 2;
  const sx = available / cols, sy = sx;
  const w = sx * .62, h = sy * .72;
  const rows = Math.max(1, Math.ceil(n / cols));
  const height = Math.ceil(56 + rows * sy);
  const at = (i: number) => ({
    x: 8 + (i % cols) * sx + (sx - w) / 2,
    y: 6 + Math.floor(i / cols) * sy + (sy - h) / 2,
  });
  return { cols, rows, w, h, sx, sy, height, at };
}

export function SessionWindow({ i, lit, first }: { i: number; lit: boolean; first: boolean }) {
  return (
    <span aria-hidden="true" className={`session-folio${lit ? " recent" : ""}${first ? " first" : ""}`}>
      {String(i + 1).padStart(2, "0")}
    </span>
  );
}

interface Props {
  name?: string;
  sessions: readonly Session[];
  now: number;
  width: number;
  per?: number;
  high?: number;
  over?: string | null;
  onOver?: (id: string | null) => void;
  onPick?: (id: string) => void;
}

export function ProjectHouse({ name, sessions, now, width, per = 8, high = 1200, over, onOver, onPick }: Props) {
  const n = sessions.length;
  const { pages, w, h, sx, sy, height, lit, recent, older } = useMemo(() => {
    const layout = plan(sessions.length, width, { per, high });
    const { w, h, at } = layout;
    const pages = sessions.map((s, i) => ({ ...at(i), s, lit: isRecent(s, now) }));
    const fold = w * .31;
    const mark = ({ x, y }: { x: number; y: number }) =>
      `M${x} ${y}h${w - fold}l${fold} ${fold}V${y + h}H${x}Z`;
    const recent = pages.filter(p => p.lit);
    return { ...layout, pages, lit: recent.length, recent: recent.map(mark).join(""), older: pages.filter(p => !p.lit).map(mark).join("") };
  }, [sessions, width, per, high, now]);
  const frame = ({ x, y }: { x: number; y: number }) =>
    `M${x - w * .14} ${y - h * .12}h${1.28 * w}v${1.24 * h}h${-1.28 * w}Z`;
  const pointed = over ? pages.find(p => p.s.id === over) : undefined;
  return (
    <aside className="project-edition" aria-label="Session index">
      {name && (
        <div className="edition-cover journal-night">
          <CartridgeArt {...cartridgeStyle(name)} name={name} count={lit} selected />
          <div>
            <h2>Session index</h2>
            <p>Activity in the last 7 days</p>
          </div>
        </div>
      )}
      <div className="building">
        <div className="edition-legend">
          <strong>{n} {n === 1 ? "session" : "sessions"}</strong>
          {n > 0 && <span>{pointed ? sessionName(pointed.s) : "Newest first"}</span>}
        </div>
        {n > 0 && (
          <>
            <svg className="session-index" viewBox={`0 0 ${width} ${height - 44}`} aria-hidden="true">
              <path className="dark" d={older} />
              <path className="lit" d={recent} />
              <path className="frame" d={frame(pages[0])} />
              {pointed && <path className="frame over" d={frame(pointed)} />}
              {onPick && pages.map(({ x, y, s }) => (
                <rect key={s.id} x={x - (sx - w) / 2} y={y - (sy - h) / 2} width={sx} height={sy}
                  onClick={() => onPick(s.id)} onPointerEnter={() => onOver?.(s.id)} onPointerLeave={() => onOver?.(null)}>
                  <title>{`${sessionName(s)}\n${formatRelative(s.endTime ?? s.startTime)}`}</title>
                </rect>
              ))}
            </svg>
            <p className="edition-caption">
              {!lit ? "No sessions in the last 7 days." : lit === n ? "All are from the last 7 days." :
                `The ${lit} of the last 7 days ${lit === 1 ? "is" : "are"} lit.`}
            </p>
          </>
        )}
      </div>
    </aside>
  );
}
