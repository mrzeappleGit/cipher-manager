import type { Checkpoint, GrantScope, Snapshot } from "./client";
import { sourceName } from "./sources";

const week = 7 * 86_400_000;
const sessions = new Set(["codex", "claude", "antigravity"]);
const pathKey = (s: string) => s.trim().toLowerCase().replaceAll("\\", "/")
  .replace(/^\/\/\?\/unc\//, "//").replace(/^\/\/\?\//, "").replace(/\/+$/, "");
const leaf = (label: string) => label.split(/[\\/]/).map(s => s.trim()).filter(Boolean).at(-1) ?? "";
const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}_-]+/gu)?.join(" ") ?? "";
const generic = new Set(["project", "projects", "work", "team", "planning", "review", "meeting", "test",
  "design", "client", "personal", "notes", "daily", "main", "development", "documents", "desktop"]);

export interface AutomationIdea {
  key: string;
  revision: string;
  label: string;
  reason: string;
  sources: string[];
  projectId: string;
  trigger: GrantScope["trigger"];
  title?: string;
}

function fresh(s: Snapshot, key: string, now: number) {
  const source = s.sources[key];
  return source?.enabled && !source.needsReview && source.status === "fresh" &&
    source.lastAt != null && source.lastAt <= now && now - source.lastAt <= 600_000;
}

// Use the last actual instruction on each local day. A busy day with many
// threads gets just one vote. Use the upper median to favor the later time.
function dailyTime(days: Map<string, number>) {
  const minutes = [...days.values()].map(at => {
    const date = new Date(at);
    return date.getHours() * 60 + date.getMinutes();
  }).sort((a, b) => a - b);
  const median = minutes[Math.floor(minutes.length / 2)];
  return (Math.floor(median / 30) * 30 + 30) % 1440;
}

