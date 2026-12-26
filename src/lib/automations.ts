// Scheduled headless runs ("automations"): a prompt fired once a day at a set
// time while the app is open. Persisted in localStorage; executed by the
// AutomationRunner ticker mounted in App.

import { useSyncExternalStore } from "react";
import { mirrorAppState } from "./appState";
import { fmtTime, fmtWhen } from "./deck";
import { launchJob, startJob } from "./jobs";
import { notifyDesktop } from "./notify";
import { pushPhone } from "./ntfy";
import type { AuditEntry, Job } from "../types";

export interface Automation {
  id: string;
  name: string;
  prompt: string;
  /** "HH:MM" 24h local time. */
  time: string;
  /** Days of week this runs (JS getDay, 0 = Sunday). Absent = every day. */
  days?: number[];
  /** Model override for the run (optional; absent on pre-existing entries). */
  model?: string;
  /** Runs via Windows Task Scheduler even when the app is closed. */
  system?: boolean;
  enabled: boolean;
  /** toDateString() of the last day this fired (so it runs once per day). */
  lastRun: string | null;
  /** Today's failed scheduled launches: back off, then park for the day. */
  fail?: AutomationFail;
}

export interface AutomationFail {
  /** toDateString() of the failures; a new day starts clean. */
  day: string;
  count: number;
  /** Epoch ms before which the timer won't retry. */
  next: number;
  error: string;
}

/** Minutes to wait after the 1st and 2nd failed scheduled launch; the 3rd parks the day. */
const RETRY_MINUTES = [5, 15];
const MAX_LAUNCH_TRIES = 3;

const KEY = "cipher-manager.automations";

let items: Automation[] = load();
let listeners: Array<() => void> = [];
let sequence = 0;

function load(): Automation[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(items));
  } catch {
    /* ignore */
  }
  disk.onPersist();
  for (const l of listeners) l();
}

// Shared on-disk copy — see lib/appState.ts.
const disk = mirrorAppState(
  "automations",
  (raw) => {
    try {
      const v = JSON.parse(raw);
      if (Array.isArray(v)) {
        items = v;
        try {
          localStorage.setItem(KEY, raw);
        } catch {
          /* ignore */
        }
        for (const l of listeners) l();
      }
    } catch {
      /* bad file — keep local */
    }
  },
  () => JSON.stringify(items)
);

export const automationsReady = disk.ready;
const launching = new Set<string>();

export function automationDue(a: Automation, now = new Date()): boolean {
  if (!a.enabled || a.system || a.lastRun === now.toDateString()) return false;
  const f = a.fail;
  if (f && f.day === now.toDateString() && (f.count >= MAX_LAUNCH_TRIES || now.getTime() < f.next)) return false;
  if (a.days && !a.days.includes(now.getDay())) return false;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(a.time)) return false;
  const [h, m] = a.time.split(":").map(Number);
  return now.getHours() * 60 + now.getMinutes() >= h * 60 + m;
}

/** Manual and timer launches share acceptance bookkeeping and an in-flight guard. */
export async function runAutomation(id: string, { reveal = true, scheduled = false } = {}): Promise<string | null> {
  await automationsReady;
  const a = items.find((item) => item.id === id);
  if (!a || launching.has(id) || (scheduled && !automationDue(a))) return null;
  const canLaunch = () => {
    const current = items.find((item) => item.id === id);
    return !!current && (!scheduled || automationDue(current));
  };
  launching.add(id);
  try {
    const params = { skill: "automation", label: a.name, prompt: a.prompt, model: a.model, reveal, canLaunch };
    let jobId: string | null;
    if (scheduled) {
      try {
        jobId = await launchJob(params);
      } catch (e) {
        recordLaunchFailure(id, e instanceof Error ? e.message : String(e));
        return null;
      }
    } else {
      jobId = await startJob(params); // Run now keeps its toast and ignores the backoff
    }
    if (jobId) {
      markRan(id, new Date().toDateString());
      await disk.flush().catch(() => {}); // shared mirror already offers a retry toast
    }
    return jobId;
  } finally {
    launching.delete(id);
  }
}

/** Count a failed scheduled launch: wait 5 then 15 minutes, park after the
 * third, and alert once when the streak starts and once when it parks. */
