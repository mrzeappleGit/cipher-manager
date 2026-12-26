import { useSyncExternalStore } from "react";
import { mirrorAppState } from "./appState";
import { daysUntil } from "./deck";
import { formatDate } from "./format";

export interface AttentionItem { id: string; title: string; detail: string; href: string; tone: "ok" | "warn" | "bad"; action: string; /** The folder it happens in, if it has one. */ cwd?: string | null }
interface AttentionInput {
  missions: Array<{ id: string; title: string; status: string; updatedAt: string; cwd?: string; runs: Array<{ jobId?: string; requestId: string; status: string }> }>;
  jobs: Array<{ id: string; label: string; status: string; finishedAt: string | null; cwd?: string | null }>;
  live: boolean;
  tasks?: Array<{ id: string; title: string; due: string; href: string }>;
  now?: Date;
}

const TROUBLE: Record<string, string> = { failed: "The latest run failed", uncertain: "The latest run may not have finished", interrupted: "The latest run was interrupted" };

export function deriveAttention({ missions, jobs, live, tasks = [], now = new Date() }: AttentionInput): AttentionItem[] {
  const items: AttentionItem[] = [];
  const linked = new Set(missions.flatMap((m) => m.runs.map((r) => r.jobId)));
  for (const m of missions) {
    const run = m.runs.at(-1);
    const trouble = run && TROUBLE[run.status];
    if (["complete", "archived"].includes(m.status) || !(m.status === "review" || m.status === "blocked" || trouble)) continue;
    const reviewing = m.status === "review" && !trouble;
    items.push({ id: `mission:${m.id}:${m.status}:${run?.requestId ?? ""}:${run?.status ?? ""}`, title: m.title,
      detail: trouble || (reviewing ? "Finished and ready to review" : "Blocked"), href: `/missions/${m.id}`,
      tone: trouble ? "bad" : reviewing ? "ok" : "warn", action: reviewing ? "Review" : "Open", cwd: m.cwd });
  }
  for (const j of jobs) if (j.status === "failed" && !linked.has(j.id)) items.push({ id: `job:${j.id}:${j.finishedAt}`, title: j.label, detail: "This run failed", href: `/jobs/${encodeURIComponent(j.id)}`, tone: "bad", action: "Output", cwd: j.cwd });
  if (live) {
    for (const t of tasks) {
      const due = new Date(t.due);
      const days = daysUntil(due, now);
      if (days < 0) items.push({ id: `task:${t.id}:${t.due}:${now.toDateString()}`, title: t.title, detail: `Was due ${days === -1 ? "yesterday" : formatDate(due.toISOString())}`, href: t.href, tone: "bad", action: "Open" });
    }
  }
  return items;
}

export const visibleAttention = (items: AttentionItem[], dismissed: readonly string[]) => items.filter((i) => !dismissed.includes(i.id)).slice(0, 12);
const KEY = "cipher-manager.attention";
let dismissed: string[] = [];
const listeners = new Set<() => void>();
function restore(raw: string) {
  const v: unknown = JSON.parse(raw);
  if (!Array.isArray(v) || !v.every((s) => typeof s === "string" && s.length <= 500)) throw new Error("Invalid attention state");
  dismissed = v.slice(-500);
  for (const l of listeners) l();
}
try { restore(localStorage.getItem(KEY) || "[]"); } catch { /* keep a usable empty state */ }
const mirror = mirrorAppState("attention", restore, () => JSON.stringify(dismissed), { validate: (raw) => { const v = JSON.parse(raw); if (!Array.isArray(v) || !v.every((s) => typeof s === "string" && s.length <= 500)) throw new Error("Invalid attention state"); } });
export function dismissAttention(id: string) {
  dismissed = [...new Set([...dismissed, id])].slice(-500);
  try { localStorage.setItem(KEY, JSON.stringify(dismissed)); } catch { /* disk mirror remains available */ }
  mirror.onPersist();
  for (const l of listeners) l();
}
export function useAttentionDismissals() { return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => dismissed, () => dismissed); }