export function automationIdeas(s: Snapshot, now: number): AutomationIdea[] {
  if (s.paused || !s.grants || !s.grantSources || !Number.isSafeInteger(s.policyRevision) ||
      !Number.isSafeInteger(now) || !s.retentionDays) return [];
  const since = now - Math.min(7, s.retentionDays) * 86_400_000;
  const labels = new Map<string, string>();
  const excluded = new Set<string>();
  const rules = s.exclusions.map(pathKey);
  for (const root of s.roots) {
    const path = pathKey(root.path);
    if (rules.some(rule => path === rule || path.startsWith(rule + "/"))) excluded.add(root.id);
    else labels.set(root.id, root.path);
  }
  const grouped = new Map<string, Checkpoint[]>();
  const names = new Map(labels);
  for (const c of s.checkpoints) {
    const id = c.projectId, goal = c.goal;
    if (!id || c.relinked || excluded.has(id)) continue;
    if (c.projectLabel && !names.has(id)) names.set(id, c.projectLabel);
    if (!goal || goal.kind !== "user" || goal.provenance !== "observed" || goal.confidence !== "high" || !goal.localRef.trim() ||
        !sessions.has(goal.source) || !goal.text.trim() || goal.at !== c.lastUserAt ||
        !Number.isSafeInteger(goal.at) || goal.at < since || c.conflict || c.dismissed || c.waiting ||
        (c.laterUntil && c.laterUntil > now) || !c.latest.text.trim() ||
        !s.grantSources[id]?.includes(goal.source) || !fresh(s, goal.source, now)) continue;
    // Native session checkpoints belong to one source. Skip mixed or edited
    // work instead of expanding a recommendation to cover extra inputs.
    if ([c.latest, c.action, c.outcome, c.unfinished, c.blocker, goal]
      .some(f => f && (f.source !== goal.source || f.at <= 0 || f.at > now))) continue;
    if (c.projectLabel && !labels.has(id)) labels.set(id, c.projectLabel);
    if (!grouped.has(id)) grouped.set(id, []);
    grouped.get(id)!.push(c);
  }

  const daily: AutomationIdea[] = [], briefs: AutomationIdea[] = [];
  const meetings = fresh(s, "calendar", now) ? s.meetings ?? [] : [];
  const byProject = new Map<string, typeof meetings[number]>();
  const projects = [...names].map(([id, label]) => ({ id, name: words(leaf(label)) }))
    .filter(({ name }) => name.length >= 4 && /\p{L}/u.test(name) && !generic.has(name));
  const occurrences = new Map<string, number>();
  for (const m of meetings) occurrences.set(m.occurrence, (occurrences.get(m.occurrence) ?? 0) + 1);
  for (const m of meetings) {
    if (!/^[0-9a-f]{64}$/.test(m.occurrence) || !Number.isSafeInteger(m.at) || m.at <= now + 900_000 || m.at > now + week ||
        (m.who && !/^\d+ attendees?$/.test(m.who)) ||
        occurrences.get(m.occurrence) !== 1 ||
        s.grants.some(g => g.scope.trigger.type === "meeting" && g.scope.trigger.occurrence === m.occurrence)) continue;
    const title = " " + words(m.title) + " ";
    const matches = projects.filter(({ name }) => title.includes(" " + name + " "));
    // An exact name in the title is a suggestion only. The user links the
    // occurrence at review. Ambiguity includes projects without recent work.
    if (matches.length !== 1) continue;
    const { id, name } = matches[0];
    if (name !== words(leaf(labels.get(id) ?? ""))) continue;
    if (m.at < (byProject.get(id)?.at ?? Infinity)) byProject.set(id, m);
  }

  for (const [projectId, work] of grouped) {
    const label = labels.get(projectId);
    if (!label) continue;
    work.sort((a, b) => b.lastUserAt! - a.lastUserAt! || a.id.localeCompare(b.id));
    const days = new Map<string, number>();
    const threads = new Set<string>();
    for (const c of work) {
      const at = c.lastUserAt!, day = new Date(at).toDateString();
      threads.add(c.goal!.source + ":" + c.goal!.localRef);
      if (!days.has(day)) days.set(day, at);
    }
    const open = work.filter(c => !c.done && (c.pinned || c.unfinished?.text.trim() || c.blocker?.text.trim()));
    if (!open.length) continue;
    const add = (trigger: GrantScope["trigger"], eligible: Checkpoint[], reason: string, title?: string) => {
      const sources = [...new Set(eligible.map(c => c.latest.source))].sort();
      const key = trigger.type === "daily" ? "daily:" + projectId : "meeting:" + trigger.occurrence;
      // Harmless refreshes change generation and source cursors. Invalidate
      // editing only when the policy, evidence or proposed scope changes.
      const revision = JSON.stringify([s.policyRevision, projectId, label, trigger, title, sources,
        work.map(c => [c.id, c.revision, c.lastUserAt, c.latest.source, c.pinned, c.done])]);
      const list = trigger.type === "daily" ? daily : briefs;
      list.push({ key, revision, projectId, label, trigger, sources, reason, title });
    };
    if (days.size >= 2 && threads.size >= 2 &&
        !s.grants.some(g => g.scope.trigger.type === "daily" && g.scope.projectId === projectId)) {
      const providers = [...new Set(work.map(c => sourceName(c.latest.source)))].sort().join(", ");
      add({ type: "daily", minute: dailyTime(days) }, open,
        `You worked in ${threads.size} sessions over ${days.size} days in the past week (${providers}). ` +
        (open.some(c => c.pinned) ? "You pinned open work." : "A step is still open.") +
        " Cipher used your last message each day to suggest a time.");
    }
    const steps = open.filter(c => c.unfinished?.text.trim() || c.blocker?.text.trim());
    const meeting = byProject.get(projectId);
    if (steps.length && meeting) {
      const { occurrence, at, title } = meeting;
      add({ type: "meeting", occurrence, at }, steps,
        "The calendar title names this project and a recent session has an open step. Check the match before linking.", title);
    }
  }
  const start = (i: AutomationIdea) => i.trigger.type === "meeting" ? i.trigger.at : Infinity;
  return [...briefs.sort((a, b) => start(a) - start(b)), ...daily];
}
