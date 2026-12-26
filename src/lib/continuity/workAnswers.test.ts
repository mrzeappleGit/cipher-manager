import { expect, it } from "vitest";
import { answerWork, workContext } from "./workAnswers";
import { workIntent } from "./workIntent";
import type { Answer, Checkpoint, Fact, Snapshot } from "./client";

const now = +new Date(2026, 11, 13, 10);
const src = { enabled: true, canImport: false, status: "fresh", needsReview: false, lastAt: now } as const;
function task(id: string, name: string, at = now - 1000): Checkpoint {
  const goal: Fact = { kind: "user", source: "codex", text: "Build the " + name + " editor", at: at - 100,
    localRef: "/projects/" + name + "/sessions/" + id, provenance: "observed", confidence: "high" };
  const outcome = { ...goal, kind: "answer", text: "Saved a draft\nNext: Old suggestion", at };
  const action = { ...goal, kind: "correction", source: "user", provenance: "userConfirmed" as const,
    text: "Check the " + name + " export", localRef: "", at };
  return { id, projectId: "opaque-" + id, projectLabel: "D:/work/" + name, revision: 3, action, latest: outcome,
    goal, blocker: null, outcome, unfinished: action, done: false, dismissed: false, waiting: false, relinked: false,
    lastUserAt: goal.at, laterUntil: null, conflict: false, pinned: false };
}
function snapshot(...checkpoints: Checkpoint[]): Snapshot {
  return { generation: 7, policyRevision: 3, checkpoints, refreshedFor: null, unassigned: [], paused: false,
    roots: [], exclusions: [], retentionDays: 7, sources: { codex: src, missions: src, calendar: src, tasks: src },
    recommendation: { current: null, suggested: null, alternatives: [], reason: "", warnings: [], deadlineWarning: false } };
}
function ask(s: Snapshot, question = "Give me a work brief", project = "", extra?: Answer) {
  const ctx = workContext(s, now, new Map(s.checkpoints.map(c => [c.id, { to: c.latest.localRef }])));
  return answerWork(ctx, workIntent(question, ctx.projects, project), extra);
}
const items = (a: ReturnType<typeof ask>) => a.sections.flatMap(s => s.items);
const studio = task("x", "Studio");
const forest = task("y", "Forest", now - 5000);
const waiting = { ...forest, waiting: true, blocker: { ...forest.action, text: "Missing files" } };

it("answers the four work questions with timestamped, linked evidence and respects corrections", () => {
  const s = snapshot(waiting, studio);
  const a = ask(s);
  expect(a.sections.map(x => x.title)).toEqual(["Current work", "Where you left off", "Open blockers", "What to do next"]);
  expect(items(a).map(x => x.text)).toEqual(["Build the Studio editor", "Saved a draft", "Missing files", "Check the Studio export"]);
  for (const row of items(a)) {
    expect(row.evidence.every(e => e.at <= now && e.at > 0)).toBe(true);
    expect(row.evidence.some(e => e.to?.includes("/sessions/"))).toBe(true);
  }
  expect(items(a)[3].evidence[0].label).toBe("Your correction");
  expect(items(ask(s, "What's blocking me?", studio.projectId!))).toEqual([]);
  expect(items(ask(s, "What's blocking Forest?"))[0].text).toBe("Missing files");
});

it("does not pick background activity over recent intent or accept old follow-up text", () => {
  const save = { ...forest, lastUserAt: null, goal: null, latest: { ...forest.latest, kind: "save", at: now } };
  const a = ask(snapshot(save, studio), "What am I working on?");
  expect(items(a).map(i => i.project)).toEqual(["Studio"]);
  const replaced = { ...waiting, action: { ...waiting.action, at: now - 5 } };
  expect(items(ask(snapshot(replaced), "What's blocking me?"))).toEqual([]);
  expect(items(ask(snapshot(replaced), "What should I do next?"))[0].text).toBe(replaced.action.text);
});

it("uses accepted work only for completion questions", () => {
  const a = ask(snapshot(studio, { ...forest, done: true, completedAt: now - 5 }), "What did I finish?");
  expect(items(a).map(i => i.project)).toEqual(["Forest"]);
  expect(ask(snapshot(studio), "What did I finish?").summary).toMatch(/No completed work/);
});

