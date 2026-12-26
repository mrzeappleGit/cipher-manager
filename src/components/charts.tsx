// The drawings of the Usage page: a tower for every day, a block for every week.
// The maths is in lib/usage.ts, the styles in usage.css, the rules in DESIGN.md.

import { useMemo, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { measure, platform } from "../lib/city";
import { formatCompact, formatDate, formatDay, formatNumber } from "../lib/format";
import { dayTotals, figures, round, tokenStreet, weeksSince, weeksUntil } from "../lib/usage";
import type { DayUsage } from "../types";
import { cn } from "./ui";

const wordOf = (n: number) => ({ 1e3: "thousand", 1e6: "million", 1e9: "billion" })[n] ?? round(n);
const noon = (key: string) => new Date(`${key}T12:00:00`);

/**
 * A drawing with one value in every column. For the keyboard it is one stop: the arrows go from column to column,
 * and a tip says what the pointer or the keys are at. `at` finds the column under an x, `middle` is the way back.
 */
function Columns({ label, count, width, at, middle, said, tip, className, children }: {
  label: string; count: number; width: number;
  at: (x: number) => number; middle: (i: number) => number;
  said: (i: number) => string; tip: (i: number) => ReactNode;
  className?: string; children: (chosen: number | null) => ReactNode;
}) {
  const [picked, setPicked] = useState<number | null>(null);
  const last = count - 1;
  const chosen = picked === null ? null : Math.min(picked, last);
  const within = (i: number) => Math.max(0, Math.min(last, i));
  const point = (e: PointerEvent<HTMLElement>) => setPicked(within(at(e.clientX - e.currentTarget.getBoundingClientRect().left)));
  const step = (e: KeyboardEvent) => {
    const from = chosen ?? last;
    const to = { ArrowLeft: from - 1, ArrowRight: from + 1, ArrowDown: from - 1, ArrowUp: from + 1, Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setPicked(within(to));
  };
  return (
    <div
      className={cn("columns-drawing", className)}
      style={{ width }}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={1}
      aria-valuemax={count}
      aria-valuenow={(chosen ?? last) + 1}
      aria-valuetext={said(chosen ?? last)}
      onPointerDown={point}
      onPointerMove={point}
      onPointerLeave={(e) => e.pointerType === "mouse" && setPicked(null)}
      onFocus={() => setPicked((i) => i ?? last)}
      onBlur={() => setPicked(null)}
      onKeyDown={step}
    >
      {children(chosen)}
      {/* At most 300 wide, so it never leaves the drawing. */}
      {chosen !== null && <p className="floating tip" style={{ left: Math.max(150, Math.min(width - 150, middle(chosen))) }}>{tip(chosen)}</p>}
    </div>
  );
}

const amount = (tokens: number, messages: number) => (tokens > 0 ? `${formatCompact(tokens)} tokens, ${formatNumber(messages)} messages` : "no activity");
const Amount = ({ tokens, messages }: { tokens: number; messages: number }) =>
  tokens > 0 ? <span><b>{formatCompact(tokens)}</b> tokens, {formatNumber(messages)} messages</span> : <span>No activity</span>;

/** Tokens per day as a street, today at its right end. `high` is the room for the highest tower. */
export function useStreet(days: DayUsage[], { weeks, now, width, high }: { weeks: number; now: Date; width: number; high: number }) {
  const today = now.toDateString();
  return useMemo(() => {
    const all = dayTotals(days, weeks * 7, new Date(today));
    const tight = width / all.length < 38; // no room for "Wed" and "12.3" under and over every tower
    const scale = figures(Math.max(...all.map((d) => d.tokens)), tight);
    return { all, scale, tight, width, weeks, street: tokenStreet(all, all.map((d) => scale.say(d.tokens)), width, high) };
  }, [days, weeks, today, width, high]);
}
type Street = ReturnType<typeof useStreet>;

/** What the numbers, a window and a line count. */
export function StreetUnit({ of: { all, scale, tight, street: { unit, towers } } }: { of: Street }) {
  const least = all.some((d) => d.tokens > 0 && d.tokens < unit / 2);
  return (
    <p className="unit">
      {scale.word ? `In ${scale.word} per day` : "Tokens per day"}{tight && ", today so far"}. One lit window is {unit === 1 ? "one token" : `${round(unit)} tokens`}{least && ", a smaller day has one too"}{towers.some((t) => t.windows > 10) && `, a line marks every ${wordOf(unit * 10)}`}
    </p>
  );
}

export function TokenStreet({ of: { all, scale, tight, width, weeks, street: { towers, lot, floor, height: tall } } }: { of: Street }) {
  const last = all.length - 1;
  const height = Math.ceil(tight ? tall : Math.max(tall, towers[last].label + 35));
  const middle = (i: number) => towers[i].x + lot / 2;
  const road = height + 5;
  return (
    <Columns
      label="Tokens per day" className="street" count={all.length} width={width}
      at={(x) => towers.filter((t) => t.x <= x).length - 1}
      middle={middle}
      said={(i) => `${formatDay(all[i].key)}${i === last ? ", today so far" : ""}: ${amount(all[i].tokens, all[i].messages)}`}
      tip={(i) => <><span className="text-muted">{i === last ? "Today so far" : formatDay(all[i].key)}</span> <Amount {...all[i]} /></>}
    >
      {(chosen) => (
        <svg className="city" width={width} height={road + (tight ? 67 : 49)} aria-hidden="true">
          <path className="ground" d={`M${-width} ${road}H${2 * width}`} />
          {Array.from({ length: weeks }, (_, w) => <path key={w} className="pavement" d={platform(towers[w * 7].x - 6, towers[w * 7 + 6].x + lot + 6, road, 5)} />)}
          <path className="stop now" d={platform(towers[last].x - 1, towers[last].x + lot + 6, road, 5)} />
          {towers.map((t, i) => {
            const date = noon(all[i].key), day = date.getDate(), now = i === last;
            const month = (i === 0 ? all[1].key.slice(-2) !== "01" : day === 1) && (!tight || i < last - 1);
            const name = month ? date.toLocaleDateString("en-US", { month: "short" }) : "";
            const week = date.toLocaleDateString("en-US", { weekday: tight ? "narrow" : "short" });
            return (
              <g key={all[i].key} className={cn("day", now && "now", i === chosen && "chosen")}>
                <g transform={`translate(${t.x} ${height})`}>
                  {t.windows > 0 ? (
                    <>
                      <g className={`face-${t.face}`} transform={t.flip ? `translate(${lot} 0) scale(-1 1)` : undefined}>
                        <g transform={`translate(0 ${-t.top}) scale(${lot / 45} ${floor / 18})`}>
                          {t.roof[1] && <path className="kit" d={t.roof[1]} />}
                          <path className="wall" d={`${t.roof[0]}V19H0Z`} />
                        </g>
                        <path className="wall" d={`M0 0V${-t.low}H${lot}V0Z`} />
                        <path className="side" d={`M0 0V${-t.low}M${lot} 0V${-t.top}`} />
                        <path className="door" d={t.door} transform={`scale(${lot / 45} ${floor / 18})`} />
                        <path className="roof" d={t.roof[0]} transform={`translate(0 ${-t.top}) scale(${lot / 45} ${floor / 18})`} />
                        <path className="level" d={t.lines} />
                        <g className="light">
                          <path className="glow" d={t.lit} strokeWidth={lot / 5} opacity=".06" />
                          <path className="glow" d={t.lit} strokeWidth={lot / 11} opacity=".13" />
                          <path className="lit" d={t.lit} />
                          <path className="blinds" d={t.blinds} />
                          <path className="bars" d={t.bars} />
                        </g>
                      </g>
                    </>
                  ) : <path className="fence" d="M6 0V-10M14.25 0V-10M22.5 0V-10M30.75 0V-10M39 0V-10M3 -8H42M3 -3.5H42" transform={`scale(${lot / 45} 1)`} />}
                  <text className={cn("figure", !t.windows && "none")} x={lot / 2} y={-t.label - (now && !tight ? 17 : 0)}>{scale.say(all[i].tokens)}</text>
                  {now && !tight && <text x={lot / 2} y={-t.label}>so far</text>}
                </g>
                <text className="weekday" x={middle(i)} y={road + 24}>{now && !tight ? "Today" : week}</text>
                <text className="date" x={middle(i)} y={road + 42}>{!tight && name ? `${name} ${day}` : day}</text>
                {tight && (now ? <text className="weekday to" x={t.x + lot} y={road + 60}>Today</text> : <text x={middle(i)} y={road + 60}>{name}</text>)}
              </g>
            );
          })}
        </svg>
      )}
    </Columns>
  );
}

const BLOCK = 81; // the highest week

/** Tokens per week, from the first one on. Blocks without light: a lit window here is only a day's.
 * ponytail: about two years fit, then the oldest weeks only count in the totals; add a choice of year once the history is longer. */
export function TokenWeeks({ days, now, width }: { days: DayUsage[]; now: Date; width: number }) {
  const today = now.toDateString();
  const { weeks, scale, most } = useMemo(() => {
    const day = new Date(today);
    const weeks = weeksUntil(days, Math.min(weeksSince(days, day), Math.floor(width / 6)), day).map((d) => ({
      from: d[0].key, to: d[d.length - 1].key,
      tokens: d.reduce((n, x) => n + x.tokens, 0),
      messages: d.reduce((n, x) => n + x.messages, 0),
      days: d.filter((x) => x.tokens > 0).map((x) => `${noon(x.key).toLocaleDateString("en-US", { weekday: "short" })} ${formatCompact(x.tokens)}`).join(", "),
    }));
    const most = Math.max(...weeks.map((w) => w.tokens));
    return { weeks, most, scale: figures(most) };
  }, [days, today, width]);
  const last = weeks.length - 1;
  const wide = width / Math.max(9, weeks.length);
  const texts = weeks.map((w) => scale.say(w.tokens));
  const roomy = wide >= Math.max(...texts.map((t) => measure(t, 15))) + 4; // each number over its block
  const each = Math.ceil(54 / wide); // a date under every one, second or third block
  const top = 34, foot = top + BLOCK;
  const high = (i: number) => (most ? (weeks[i].tokens / most) * BLOCK : 0);
  const middle = (i: number) => (i + 0.5) * wide;
  const when = (i: number) => `${formatDate(weeks[i].from)} to ${i === last ? "today" : formatDate(weeks[i].to)}`;
  const highest = weeks.findIndex((w) => w.tokens === most);
  const cut = Math.min(6, wide / 3);
  // Under narrower ones stand the months, or every second or third, so that January is among them and says its year.
  const step = [1, 2, 3, 4, 6].find((n) => n * 4 * wide >= 40) ?? 12;
  const names = weeks.map((w, i) => {
    if (each < 4) return (last - i) % each ? "" : formatDate(w.from);
    const [month, date] = [+w.from.slice(5, 7) - 1, +w.from.slice(8)];
    if (date > 7 || month % step || i * wide > width - 30) return "";
    return month === 0 ? w.from.slice(0, 4) : noon(w.from).toLocaleDateString("en-US", { month: "short" });
  });

  return (
    <section className="weeks">
      <header>
        <h2>Tokens over time</h2>
        <span>{scale.word && `in ${scale.word}, `}by week</span>
      </header>
      <Columns
        label="Tokens per week" count={weeks.length} width={width}
        at={(x) => Math.floor(x / wide)}
        middle={middle}
        said={(i) => [`${when(i)}: ${amount(weeks[i].tokens, weeks[i].messages)}`, weeks[i].days].filter(Boolean).join(". ")}
        tip={(i) => <><span className="text-muted">{when(i)}</span> <Amount {...weeks[i]} /> {weeks[i].days && <span className="days text-muted">{weeks[i].days}</span>}</>}
      >
        {(chosen) => (
          <svg className="city" width={width} height={foot + 26} aria-hidden="true">
            {weeks.map((w, i) => {
              const x = i * wide, h = high(i), c = Math.min(cut, h);
              const roof = `M${x} ${foot - h + c}L${x + c} ${foot - h}H${x + wide}`;
              return (
                <g key={w.from} className={cn("week", i === chosen && "chosen")}>
                  {h > 0 ? <><path className="far" d={`${roof}V${foot}H${x}Z`} />{i > 0 && wide > 10 && <path className="gap" d={`M${x} ${foot - h + c}V${foot}`} />}<path className="top" d={roof} /></>
                    : <path className="gap none" d={`M${x} ${foot - 0.5}h${wide}`} />}
                  {(roomy || (chosen === null && i === highest && most > 0)) && (
                    <text className="figure" x={roomy ? middle(i) : Math.min(width - 14, Math.max(14, middle(i)))} y={foot - h - (roomy && i === last ? 25 : 7)}>{texts[i]}</text>
                  )}
                  {roomy && i === last && <text x={middle(i)} y={foot - h - 8}>so far</text>}
                  {names[i] && <text className={cn("weekday", each > 3 && "from")} x={each > 3 ? x : middle(i)} y={foot + 20}>{names[i]}</text>}
                </g>
              );
            })}
          </svg>
        )}
      </Columns>
    </section>
  );
}
