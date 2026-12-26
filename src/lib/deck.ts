// Client-side Deck logic — ported from CipherDeck's model.rs so the countdown,
// "up next", task buckets, and stats stay live without refetching.

import type { DeckDashboard, DeckEvent, DeckTask } from "../types";

export type Mode = "now" | "next";
export type Bucket = "Overdue" | "Today" | "Upcoming";

export interface ParsedEvent extends Omit<DeckEvent, "start" | "end"> {
  start: Date;
  end: Date;
}
export interface ParsedTask extends Omit<DeckTask, "due"> {
  due: Date;
}

export function parseEvents(d: DeckDashboard): ParsedEvent[] {
  return d.events.map((e) => ({ ...e, start: new Date(e.start), end: new Date(e.end) }));
}
export function parseTasks(d: DeckDashboard): ParsedTask[] {
  return d.tasks.map((t) => ({ ...t, due: new Date(t.due) }));
}

/** Where a meeting is, in words. Many calendars have only a link there: then it is the name of the service. */
export function whereOf({ location }: Pick<ParsedEvent, "location">): string {
  const words = location.replace(/https?:\/\/\S+/gi, "").replace(/^[\s;,|()<>-]+|[\s;,|(<>-]+$/g, "");
  if (words) return words === "—" ? "" : words;
  const host = location.match(/https?:\/\/([^/\s]+)/i)?.[1].toLowerCase().replace(/^www\./, "") ?? "";
  if (/(^|\.)teams\.(microsoft|live)\.com$/.test(host)) return "Microsoft Teams";
  if (/(^|\.)zoom\.us$/.test(host)) return "Zoom";
  return host === "meet.google.com" ? "Google Meet" : host;
}

/** Convert an Asana permalink to the desktop app's deep link. The app registers
 * the `asanadesktop` scheme and keeps the app.asana.com host — so we just swap
 * the scheme. Returns null if it isn't an Asana web URL. */
export function asanaDeepLink(url: string): string | null {
  const m = url.match(/^https?:\/\/(app\.asana\.com\/.+)$/i);
  return m ? `asanadesktop://${m[1]}` : null;
}

/** Convert a meeting URL to a desktop-app deep link (Zoom / Teams). Returns null
 * for links with no known app scheme (e.g. Google Meet — web only). */
export function meetingDeepLink(url: string): string | null {
  // Zoom: https://<sub>.zoom.us/j|w|s/<confno>?pwd=<pwd> → zoommtg://zoom.us/join?…
  const zoom = url.match(/^https?:\/\/[\w.-]*zoom\.us\/(?:j|w|s)\/(\d+)/i);
  if (zoom) {
    let pwd = "";
    try {
      pwd = new URL(url).searchParams.get("pwd") ?? "";
    } catch {
      /* ignore */
    }
    return `zoommtg://zoom.us/join?action=join&confno=${zoom[1]}${
      pwd ? `&pwd=${encodeURIComponent(pwd)}` : ""
    }`;
  }
  // Teams: keep the path, swap the scheme+host for the app's msteams: scheme.
  if (/^https?:\/\/teams\.microsoft\.com\//i.test(url)) {
    return url.replace(/^https?:\/\/teams\.microsoft\.com/i, "msteams:");
  }
  return null;
}

export function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function fmtTime(d: Date): string {
  const h24 = d.getHours();
  const m = d.getMinutes();
  const ampm = h24 < 12 ? "AM" : "PM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${ampm}`;
}

/** "9:00 AM" today, "Fri 4:02 PM" within a week, "Dec 3" beyond that. */
export function fmtWhen(d: Date, now: Date): string {
  if (sameDay(d, now)) return fmtTime(d);
  if (Math.abs(daysUntil(d, now)) < 7) return `${d.toLocaleDateString("en-US", { weekday: "short" })} ${fmtTime(d)}`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** A stored "16:30" as "4:30 PM". */
export const fmtClock = (hhmm: string): string => {
  const at = new Date(`2000-01-01T${hhmm}`);
  return Number.isNaN(at.getTime()) ? hhmm : fmtTime(at);
};

/** A date without a time arrives as midnight to midnight. It belongs beside the day, not on its scale. */
export const isAllDay = (e: ParsedEvent): boolean =>
  e.start.getTime() === startOfDay(e.start).getTime() && minutesBetween(e.start, e.end) >= 23 * 60;

/** "10:00 to 11:00 AM", "11:30 AM to 12:00 PM". */
export function fmtRange(start: Date, end: Date): string {
  if (end <= start) return fmtTime(start);
  const [a, b] = [fmtTime(start), fmtTime(end)];
  return `${a.slice(-2) === b.slice(-2) ? a.slice(0, -3) : a} to ${b}`;
}

/** Minutes between two instants (rounded). */
export function minutesBetween(a: Date, b: Date): number {
  return Math.round((b.getTime() - a.getTime()) / 60000);
}

/** Compact duration: "45 min", "1h", "1h 30m". */
export function durLabel(mins: number): string {
  const m = Math.max(0, Math.round(mins));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem === 0 ? `${h}h` : `${h}h ${rem}m`;
}

/** A relative countdown like "in 12 min", "in 1h 5m", "now", "5 min ago". */
export function relLabel(target: Date, now: Date): string {
  const mins = minutesBetween(now, target);
  if (mins === 0) return "now";
  if (mins > 0) return `in ${durLabel(mins)}`;
  return `${durLabel(-mins)} ago`;
}

/** A configured calendar whose fetch failed keeps the last real events (with
 * their age) instead of going blank. Only events stamped `eventsAt` — fetched
 * from a real feed — are ever reused. */
export function withLastGoodCalendar(
  fresh: DeckDashboard,
  cached: DeckDashboard | null,
  calendarConfigured: boolean,
  now: number
): DeckDashboard {
  if (fresh.eventsLive) return { ...fresh, eventsAt: now };
  if (!calendarConfigured || !cached?.eventsAt) return fresh;
  return {
    ...fresh,
    events: cached.events,
    eventsAt: cached.eventsAt,
    live: true,
    notes: [...fresh.notes, `Showing the calendar as it was ${relLabel(new Date(cached.eventsAt), new Date(now))}.`],
  };
}

/** Whether a once-a-day "HH:MM" job is due: past its time and not yet run
 * today (`lastRun` = the toDateString() of its last run). "" time = off. */
export function dueOnce(time: string, lastRun: string | null, now: Date): boolean {
  if (!time) return false;
  const [h, m] = time.split(":").map(Number);
  if (Number.isNaN(h)) return false;
  return now.getHours() * 60 + now.getMinutes() >= h * 60 + (m || 0) && lastRun !== now.toDateString();
}

/** Which half is demo data. Only `source` tells it from a feed that is set up but down (deck/mod.rs, fetch). */
export const sampleParts = (source: string) => ({ events: /^(Calendar )?sample/i.test(source), tasks: /^sample|sample tasks/i.test(source) });

export function todaysEvents(events: ParsedEvent[], now: Date): ParsedEvent[] {
  return events
    .filter((e) => sameDay(e.start, now))
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** Everything that touches today: also what began before midnight and still runs, and the later days of a long one. */
export function onToday(events: ParsedEvent[], now: Date): ParsedEvent[] {
  const day = startOfDay(now);
  return events
    .filter((e) => sameDay(e.start, now) || (e.start < day && e.end > day))
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}

export function currentOrNext(
  events: ParsedEvent[],
  now: Date
): { event: ParsedEvent; mode: Mode } | null {
  const today = todaysEvents(events, now);
  const happening = today.find((e) => e.start <= now && e.end > now);
  if (happening) return { event: happening, mode: "now" };
  const upNext = today.find((e) => e.start > now);
  if (upNext) return { event: upNext, mode: "next" };
  const future = events
    .filter((e) => e.start > now)
    .sort((a, b) => a.start.getTime() - b.start.getTime());
  return future.length ? { event: future[0], mode: "next" } : null;
}

/** A stable key for a task, used to mute it from the AI summary. */
export function taskKey(t: ParsedTask): string {
  return t.url || `${t.proj}|${t.name}|${t.due.getTime()}`;
}

export function taskBucket(due: Date, now: Date): Bucket {
  if (sameDay(due, now)) return "Today";
  return due < now ? "Overdue" : "Upcoming";
}

export function daysUntil(due: Date, now: Date): number {
  return Math.round((startOfDay(due).getTime() - startOfDay(now).getTime()) / 86400000);
}

export function dueLabel(due: Date, now: Date): string {
  const time = fmtTime(due);
  if (sameDay(due, now)) return `Today, ${time}`;
  const days = daysUntil(due, now);
  if (days === 1) return `Tomorrow, ${time}`;
  if (days === -1) return "Yesterday";
  if (days < 0) return `${Math.abs(days)} days ago`;
  if (days < 7) return `${due.toLocaleDateString("en-US", { weekday: "short" })}, ${time}`;
  return due.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** When a task is due, as short as it can be said: "3:00 PM" or "today", "yesterday", "Saturday",
 * "tomorrow 11:00 AM", "Wed 9:00 AM", "Jan 4". A due date without a time arrives as 5 PM sharp
 * (asana.rs, parse_due), so that hour is not written down. */
export function dueWhen(due: Date, now: Date): string {
  const days = daysUntil(due, now);
  const time = hasDueTime(due) ? ` ${fmtTime(due)}` : "";
  if (days === 0) return time.trim() || "today";
  if (days === 1) return `tomorrow${time}`;
  if (days === -1) return "yesterday";
  if (Math.abs(days) >= 7) return due.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return days < 0 ? due.toLocaleDateString("en-US", { weekday: "long" }) : `${due.toLocaleDateString("en-US", { weekday: "short" })}${time}`;
}

export const hasDueTime = (due: Date): boolean => due.getHours() !== 17 || due.getMinutes() !== 0;

/** Compact markdown snapshot of today's deck, written to ~/.claude/cipher-deck/
 * so headless skill runs (e.g. morning-brief) can see calendar + tasks the CLI
 * can't fetch itself (ICS/Asana credentials live only in the app). */
export function deckSnapshotMarkdown(d: DeckDashboard, now: Date, hiddenTags: string[]): string {
  const hidden = new Set(hiddenTags.map((t) => t.toLowerCase()));
  const meetings = todaysEvents(parseEvents(d), now).filter((e) => e.kind !== "Block");
  const tasks = parseTasks(d).filter((t) => !t.tags.some((tag) => hidden.has(tag.toLowerCase())));
  const by = (b: Bucket) => tasks.filter((t) => taskBucket(t.due, now) === b);
  const task = (t: ParsedTask) => `- ${t.name} (${t.proj}, ${dueLabel(t.due, now)})`;
  const list = (lines: string[]) => (lines.length ? lines : ["- none"]);
  return [
    `# Deck — ${now.toDateString()}`,
    ``,
    `## Meetings today`,
    ...list(
      meetings.map(
        (e) => `- ${fmtTime(e.start)} ${e.title}${e.location !== "—" ? ` · ${e.location}` : ""}`
      )
    ),
    ``,
    `## Overdue`,
    ...list(by("Overdue").map(task)),
    ``,
    `## Due today`,
    ...list(by("Today").map(task)),
    ``,
    `## Upcoming`,
    ...list(by("Upcoming").slice(0, 8).map(task)),
    ``,
  ].join("\n");
}

export interface DeckStats {
  meetingsToday: number;
  timeBooked: string;
  tasksDueThisWeek: number;
  overdue: number;
}

export function computeStats(
  events: ParsedEvent[],
  tasks: ParsedTask[],
  now: Date
): DeckStats {
  const today = onToday(events, now).filter((e) => !isAllDay(e));
  const meetingsToday = today.filter((e) => e.kind !== "Block").length;
  // Two meetings at once take the time of one.
  let [busy, until] = [0, startOfDay(now).getTime()];
  for (const e of today) {
    busy += Math.max(0, e.end.getTime() - Math.max(until, e.start.getTime())) / 60000;
    until = Math.max(until, e.end.getTime());
  }

  const sot = startOfDay(now);
  const weekEnd = new Date(sot.getTime());
  weekEnd.setDate(weekEnd.getDate() + 6);
  weekEnd.setHours(23, 59, 59, 999);

  const tasksDueThisWeek = tasks.filter((t) => t.due >= sot && t.due <= weekEnd).length;
  const overdue = tasks.filter((t) => taskBucket(t.due, now) === "Overdue").length;

  return { meetingsToday, timeBooked: durLabel(busy), tasksDueThisWeek, overdue };
}

/** The first free gap of ≥30 min in the rest of today. `end` is null when
 * nothing else is scheduled after `start` (free until end of day). */
export function nextFreeBlock(
  events: ParsedEvent[],
  now: Date
): { start: Date; end: Date | null } {
  const MIN_GAP = 30;
  const rest = onToday(events, now).filter((e) => e.end > now && !isAllDay(e));
  let cursor = now;
  for (const e of rest) {
    if (minutesBetween(cursor, e.start) >= MIN_GAP) return { start: cursor, end: e.start };
    if (e.end > cursor) cursor = e.end;
  }
  return { start: cursor, end: null };
}

/** Events grouped by each of the next 7 days (for the week-ahead strip). */
export function weekAhead(events: ParsedEvent[], now: Date): { day: Date; events: ParsedEvent[] }[] {
  const out: { day: Date; events: ParsedEvent[] }[] = [];
  for (let i = 0; i < 7; i++) {
    const day = startOfDay(now);
    day.setDate(day.getDate() + i);
    out.push({
      day,
      events: onToday(events, day),
    });
  }
  return out;
}