it("does not broaden a selected, ambiguous, missing or named project", () => {
  const s = snapshot(forest, studio);
  expect(items(ask(s, "What's next for Studio?")).map(i => i.project)).toEqual(["Studio"]);
  expect(items(ask(s, "What's next for Studio?", forest.projectId!))).toEqual([]);
  expect(items(ask(s, "What's next for Atlantis?"))).toEqual([]);
  expect(items(ask(s, "What is my focus?", "missing"))).toEqual([]);
  const duplicate = snapshot(studio, task("z", "Studio"));
  expect(ask(duplicate, "status of Studio").summary).toMatch(/Several projects/);
  expect(items(ask(duplicate, "status of Studio", studio.projectId!))).toHaveLength(1);
});

it("does not leak ignored, disconnected, expired, conflicting, excluded or later work", () => {
  const s = snapshot(studio);
  for (const patch of [{ dismissed: true }, { relinked: true }, { laterUntil: now + 10 }, { conflict: true },
    { projectId: null }, { lastUserAt: now + 1 }, { latest: { ...studio.latest, at: now + 1 } }])
    expect(items(ask(snapshot({ ...studio, ...patch })))).toHaveLength(0);
  for (const patch of [{ enabled: false }, { lastAt: now - 600001 }, { lastAt: now + 1 }, { needsReview: true },
    { status: "disconnected" as const }, { lastAt: null }])
    expect(items(ask({ ...s, sources: { codex: { ...src, ...patch } } }))).toHaveLength(0);
  expect(items(ask({ ...s, paused: true }))).toHaveLength(0);
  expect(items(ask({ ...s, exclusions: ["d:\\WORK"] }))).toHaveLength(0);
  expect(items(ask(snapshot(task("x", "Studio", now - 90000000))))[0].note).toMatch(/Last known/);
});

it("honors priorities, hidden items and project scope when a deck commitment is due", () => {
  const s = snapshot(studio, { ...forest, pinned: true });
  s.graphTasks = [{ id: "t", title: "Prepare report", due: now - 100, fetchedAt: now }];
  const next = "What should I do next?";
  expect(items(ask(s, next)).map(i => i.project)).toEqual(["Forest", "Tasks", "Studio"]);
  s.hiddenToday = { "priority:y": now + 60000 };
  expect(items(ask(s, next))[0].evidence[0].to).toBe("/deck");
  expect(items(ask(s, next, studio.projectId!)).map(i => i.project)).toEqual(["Studio"]);
});

it("links mission readers but never turns evidence, arbitrary routes or paths into links", () => {
  for (const to of ["https://example.org", "/settings", "/projects/p/sessions/..%2Fsecret", "C:/private", "/missions/m1"]) {
    const unsafe = { ...studio, latest: { ...studio.latest, localRef: to } };
    expect(items(ask(snapshot(unsafe))).flatMap(i => i.evidence).some(e => !!e.to)).toBe(false);
  }
  const mission = { ...studio.latest, source: "missions", localRef: "/missions/m123" };
  const a = ask(snapshot({ ...studio, latest: mission, goal: mission }));
  expect(items(a)[0].evidence[0].to).toBe("/missions/m123");
});

it("requires matching terms, generation, project and source revisions for saved knowledge", () => {
  const s = snapshot(studio, forest);
  const h = { text: "Use cyan markers", kind: "Decision", evidence: "Readable", projectId: studio.projectId, sourceId: "a",
    lastKnown: false, at: now, sources: [{ id: "x", revision: 3, source: "codex", projectId: studio.projectId!, at: now }] };
  const extra: Answer = { generation: 7, evidence: [h], sourceIds: ["a"], allowed: [] };
  const lookup = (ans: Answer, project = "") => items(ask(s, "cyan markers", project, ans));
  expect(lookup(extra)[0].evidence[1].to).toBe(studio.latest.localRef);
  expect(lookup(extra, forest.projectId!)).toEqual([]);
  expect(lookup({ ...extra, generation: 8 })).toEqual([]);
  expect(items(ask(s, "cyan missing", "", extra))).toEqual([]);
  h.sources[0].revision++;
  expect(lookup(extra)).toEqual([]);
});
