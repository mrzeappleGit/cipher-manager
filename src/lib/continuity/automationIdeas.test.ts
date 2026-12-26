import { expect, it } from "vitest";
import { automationIdeas } from "./automationIdeas";
import type { Checkpoint, Fact, GrantScope, Snapshot, Source } from "./client";

const now = new Date(2026, 11, 13, 10).getTime();
const fresh: Source = { enabled: true, needsReview: false, canImport: false, status: "fresh", lastAt: now };
const meeting = { occurrence: "a".repeat(64), at: now + 3_600_000, title: "[Aurora] Design review", who: "" };
function session(id: string, day: number, source = "codex", hour = 17, minute = 10): Checkpoint {
  const fact: Fact = { source, kind: "user", text: "sensitive evidence", localRef: "secret/" + id,
    at: new Date(2026, 11, day, hour, minute).getTime(), confidence: "high", provenance: "observed" };
  return { id, revision: 1, projectId: "p", projectLabel: "Work / Aurora", relinked: false,
    lastUserAt: fact.at, action: fact, latest: fact, goal: fact, unfinished: fact, blocker: null, outcome: null,
    dismissed: false, pinned: false, conflict: false, done: false, waiting: false, laterUntil: null };
}
function sample(...checkpoints: Checkpoint[]): Snapshot {
  return { policyRevision: 4, generation: 20, paused: false, retentionDays: 7, exclusions: [], roots: [],
    grantSources: { p: ["codex", "claude", "git"] }, sources: { codex: fresh, claude: fresh, calendar: fresh, git: fresh },
    grants: [], meetings: [], checkpoints, unassigned: [], refreshedFor: null,
    recommendation: { current: null, suggested: null, alternatives: [], warnings: [], deadlineWarning: false, reason: "" } };
}
const earlier = session("other", 11, "claude");
const recent = session("newest", 12);
const plan = (s: Snapshot) => automationIdeas(s, now);
const forMeeting = (c = recent) => ({ ...sample(c), meetings: [meeting] });

it("derives the local time from the last instruction per day and keeps private details out of the idea", () => {
  const s = sample(recent, earlier, session("early", 11, "codex", 6), session("other day", 10, "codex", 15));
  expect(plan(s)).toMatchObject([{ projectId: "p", label: "Work / Aurora", trigger: { type: "daily", minute: 1050 },
    sources: ["claude", "codex"], reason: expect.stringContaining("4 sessions over 3 days") }]);
  expect(JSON.stringify(plan(s))).not.toMatch(/secret|sensitive/);
  expect(plan({ ...s, checkpoints: s.checkpoints.slice().reverse(), generation: 25 })).toEqual(plan(s));
  expect(plan(sample(session("a", 12, "codex", 23, 55), session("b", 11, "codex", 23, 50)))[0].trigger)
    .toEqual({ type: "daily", minute: 0 });
});

it("allows pins but restricts proposed reads to sources with open work", () => {
  const s = sample({ ...earlier, done: true }, { ...recent, unfinished: null });
  expect(plan(s)).toEqual([]);
  s.checkpoints[1].pinned = true;
  expect(plan(s)).toMatchObject([{ sources: ["codex"], reason: expect.stringContaining("pinned") }]);
  s.checkpoints[1].done = true;
  expect(plan(s)).toEqual([]);
});

it("does not count a repeated session, same day, future, stale, other project or unattended activity", () => {
  for (const c of [
    session(recent.id, 10), session("same date", 12), session("future", 14), session("old", 1), session("save", 11, "git"),
    { ...earlier, projectId: "other" }, { ...earlier, lastUserAt: null },
    { ...earlier, goal: { ...earlier.goal!, provenance: "inferred" as const } },
    { ...earlier, goal: { ...earlier.goal!, kind: "answer" } },
    { ...earlier, action: { ...earlier.action, source: "user" } },
    { ...earlier, relinked: true }, { ...earlier, dismissed: true }, { ...earlier, waiting: true },
    { ...earlier, conflict: true }, { ...earlier, laterUntil: now + 1 },
  ]) expect(plan(sample(c, recent))).toEqual([]);
});

it("requires policy-scoped sources, active history, known grants and fresh cursors", () => {
  const s = { ...sample(earlier, recent), meetings: [meeting] };
  const changes: Partial<Snapshot>[] = [{ paused: true }, { grants: undefined }, { grantSources: undefined },
    { grantSources: { p: ["git"] } }, { grantSources: {} }];
  for (const patch of changes) expect(plan({ ...s, ...patch })).toEqual([]);
  expect(plan({ ...s, retentionDays: 1 }).map(i => i.trigger.type)).toEqual(["meeting"]);
  expect(plan({ ...s, roots: [{ id: "p", path: "C:/other/Aurora" }], exclusions: ["c:/other"] })).toEqual([]);
  for (const change of [{ enabled: false }, { status: "stale" as const }, { needsReview: true },
    { lastAt: null }, { lastAt: now + 1 }, { lastAt: now - 600_001 }]) {
    expect(plan({ ...s, sources: { codex: { ...fresh, ...change }, calendar: fresh } })).toEqual([]);
    expect(plan({ ...forMeeting(), sources: { codex: fresh, calendar: { ...fresh, ...change } } })).toEqual([]);
  }
  expect(automationIdeas(s, now + 600_001)).toEqual([]);
});

it("binds only one explicit project match and needs a current next step for a brief", () => {
  const s = forMeeting();
  expect(plan(s)).toMatchObject([{ title: meeting.title, sources: ["codex"],
    trigger: { type: "meeting", occurrence: meeting.occurrence, at: meeting.at } }]);
  expect(plan(forMeeting({ ...recent, pinned: true, unfinished: null }))).toEqual([]);
  expect(plan({ ...s, meetings: [meeting, meeting] })).toEqual([]);
  for (const path of ["C:/other/Aurora", "C:/other/Design review"])
    expect(plan({ ...s, roots: [{ path, id: "other" }] })).toEqual([]);
  for (const patch of [{ title: "Review" }, { title: "AURORAS" }, { title: "Aurora-Archive" }, { occurrence: "" },
    { at: now + 900_000 }, { at: now + 8 * 86_400_000 }])
    expect(plan({ ...s, meetings: [{ ...meeting, ...patch }] })).toEqual([]);
});

it("mirrors native uniqueness even for exhausted or expired grants awaiting revocation", () => {
  const s = { ...sample(earlier, recent), meetings: [meeting] };
  const scope: GrantScope = { projectId: "p", sources: ["codex"], folderId: "private-review", operation: "handoff",
    trigger: { type: "daily", minute: 30 }, runLimit: 2, expiresAt: now - 10 };
  s.grants = [{ id: "d", createdAt: 1, remaining: 0, revision: 2, scope }];
  expect(plan(s).map(i => i.trigger.type)).toEqual(["meeting"]);
  s.grants.push({ ...s.grants[0], id: "m", remaining: 1, scope: { ...scope, projectId: "other", operation: "meetingBrief",
    sources: ["codex", "calendar"], runLimit: 1, expiresAt: meeting.at,
    trigger: { type: "meeting", occurrence: meeting.occurrence, at: meeting.at } } });
  expect(plan(s)).toEqual([]);
  s.grants.shift();
  expect(plan(s).map(i => i.trigger.type)).toEqual(["daily"]);
});