function recordLaunchFailure(id: string, error: string): void {
  const a = items.find((x) => x.id === id);
  if (!a) return;
  const now = new Date();
  const day = now.toDateString();
  const count = a.fail?.day === day ? a.fail.count + 1 : 1;
  const next = now.getTime() + (RETRY_MINUTES[count - 1] ?? 0) * 60_000;
  items = items.map((x) => (x.id === id ? { ...x, fail: { day, count, next, error } } : x));
  persist();
  void disk.flush().catch(() => {});
  const alert: [string, string] | null =
    count === 1
      ? [`${a.name} couldn't launch`, `Trying again in ${RETRY_MINUTES[0]} min: ${error}`]
      : count === MAX_LAUNCH_TRIES
        ? [`${a.name} gave up for today`, `after ${MAX_LAUNCH_TRIES} tries: ${error}`]
        : null;
  if (alert) {
    void notifyDesktop(alert[0], alert[1]);
    void pushPhone(alert[0], alert[1], false).catch(() => {});
  }
}

export function addAutomation(a: Omit<Automation, "id" | "lastRun">): void {
  items = [...items, { ...a, id: `au${Date.now()}_${sequence++}`, lastRun: null }];
  persist();
}

export function toggleAutomation(id: string): void {
  items = items.map((a) => (a.id === id ? { ...a, enabled: !a.enabled } : a));
  persist();
}

export function removeAutomation(id: string): void {
  items = items.filter((a) => a.id !== id);
  persist();
}

export function markRan(id: string, day: string): void {
  items = items.map((a) => (a.id === id ? { ...a, lastRun: day, fail: undefined } : a));
  persist();
}

export function getAutomations(): Automation[] {
  return items;
}

export function useAutomations(): Automation[] {
  return useSyncExternalStore(
    (l) => {
      listeners.push(l);
      return () => {
        listeners = listeners.filter((x) => x !== l);
      };
    },
    getAutomations,
    getAutomations
  );
}

/** The name Windows knows an automation's task by. */
export function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Tells an automation's own runs. The app files them as "automation" under its name,
 * Windows under the task's slug; a Windows task has both once somebody pressed Run now. */
export function isRunOf(a: Automation): (run: { skill: string; label: string }) => boolean {
  const slug = slugify(a.name);
  return (run) => (run.skill === "automation" && run.label === a.name) || (!!a.system && run.label === slug);
}

export interface AutomationStatus {
  text: string;
  tone: "ok" | "muted" | "warn" | "bad";
  /** Longer detail for the hover title (a failed run's output tail). */
  title?: string;
}

/** An automation row's latest outcome: a running job, today's launch
 * failures, or the newest audit entry. */
export function automationStatus(
  a: Automation,
  history: AuditEntry[],
  jobs: Job[],
  { now = new Date() }: { now?: Date } = {}
): AutomationStatus | null {
  const mine = isRunOf(a);
  if (jobs.some((j) => j.status === "running" && mine(j))) return { text: "running", tone: "ok" };
  const f = a.fail;
  if (f && f.day === now.toDateString()) {
    return f.count >= MAX_LAUNCH_TRIES
      ? { text: `couldn't launch ×${f.count}, waiting until tomorrow: ${f.error}`, tone: "bad" }
      : { text: `couldn't launch ×${f.count}, trying again at ${fmtTime(new Date(f.next))}: ${f.error}`, tone: "bad" };
  }
  const e = history.find(mine);
  if (!e) return null;
  const t = fmtWhen(new Date(e.finishedAt ?? e.startedAt), now);
  if (e.status === "done") {
    const n = e.filed ?? 0;
    return n > 0
      ? { text: `done ${t}, ${n} file${n === 1 ? "" : "s"}`, tone: "ok" }
      : { text: `done ${t}, no files`, tone: "muted" };
  }
  if (e.status === "canceled") return { text: `canceled ${t}`, tone: "muted" };
  if (e.status === "interrupted") return { text: `interrupted ${t}, completion unknown`, tone: "warn" };
  const last = e.outputExcerpt.split("\n").map((l) => l.trim()).filter(Boolean).pop();
  return { text: `failed ${t}${last ? `: ${last}` : ""}`, tone: "bad", title: e.outputExcerpt.slice(-800) };
}
