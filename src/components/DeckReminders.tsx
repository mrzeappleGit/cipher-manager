// Global Deck side-effects: the shared deck-data hook, meeting reminders, the
// once-a-day digest, and the open-in-app helpers. Mounted once in App so
// notifications fire from any page, not just the Deck.

import { useEffect, useRef } from "react";
import { api, isTauri } from "../api";
import * as deck from "../lib/deck";
import { autoRecordTick } from "../lib/meetingRec";
import { codexAutoSync } from "../lib/codexSync";
import { announceEcho, echoConfigured, spokenTasks, syncStreamFlag } from "../lib/echo";
import { notifyDesktop } from "../lib/notify";
import { getSettings, useSettings, type AppSettings } from "../lib/settings";
import { withToast } from "../lib/toast";
import { useCachedAsync } from "../lib/useAsync";
import type { DeckDashboard } from "../types";
import { keyRef, keyConfigured } from "../lib/secrets";

/** Open an Asana task — the desktop app (asanadesktop://) when enabled, else web. */
export function openTask(url: string | null) {
  if (!url) return;
  const s = getSettings();
  const target = s.asanaOpenInApp && isTauri() ? deck.asanaDeepLink(url) ?? url : url;
  withToast(api.openUrl(target), { error: "Couldn't open task" });
}

/** Open a meeting — the Zoom/Teams desktop app when enabled, else the browser. */
export function openMeeting(url: string | null) {
  if (!url) return;
  const s = getSettings();
  const target = s.meetingsOpenInApp && isTauri() ? deck.meetingDeepLink(url) ?? url : url;
  withToast(api.openUrl(target), { error: "Couldn't open meeting" });
}

// Only mark this process's direct fetches. The shared fallback can still
// have live flags from a previous fetch and must never renew freshness.
let liveFetches = new WeakMap<DeckDashboard, number>();
export const liveDeckAt = (data: DeckDashboard) => liveFetches.get(data);

/** The live deck, or the desktop's cached copy when this client's own fetch
 * came back dead. Shared by the Deck UI and the AI shell's get_agenda tool. */
export async function fetchDeck(): Promise<DeckDashboard> {
  const settings = getSettings();
  const d = await api.getDeck({
    icsUrls: settings.icsUrls,
    asanaToken: keyRef("asana-token", settings.asanaToken),
    asanaProject: settings.asanaProject,
    asanaWorkspace: settings.asanaWorkspace,
  }).catch(error => {
    // Silent refresh keeps the visible Deck. Its former timestamp no
    // longer identifies a connected source.
    liveFetches = new WeakMap();
    throw error;
  });
  const fetchedAt = Date.now();
  // serve.exe can be firewalled off the internet, so remote
  // clients would only ever see sample data. The desktop app stashes each
  // live deck in the shared app state; clients whose own fetch came back
  // dead use that instead — the phone mirrors the desktop's deck.
  const calendarConfigured = settings.icsUrls.some((u) => u.trim());
  let cached: DeckDashboard | null = null;
  if (!d.live || (calendarConfigured && !d.eventsLive)) {
    try {
      const raw = await api.loadAppState("deck-cache");
      if (raw) cached = JSON.parse(raw) as DeckDashboard;
    } catch {
      /* corrupt/missing cache → fall through to whatever getDeck returned */
    }
  }
  // Events without eventsAt predate the sample-data fix and may be demo meetings.
  if (!d.live && cached?.live) return cached.eventsAt || !calendarConfigured ? cached : { ...cached, events: [] };
  const merged = deck.withLastGoodCalendar(d, cached, calendarConfigured, Date.now());
  if (d.live && isTauri()) liveFetches.set(merged, fetchedAt);
  if (merged.live && isTauri()) void api.saveAppState("deck-cache", JSON.stringify(merged)).catch(() => {});
  return merged;
}

export function useDeckData() {
  const settings = useSettings();
  const cfgKey = `${settings.icsUrls.join("|")}::${settings.asanaToken}::${settings.asanaProject}::${settings.asanaWorkspace}`;
  return useCachedAsync(`deck:${cfgKey}`, fetchDeck);
}

// Events already notified this session (keyed by title + start time).
const reminded = new Set<string>();
// ...and already spoken on the Echo (its lead time is longer, so its own set).
const announced = new Set<string>();
const DIGEST_KEY = "cipher-manager.deck-digest";
const RECAP_KEY = "cipher-manager.deck-recap";

