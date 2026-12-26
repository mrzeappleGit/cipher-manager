import type { Checkpoint, Fact, KnowledgeEntry, KnowledgeHit, MemoryGoal, Snapshot } from "./client";
import { learnMemory, type MemoryCandidate } from "./memoryLearning";
import { sourceName } from "./sources";

export type MemoryFact = { label: string; text: string; at: number; source: string };
export function memoryWork(s: Snapshot, projectId: string | null, now: number) {
  const enabled = (key: string) => s.sources[key]?.enabled && !s.sources[key].needsReview &&
    s.sources[key].status === "fresh";
  return s.paused ? [] : s.checkpoints.filter(c =>
    c.projectId && (!projectId || c.projectId === projectId) && !c.dismissed && !c.relinked &&
    !c.conflict && !(c.laterUntil && c.laterUntil > now) && enabled(c.latest.source) &&
    c.latest.at <= now && c.latest.at > 0 &&
    [c.goal, c.outcome, c.action, c.blocker].every(f => !f || f.at <= now && f.at > 0 &&
      (enabled(f.source) || (f.provenance === "userConfirmed" && ["user", "decision"].includes(f.source)))))
    .sort((a, b) => b.latest.at - a.latest.at || a.id.localeCompare(b.id));
}

// Keep facts tied to one active objective. A newer file save on another
// thread must not become the outcome of this objective.
export function projectFacts(work: Checkpoint[], focus?: string, goals: MemoryGoal[] = []): MemoryFact[] {
  const facts: MemoryFact[] = [];
  const acknowledgement = /^(?:yes|okay|ok|sure|go ahead|yes,? go ahead|keep going|continue|thanks|do it|[a-d])[.! ]*$/i;
  function add(label: string, f?: Fact | null, at = f?.at) {
    if (!f || !at || !f.text.trim() || acknowledgement.test(f.text.trim()) || facts.some(i => i.text === f.text)) return;
    const source = f.provenance === "userConfirmed" ? "Confirmed by you" :
      sourceName(f.source) + (f.provenance === "inferred" ? ", inferred" : "");
    facts.push({ label, text: f.text, source, at });
  }
  const active = work.filter(c => !c.done && (c.goal || c.unfinished || c.blocker));
  const c = active.find(c => c.pinned) ?? active.find(c => c.id === focus) ?? active[0];
  if (c) {
    add("Current goal", c.goal);
    if (!facts.length && c.goal) {
      const previous = goals.find(g => g.checkpoint === c.id && g.goal.at < c.goal!.at &&
        g.text.trim().length >= 12 && !acknowledgement.test(g.text.trim()));
      if (previous) add("Earlier request", { ...c.goal, text: previous.text, at: previous.goal.at });
    }
    const waiting = c.waiting && !(c.action.provenance === "userConfirmed" && c.blocker && c.action.at > c.blocker.at);
    if (waiting || c.blocker && !c.waiting) add(waiting ? "Waiting on" : "Blocker", c.blocker);
    if (!waiting) add("Next step", c.unfinished);
    if (c.outcome && c.outcome.kind !== "suggestion") {
      // An older answer can contain a next step the user has since corrected.
      const text = c.outcome.text.replace(/^\s*(next|next step|follow-up):.*$/gim, "").trim();
      if (text) add("Last result", { ...c.outcome, text });
    }
  }
  const done = work.filter(c => c.done && c.completedAt && c.goal)
    .sort((a, b) => b.completedAt! - a.completedAt!)[0];
  if (done) add("Completed goal", done.goal, done.completedAt!);
  if (!facts.length) add("Latest observation", work[0]?.latest);
  return facts;
}

export function proposeMemories(work: Checkpoint[], goals: MemoryGoal[], entries: KnowledgeHit[],
  now: number, across: boolean, retentionDays: number) {
  const byId = new Map(work.map(c => [c.id, c]));
  const refs = new Map<string, KnowledgeEntry["sources"][number]>();
  const observations: Checkpoint[] = [];
  for (const { checkpoint, goal, text, source } of goals) {
    const c = byId.get(checkpoint);
    if (!c || c.latest.source !== source || !goal.proof || goal.at > now ||
        goal.at < now - Math.min(30, retentionDays) * 86_400_000 || goal.at > c.latest.at) continue;
    refs.set(goal.proof, { id: c.id, revision: c.revision, goal });
    observations.push({ ...c, id: goal.proof, goal: { text, source, at: goal.at, localRef: c.latest.localRef,
      kind: "user", provenance: "observed", confidence: "high" } });
  }
  const { candidates, warnings } = learnMemory(observations, entries, now, across);
  const citations = (item: MemoryCandidate) => item.sources.map(src => refs.get(src.id)!);
  // Edited statements still represent the same reviewed message.
  const proposed = candidates.filter(item => !entries.some(e => e.kind === item.kind && e.at >= item.at &&
    e.sources.some(s => citations(item).some(ref => s.id === ref.id && s.at === ref.goal?.at))));
  return { candidates: proposed, warnings, citations };
}

export async function memoryKey(id: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
}
