import { expect, it } from "vitest";
import type { Checkpoint, Fact, KnowledgeHit, Snapshot, Source } from "./client";
import { nextLocalMidnight, planToday } from "./today";

const now = new Date(2026, 11, 13, 10).getTime();
const old = now - 3 * 86_400_000;
const source: Source = { status: "fresh", enabled: true, canImport: false, needsReview: false, lastAt: now };
function work(id: string, at = now, patch: Partial<Checkpoint> = {}): Checkpoint {
  const fact: Fact = { source: "codex", kind: "user", text: "Review " + id, localRef: "C:\\private\\file",
    confidence: "high", provenance: "observed", at };
  return { id, revision: 1, projectId: id, projectLabel: "Work / " + id, pinned: false,
    lastUserAt: at, dismissed: false, done: false, conflict: false, waiting: false, laterUntil: null,
    relinked: false, latest: fact, goal: fact, outcome: null, action: fact, unfinished: fact, blocker: null, ...patch };
}
function sample(...checkpoints: Checkpoint[]): Snapshot {
  return { generation: 3, policyRevision: 2, paused: false, retentionDays: 7, exclusions: [], refreshedFor: null,
    sources: { codex: source, tasks: source, calendar: source }, roots: [], checkpoints, unassigned: [],
    recommendation: { current: null, suggested: null, alternatives: [], reason: "", warnings: [], deadlineWarning: false } };
}
const plan = (s: Snapshot, hits: KnowledgeHit[] = []) => planToday(s, hits, now);
const blocked = work("Studio", old, { waiting: true, blocker: { ...work("Studio", old).latest,
  kind: "correction", text: "Missing shader archive", source: "user", provenance: "userConfirmed" } });
const upstream = work("Library", now - 2000, { done: true, completedAt: now - 1000 });

it("ranks pins, near meetings and fresh deadlines, deduplicating the same task from Resume and Deck", () => {
  const s = sample(work("late"), work("pin", old, { pinned: true }));
  const choice = { id: "m", source: "calendar", label: "Prepare for standup", localRef: "/deck",
    sourceAgeMs: 0, lastKnown: false, blocker: null, fetchedAt: now, dueAt: now + 60000 };
  s.recommendation.suggested = choice;
  s.recommendation.alternatives = [{ ...choice, source: "tasks", id: "over", label: "Overdue", dueAt: now - 100 }];
  s.graphTasks = [
    { id: "over", title: "Overdue", due: now - 100, fetchedAt: now },
    { id: "today", title: "By midnight", due: nextLocalMidnight(now) - 1, fetchedAt: now },
    { id: "later", title: "Tomorrow", due: nextLocalMidnight(now), fetchedAt: now },
    { id: "stale", title: "Stale", due: now - 100, fetchedAt: now - 600001 },
  ];
  expect(plan(s).priorities.map(i => i.title)).toEqual(["Review pin", "Prepare for standup", "Overdue", "By midnight", "Review late"]);
  expect(planToday(s, [], now + 600001).priorities).toEqual([]);
  s.recommendation.suggested = null;
  s.meetings = [{ occurrence: "m", at: choice.dueAt, title: "Deferred meeting", who: "" }];
  expect(plan(s).priorities.map(i => i.project)).not.toContain("Calendar");
});

it("requires 72 hours of inactivity and never guesses an unknown step or turns a wait into work", () => {
  const s = sample(blocked, work("quiet", old), work("recent", old + 1), work("empty", old, { unfinished: null }),
    work("updated", old, { lastUserAt: now }));
  const p = plan(s);
  expect(p.signals.map(i => i.project).sort()).toEqual(["Studio", "quiet"]);
  expect(p.priorities.map(i => i.project)).toEqual(["updated", "recent", "quiet"]);
  expect(JSON.stringify(p)).not.toContain("private");
  expect(p.signals[0].links[0].to).toBe("/map");
});

