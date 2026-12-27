import { useMemo, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { measure } from "../lib/city";
import { formatCompact, formatDate, formatDay, formatNumber } from "../lib/format";
import { dayTotals, figures, round, weeksSince, weeksUntil, windowUnit, windowsOf } from "../lib/usage";
import type { DayUsage } from "../types";
import { cn } from "./ui";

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
  const point = (e: PointerEvent<HTMLElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setPicked(within(at((e.clientX - rect.left) * width / (rect.width || width))));
  };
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
      {chosen !== null && <p className="floating tip" style={{ left: `clamp(min(50%, 150px), ${100 * middle(chosen) / width}%, max(50%, 100% - 150px))` }}>{tip(chosen)}</p>}
    </div>
  );
}

const amount = (tokens: number, messages: number) => (tokens > 0 ? `${formatCompact(tokens)} tokens, ${formatNumber(messages)} messages` : "no activity");
const Amount = ({ tokens, messages }: { tokens: number; messages: number }) =>
  tokens > 0 ? <span><b>{formatCompact(tokens)}</b> tokens, {formatNumber(messages)} messages</span> : <span>No activity</span>;

/** A stack of ink marks for each day. Count smaller amounts as one mark and keep the exact totals available. */
export function useDailyTokens(days: DayUsage[], { weeks, now, width, high }: { weeks: number; now: Date; width: number; high: number }) {
  const today = now.toDateString();
  return useMemo(() => {
    const all = dayTotals(days, weeks * 7, new Date(today));
    const peak = Math.max(...all.map(d => d.tokens));
    const unit = windowUnit(peak);
    const tight = width / all.length < 42;
    return { all, scale: figures(peak, tight), tight, width, high, unit };
  }, [days, weeks, today, width, high]);
}
type Daily = ReturnType<typeof useDailyTokens>;

export function DailyUnit({ of: { all, scale, unit } }: { of: Daily }) {
  const least = all.some(d => d.tokens > 0 && d.tokens < unit / 2);
  return (
    <p className="unit">
      {scale.word ? `In ${scale.word} per day` : "Tokens per day"}. Each block represents {unit === 1 ? "one token" : `${round(unit)} tokens`}{least && ", with one block for smaller amounts"}.
    </p>
  );
}

export function TokenDays({ of: { all, scale, tight, width, high, unit } }: { of: Daily }) {
  const last = all.length - 1;
  const wide = width / all.length;
  const middle = (i: number) => (i + .5) * wide;
  const marks = all.map(d => windowsOf(d.tokens, unit));
  const rows = Math.max(1, ...marks);
  const pitch = Math.min(15, high / rows);
  const baseline = Math.ceil(Math.max(92, rows * pitch)) + 28;
  const height = baseline + (tight ? 61 : 45);
  const gap = Math.min(14, wide * .24);
  const peak = all.reduce((best, d, i) => d.tokens > all[best].tokens ? i : best, 0);
  return (
    <Columns
      label="Tokens per day" className="daily-tokens" count={all.length} width={width}
      at={x => Math.floor(x / wide)} middle={middle}
      said={i => `${formatDay(all[i].key)}${i === last ? ", today so far" : ""}: ${amount(all[i].tokens, all[i].messages)}`}
      tip={i => <><span className="text-muted">{i === last ? "Today so far" : formatDay(all[i].key)}</span> <Amount {...all[i]} /></>}
    >
      {chosen => (
        <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} aria-hidden="true">
          {Array.from({length: 1 + Math.floor(rows / 5)}, (_, i) =>
            <path key={i} className="ruling" d={`M0 ${baseline - i * 5 * pitch}h${width}`} />)}
          {all.map((day, i) => {
            const date = noon(day.key), n = date.getDate(), current = i === last;
            const month = (i === 0 ? all[1].key.slice(-2) !== "01" : n === 1) && (!tight || i < last - 1);
            const name = month ? date.toLocaleDateString("en-US", { month: "short" }) : "";
            const weekday = date.toLocaleDateString("en-US", { weekday: tight ? "narrow" : "short" });
            const x = i * wide + gap / 2;
            const blocks = Array.from({length: marks[i]}, (_, j) => `M${x} ${baseline - (j + .5) * pitch}h${wide - gap}`).join("");
            const value = scale.say(day.tokens);
            const fits = measure(value, 13) + 4 <= wide;
            return (
              <g key={day.key} className={cn("day", current && "now", chosen === i && "chosen")}>
                {marks[i] ? <path className="blocks" d={blocks} strokeWidth={pitch - 1.3} />
                  : <path className="no-tokens" d={`M${x} ${baseline - 1.5}h${wide - gap}`} />}
                {(fits || (i === peak && day.tokens > 0)) && (
                  <text className="figure" x={fits ? middle(i) : Math.min(width - 20, Math.max(20, middle(i)))} y={baseline - marks[i] * pitch - 8}>{value}</text>
                )}
                <text className="weekday" x={middle(i)} y={baseline + 19}>{current && !tight ? "Today" : weekday}</text>
                <text x={middle(i)} y={baseline + 36}>{!tight && name ? `${name} ${n}` : n}</text>
                {tight && (current ? <text className="weekday to" x={width - 1} y={baseline + 53}>Today</text> : name && <text x={Math.max(15, middle(i))} y={baseline + 53}>{name}</text>)}
              </g>
            );
          })}
        </svg>
      )}
    </Columns>
  );
}

const BLOCK = 81; // the highest week

/** Tokens per week, from the first one on. Compare each week to the busiest one in the visible history.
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
  const gap = Math.min(9, wide / 4);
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
          <svg viewBox={`0 0 ${width} ${foot + 26}`} width={width} height={foot + 26} aria-hidden="true">
            {weeks.map((w, i) => {
              const x = i * wide, h = high(i);
              return (
                <g key={w.from} className={cn("token-week", i === chosen && "chosen", i === last && "now")}>
                  <rect className={h > 0 ? "week-ink" : "week-blank"} x={x + gap / 2} y={foot - Math.max(2, h)} width={wide - gap} height={Math.max(2, h)} />
                  {(roomy || (chosen === null && i === highest && most > 0)) && (
                    <text className="figure" x={roomy ? middle(i) : Math.min(width - 20, Math.max(20, middle(i)))} y={foot - h - (roomy && i === last ? 25 : 7)}>{texts[i]}</text>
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
