// The projects as houses: how many sessions each has, how many of the last 7 days, and what in it waits for the user.

import { useEffect, useMemo, useRef } from "react";
import { api, isSnapshot } from "../api";
import type { ProjectSummary } from "../types";
import { deriveAttention, useAttentionDismissals, visibleAttention, type AttentionItem } from "./attention";
import type { Lot } from "./city";
import { useDay, useNow } from "./day";
import { sampleParts } from "./deck";
import { useJobs } from "./jobs";
import { useMissions } from "./missions";
import { useSettings } from "./settings";
import { useCachedAsync } from "./useAsync";

export const WEEK = 7 * 86_400_000;

/** Its sessions of the last 7 days. An older server only says when the last one was. */
export const recentSessions = ({ sessionTimes, lastActivity }: Pick<ProjectSummary, "sessionTimes" | "lastActivity">, now: number): number =>
  (sessionTimes ?? (lastActivity ? [lastActivity] : [])).filter((t) => now - Date.parse(t) < WEEK).length;

const folder = (path: string) => `${path.replace(/[\\/]+/g, "/").replace(/\/$/, "").toLowerCase()}/`;
/** The project a folder belongs to: the one with the longest path that holds it. */
export function projectOf<P extends { path: string }>(projects: readonly P[], cwd?: string | null): P | undefined {
  if (!cwd) return undefined;
  const at = folder(cwd);
  return projects.filter((p) => p.path && at.startsWith(folder(p.path))).sort((a, b) => b.path.length - a.path.length)[0];
}

/** With fewer live projects than this the quiet ones stand between them, or the street would be empty. */
const STREET = 14;

export interface City {
  /** Every project worked on in the last 7 days, or with something waiting or running in it, and some quiet ones if there is room. */
  lots: Lot[];
  /** The other quiet projects: dark blocks behind. */
  behind: number;
  /** All projects without a session in the last 7 days. */
  quiet: number;
  /** Sessions of the last 7 days: as many as there are lit windows. */
  sessions: number;
}

export function cityOf(projects: readonly ProjectSummary[], { needs = [], running = [], now }: { needs?: readonly AttentionItem[]; running?: readonly { cwd: string | null }[]; now: number }): City {
  const marks = new Map<string, number>();
  for (const n of needs) {
    const id = projectOf(projects, n.cwd)?.id;
    if (id) marks.set(id, (marks.get(id) ?? 0) + 1);
  }
  const busy = new Set(running.map((j) => projectOf(projects, j.cwd)?.id));
  const all = projects.map((p): Lot => ({ id: p.id, name: p.name, all: p.sessionCount, lit: Math.min(p.sessionCount, recentSessions(p, now)), needs: marks.get(p.id) ?? 0, running: busy.has(p.id) }));
  const live = all.filter((l) => l.lit || l.needs || l.running);
  const rest = all.filter((l) => !live.includes(l)).sort((a, b) => b.all - a.all);
  const between = rest.slice(0, Math.max(0, STREET - live.length));
  return { lots: [...live, ...between], behind: rest.length - between.length, quiet: all.filter((l) => !l.lit).length, sessions: all.reduce((n, l) => n + l.lit, 0) };
}

/** Everything that waits for the user, less what they have dismissed. */
export function useNeeds(): AttentionItem[] {
  const { hiddenTags } = useSettings();
  const missions = useMissions();
  const { jobs } = useJobs();
  const { deck, live, now } = useDay();
  const dismissed = useAttentionDismissals();
  const today = now.toDateString();
  return useMemo(() => {
    const tasks = live && deck && !sampleParts(deck.source ?? "").tasks ? deck.tasks.filter((t) => !t.tags.some((tag) => hiddenTags.includes(tag))) : [];
    return visibleAttention(
      deriveAttention({
        missions: missions.filter((m) => !m.goal?.archived), // what belongs to an archived goal rests with it
        jobs,
        live,
        now: new Date(today),
        tasks: tasks.map((t, i) => ({ id: t.url || `${t.name}-${i}`, title: t.name, due: t.due, href: "/deck" })),
      }),
      dismissed
    );
  }, [missions, jobs, deck, live, today, hiddenTags, dismissed]);
}

/**
 * Counts the sessions and tokens again when a new day begins, or an app left open says "0 today" from then on.
 * Not more often: with a few hundred sessions one count reads files for up to a minute.
 */
export function useDailyCount() {
  const today = useNow().toDateString();
  const { refresh: projects } = useCachedAsync("projects", () => api.listProjects());
  const { refresh: usage } = useCachedAsync("usageStats", () => api.getUsageStats());
  const counted = useRef(today);
  useEffect(() => {
    if (counted.current === today || isSnapshot()) return;
    counted.current = today;
    void api.refresh().then(() => Promise.all([projects(), usage()])).catch(() => {}); // the old numbers stay, with their time
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [today]);
}

export function useCity() {
  const projects = useCachedAsync("projects", () => api.listProjects());
  const needs = useNeeds();
  const { jobs } = useJobs();
  const now = useNow().getTime();
  const running = useMemo(() => jobs.filter((j) => j.status === "running"), [jobs]);
  const city = useMemo(() => cityOf(projects.data ?? [], { needs, running, now }), [projects.data, needs, running, now]);
  return { ...city, needs, running, projects: projects.data, loading: projects.loading, error: projects.error, countedAt: projects.updatedAt, reload: projects.reload };
}