it("requires a directed dependency and later confirmed completion, and keeps the blocker", () => {
  const s = sample(blocked, upstream);
  s.projectLinks = [["Studio", "Library"]];
  expect(plan(s).signals[0].kind).toBe("stalled");
  s.dependencies = [["Library", "Studio"]];
  expect(plan(s).signals[0].kind).toBe("stalled");
  s.dependencies = [["Studio", "Library"]];
  expect(plan(s).signals[0]).toMatchObject({ kind: "unblocked", project: "Studio",
    evidence: [{ at: old }, { at: upstream.completedAt }] });
  expect(blocked.waiting).toBe(true);
  for (const patch of [{ done: false }, { completedAt: null }, { completedAt: old }, { completedAt: now + 1 },
    { conflict: true }, { relinked: true }, { dismissed: true }, { laterUntil: now + 1 }]) {
    s.checkpoints = [blocked, { ...upstream, ...patch }];
    expect(plan(s).signals[0].kind).toBe("stalled");
  }
  s.checkpoints = [{ ...blocked, action: { ...blocked.blocker!, text: "Try again", at: now } }, upstream];
  expect(plan(s).signals).toEqual([]);
});

it("promotes an open dependency of a blocked project over unrelated recent activity", () => {
  const s = sample(blocked, work("Other"), work("Library", now - 2000));
  s.dependencies = [["Studio", "Library"]];
  expect(plan(s).priorities[0].reason).toContain("Studio");
});

it("filters paused, disabled, stale and ambiguous evidence including secondary sources", () => {
  const s = sample(work("item", old));
  expect(plan({ ...s, paused: true })).toEqual({ priorities: [], signals: [], hiddenCount: 0 });
  for (const patch of [{ enabled: false }, { needsReview: true }, { status: "gap" as const }, { status: "stale" as const }]) {
    expect(plan({ ...s, sources: { codex: { ...source, ...patch } } }).signals).toEqual([]);
  }
  for (const patch of [{ projectId: null }, { dismissed: true }, { done: true }, { conflict: true },
    { laterUntil: now + 1 }, { goal: { ...work("item").latest, source: "disabled" } }]) {
    expect(plan(sample(work("item", old, patch)))).toMatchObject({ priorities: [], signals: [] });
  }
});

it("shows two attributable reports and a previously confirmed fix only while its source is in scope", () => {
  const report = { ...work("A").latest, text: "Renderer failed E0425" };
  const a = work("A", now, { goal: report, latest: report });
  const b = work("B", old, { goal: { ...report, at: old }, done: true });
  const fix: KnowledgeHit = { id: "fix", kind: "solution", at: now - 1000, projectId: "B", text: "Restore renderer imports",
    evidence: "E0425", lastKnown: true, replaces: null, sources: [{ id: "B", projectId: "B", source: "codex", at: old, revision: 1 }] };
  const signals = plan(sample(a, b), [fix]).signals;
  expect(signals.map(i => i.kind)).toEqual(["solution", "recurring"]);
  expect(signals[0].caution).toContain("Older");
  expect(signals[1].evidence.map(e => e.label)).toEqual(["A", "B"]);
  expect(plan(sample(a, { ...b, dismissed: true }), [fix]).signals).toEqual([]);
  expect(plan(sample(a, b), [{ ...fix, sources: [{ ...fix.sources[0], source: "off" }] }]).signals.map(i => i.kind))
    .toEqual(["recurring"]);
});

it("hides one kind until local midnight, filling open slots before imposing limits", () => {
  const s = sample(...Array.from({ length: 10 }, (_, n) => work(String(n), old)));
  expect(nextLocalMidnight(now)).toBe(new Date(2026, 11, 14).getTime());
  s.hiddenToday = { "priority:0": nextLocalMidnight(now), "priority:1": now };
  const p = plan(s);
  expect(p.hiddenCount).toBe(1);
  expect(p.priorities.map(i => i.project)).toEqual(["1", "2", "3", "4", "5"]);
  expect(p.signals).toHaveLength(8);
  expect(p.signals[0].id).toBe("stalled:0");
});
