// Highlight cartridges. Height is the score, the ruler underneath is the recording time.

import { useId, useState, type KeyboardEvent, type PointerEvent } from "react";
import { plate, platform } from "../lib/city";
import type { clipStreet } from "../lib/clipStreet";
import { cn } from "./ui";

/** Distance from the ruler to the clip details. */
export const RULE = 60;

/**
 * `best` is lit, `over` is the clip that is pointed at here or below. `columns` are the lines above each clip description, where there are any.
 * One stop for the keyboard: the arrow keys go between clips, Enter goes to the clip.
 */
export function ClipStreet({ street, width, best, over, onOver, onPick, label, columns }: {
  street: ReturnType<typeof clipStreet>; width: number; best: string; over: string | null; onOver: (id: string | null) => void; onPick: (id: string) => void;
  label: (id: string) => string; columns?: { x: number; w: number }[];
}) {
  const { houses, boards, sky, rule, x } = street;
  const id = useId();
  const [focused, setFocused] = useState(false);
  const at = houses.findIndex((h) => h.id === over);
  const look = (name: string) => cn(name === best && "best", name === over && "over");
  const last = <T extends { id: string }>(list: T[]) => [...list].sort((a, b) => +(a.id === best) - +(b.id === best) || +(a.id === over) - +(b.id === over)); // what is marked lies on top

  const near = (e: PointerEvent) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const far = (h: (typeof houses)[number]) => Math.max(h.x - px, px - h.x - h.w, 0);
    const house = houses.reduce((a, b) => (far(b) < far(a) ? b : a));
    onOver(far(house) <= 12 ? house.id : null);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.key === "Enter" || e.key === " ") && houses[at]) { e.preventDefault(); return onPick(houses[at].id); }
    const to = { ArrowLeft: at - 1, ArrowUp: at - 1, ArrowRight: at + 1, ArrowDown: at + 1, Home: 0, End: houses.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    onOver(houses[Math.min(houses.length - 1, Math.max(0, to))].id);
  };

  const count = Math.round(rule.minutes / rule.mark);
  const marks = Array.from({ length: count + 1 }, (_, i) => i * rule.mark)
    // No mark right beside the line of a clip: the two would run together.
    .filter((m) => !columns || !houses.some((h) => Math.abs(h.from - x(m)) < 4))
    .map((m) => `M${x(m)} 0v${m % rule.step === 0 ? 12 : m % rule.long === 0 ? 8 : 5}`).join("");
  const figures = Array.from({ length: Math.round(rule.minutes / rule.step) + 1 }, (_, i) => i * rule.step);

  return (
    <div className="clip-street journal-night" style={{ height: sky + (columns ? RULE + 1 : 36) }}>
      <svg fill="none" width={width} height={sky + RULE + 1} aria-hidden="true">
        <g transform={`translate(0 ${sky})`}>
          {last(houses).map(({ id: name, x, w, h }) => (
            <g key={name} className={cn("clip-case", look(name))} transform={`translate(${x} ${-h})`}>
              <rect className="shell" width={w} height={h} rx={Math.min(5, w / 5)} />
              {h >= 22 && w >= 16 && (
                <>
                  <path d={`M4 5H${w - 4} M4 8H${w - 4}`} stroke="currentColor" opacity=".65" />
                  <path d={`M${w * .2} ${h - 4}h${w * .6}`} stroke="#ffd085" strokeWidth="3" strokeDasharray="3 2" />
                </>
              )}
              {h > 36 && w > 27 && (
                <g transform={`translate(${w / 2} ${h / 2 + 2})`}>
                  <rect x={5 - w / 2} y={11 - h / 2} width={w - 10} height={h - 23} fill="#0d1c32" rx="2" />
                  <path d="M-3 -5L5 0L-3 5Z" fill="currentColor" />
                </g>
              )}
            </g>
          ))}
          <path className="marks" d={marks} />
          {columns && last(houses.map((h, i) => ({ ...h, column: columns[i] }))).map(({ id: name, from, column: c }) => {
            const joint = Math.min(Math.max(from, c.x), c.x + c.w);
            return <path key={name} className={cn("lead", look(name))} d={`M${c.x} ${RULE}h${c.w}M${from} 0V${Math.max(4, RULE - Math.abs(from - joint))}L${joint} ${RULE}`} />;
          })}
          <path className="street-line" d={`M0 0H${width}`} />
          {last(houses).map((h) => <path key={h.id} className={cn("stop", look(h.id))} d={platform(h.from - 3, Math.max(h.to, h.from + 6) + 3, 0, 5)} />)}
          {figures.map((m, i) => (i < figures.length - 1 && x(rule.minutes) - x(m) < 78) ? null : <text key={m} className="minute" x={x(m)} y="27" textAnchor={i === 0 ? "start" : i === figures.length - 1 ? "end" : "middle"}>{i === figures.length - 1 ? `${m} min` : m}</text>)}
          {last(boards).map((b) => (
            <g key={b.id} className={cn("clip-board", look(b.id))}>
              <path className="poles" d={`M${b.middle - b.poles} ${b.y + b.h}V${b.roof}M${b.middle + b.poles} ${b.y + b.h}V${b.roof}`} />
              <path className="face" d={plate(b.x, b.y, b.w, b.h, b.size === 28 ? 7 : 5)} />
              <text x={b.x + b.w / 2} y={b.y + b.h / 2 + b.size * 0.36} textAnchor="middle" fontSize={b.size}>{b.figure}{b.word && <tspan className="word" dx="7">{b.word}</tspan>}</text>
            </g>
          ))}
        </g>
      </svg>
      <ul
        role="listbox"
        aria-label="Clips by recording time"
        tabIndex={0}
        aria-activedescendant={focused && at >= 0 ? `${id}-${at}` : undefined}
        style={{ height: sky + 6 }}
        onPointerMove={near}
        onPointerDown={near}
        onPointerLeave={() => onOver(null)}
        onClick={() => at >= 0 && onPick(houses[at].id)}
        onKeyDown={onKeyDown}
        onFocus={(e) => { setFocused(true); if (e.target.matches(":focus-visible")) onOver(over ?? best); }}
        onBlur={() => { setFocused(false); onOver(null); }}
      >
        {houses.map((h, i) => <li key={h.id} id={`${id}-${i}`} role="option" aria-selected={h.id === over} aria-label={label(h.id)} style={{ left: h.x, width: h.w, height: h.h + 6 }} />)}
      </ul>
    </div>
  );
}
