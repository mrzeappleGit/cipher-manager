// The stream as a street (pages/Highlights.tsx). The geometry is in lib/clipStreet.ts, the colours in create.css.

import { useId, useState, type KeyboardEvent, type PointerEvent } from "react";
import { plate, platform } from "../lib/city";
import type { clipStreet } from "../lib/clipStreet";
import { cn } from "./ui";

/** Low blocks behind the houses, drawn 1440 wide. They count nothing. */
const FAR = "M0 0V-44H40V-66H104V-50H150V-76H214V0ZM326 0V-52H372V-78H424L436 -66V-58H470V-86H544V-60H566V0ZM692 0V-64H746V0ZM878 0V-58H924V-84L938 -98H982V0ZM1088 0V-54H1128V-82H1184V-60H1220V0ZM1330 0V-70H1398V-48H1440V0Z";
const MID = "M0 0V-26H66V-38H132V-28H330V-40H404V-50H486V-34H570V-44H700V-36H760V-48H900V-42H960V-32H1096V-46H1158V-30H1352V-40H1440V0Z";

/** From the street down to the line over a clip's column. */
export const RULE = 60;

/**
 * `best` is lit, `over` is the clip that is pointed at here or below. `columns` are the lines over the columns under the street, where there are any.
 * One stop for the keyboard: the arrow keys go from house to house, Enter goes to the clip.
 */
export function ClipStreet({ street, width, k, best, over, onOver, onPick, label, columns }: {
  street: ReturnType<typeof clipStreet>; width: number; k: number; best: string; over: string | null; onOver: (id: string | null) => void; onPick: (id: string) => void;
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
  const town = 1440 * k;

  return (
    <div className="clip-street" style={{ height: sky + (columns ? RULE + 1 : 36) }}>
      <svg className="city" width={width} height={sky + RULE + 1} aria-hidden="true">
        <g transform={`translate(0 ${sky})`}>
          {Array.from({ length: Math.ceil(width / town) }, (_, i) => (
            <g key={i} transform={`translate(${i * town} 0) scale(${k})`}><path className="far" d={FAR} /><path className="mid" d={MID} /></g>
          ))}
          {last(houses).map((h) => (
            <g key={h.id} className={cn("house clip-house", look(h.id))} transform={`translate(${h.x} 0) scale(${h.scale})`}>
              <path className="kit" d={h.paths.kit} />
              <path d={h.paths.outline} style={{ fill: h.paths.face }} />
              <path className="trim" d={h.paths.trim} />
              <path className="dark" d={h.paths.windows} />
              <path d={h.paths.blinds} style={{ fill: h.paths.face }} opacity=".6" />
              <path d={h.paths.bars} stroke={h.paths.face} strokeWidth="1.6" />
              <path className="walls" d={h.paths.outline} />
              <path className="roof" d={h.paths.roof} />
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
        aria-label="Clips on the street, by time"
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