function runChecks(d: DeckDashboard, s: AppSettings, now: Date) {
  if (!d.live) return; // never notify from sample data

  // Desktop only: the phone and browser tabs run these same checks, and each
  // would make the Echo repeat the announcement.
  const echo = isTauri() && echoConfigured();
  const say = (text: string) => {
    if (echo) void announceEcho(text).catch(() => {});
  };

  const allEvents = deck.parseEvents(d);
  const events = deck.todaysEvents(allEvents, now);

  // Auto-start/stop the meeting recorder alongside the calendar (opt-in).
  autoRecordTick(events, now, s.autoRecordMeetings);

  if (s.meetingReminders) {
    for (const e of events) {
      if (e.kind === "Block") continue;
      const mins = deck.minutesBetween(now, e.start);
      const key = `${e.title}|${e.start.getTime()}`;
      if (mins > 0 && mins <= 2 && !reminded.has(key)) {
        reminded.add(key);
        notifyDesktop(
          e.title,
          `Starts ${deck.relLabel(e.start, now)}${deck.whereOf(e) && `, ${deck.whereOf(e)}`}`,
          e.url ? () => openMeeting(e.url) : undefined
        );
      }
      // The Echo gets a longer lead than the desktop toast: time to walk back to the desk.
      if (mins > 0 && mins <= 10 && !announced.has(key)) {
        announced.add(key);
        say(`${e.title} starts in ${mins} minute${mins === 1 ? "" : "s"}`);
      }
    }
  }

  const meetings = events.filter((e) => e.kind !== "Block");
  const hidden = new Set(s.hiddenTags.map((t) => t.toLowerCase()));
  const tasks = deck.parseTasks(d).filter((t) => !t.tags.some((tag) => hidden.has(tag.toLowerCase())));
  const dueToday = tasks.filter((t) => deck.taskBucket(t.due, now) === "Today").map((t) => t.name);
  const overdue = tasks.filter((t) => deck.taskBucket(t.due, now) === "Overdue").length;
  const overdueSaid = overdue ? ` ${overdue} overdue.` : "";

  // Once-a-day digest at (or, if the app opens later, after) the chosen time.
  if (claimDaily(DIGEST_KEY, s.digestTime, now)) {
    const count = `${meetings.length} meeting${meetings.length === 1 ? "" : "s"}`;
    const first = meetings.find((e) => e.end > now);
    const firstText = first ? `first: ${deck.fmtTime(first.start)} ${first.title}` : "";
    notifyDesktop(
      "Your day ahead",
      `${count}${first ? ` (${firstText})` : ""}, ${dueToday.length} due today, ${overdue} overdue`
    );
    if (echo) {
      void spokenTasks(dueToday, "due today", `${dueToday.length} due today`).then((due) =>
        say(`Your day ahead: ${count}${first ? `, ${firstText}` : ""}. ${due}${overdueSaid}`)
      );
    }
  }

  // Weekday end-of-day recap: what's still open, and the next meeting.
  const weekday = now.getDay() >= 1 && now.getDay() <= 5;
  if (weekday && claimDaily(RECAP_KEY, s.recapTime, now)) {
    const next = allEvents
      .filter((e) => e.kind !== "Block" && e.start > now && !deck.sameDay(e.start, now))
      .sort((a, b) => a.start.getTime() - b.start.getTime())[0];
    const tomorrow = new Date(now);
    tomorrow.setDate(now.getDate() + 1);
    const day = next
      ? deck.sameDay(next.start, tomorrow)
        ? "tomorrow"
        : next.start.toLocaleDateString(undefined, { weekday: "long" })
      : "";
    notifyDesktop(
      "End of day",
      `${dueToday.length} still due today, ${overdue} overdue` +
        (next ? `. Next: ${day} ${deck.fmtTime(next.start)} ${next.title}` : "")
    );
    if (echo) {
      const nextSaid = next ? ` Next meeting: ${next.title}, ${day} at ${deck.fmtTime(next.start)}.` : "";
      const openCount = dueToday.length ? `${dueToday.length} still due today` : "Nothing left due today";
      void spokenTasks(dueToday, "still open today", openCount).then((open) =>
        say(`End of day. ${open}${overdueSaid}${nextSaid}`)
      );
    }
  }
}

/** deck.dueOnce against localStorage, recording the run. */
function claimDaily(key: string, time: string, now: Date): boolean {
  try {
    if (!deck.dueOnce(time, localStorage.getItem(key), now)) return false;
    localStorage.setItem(key, now.toDateString());
    return true;
  } catch {
    return false;
  }
}

export function DeckReminders() {
  const settings = useSettings();
  const configured = settings.icsUrls.length > 0 || keyConfigured("asana-token", settings.asanaToken);
  return configured ? <RemindersInner /> : null;
}

function RemindersInner() {
  const { data, refresh } = useDeckData();
  const dataRef = useRef(data);
  dataRef.current = data;
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  // Keep ~/.claude/cipher-deck/today.md current so headless skill runs
  // (morning-brief) can fold today's deck into their output.
  useEffect(() => {
    if (!data?.live) return;
    api
      .saveDeckSnapshot(deck.deckSnapshotMarkdown(data, new Date(), getSettings().hiddenTags))
      .catch(() => {
        /* best-effort */
      });
  }, [data]);

  // CipherCodex → vault: quiet daily sync (24h gate lives in codexAutoSync);
  // re-checked hourly so a long-running app still syncs the next day.
  useEffect(() => {
    const sync = () => void codexAutoSync(getSettings().vaultDir);
    sync();
    const t = setInterval(sync, 60 * 60_000);
    return () => clearInterval(t);
  }, []);

  // Keep Home Assistant's on-stream toggle in step with Twitch so the announce
  // script stays quiet on air. Desktop only: one writer.
  useEffect(() => {
    if (!isTauri()) return;
    const sync = () => void syncStreamFlag().catch(() => {});
    sync();
    const t = setInterval(sync, 60_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const check = () => {
      const d = dataRef.current;
      if (d) runChecks(d, getSettings(), new Date());
    };
    check();
    const tick = setInterval(check, 30_000);
    // Background re-fetch every 5 minutes so reminders and the Deck stay current.
    const re = setInterval(() => refreshRef.current(), 5 * 60_000);
    return () => {
      clearInterval(tick);
      clearInterval(re);
    };
  }, []);

  return null;
}
