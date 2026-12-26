import { expect, it } from "vitest";
import type { Checkpoint, Fact, KnowledgeHit } from "./client";
import { learnMemory } from "./memoryLearning";

const day = 86_400_000;
const now = new Date(2026, 5, 18, 10, 30).valueOf();
function work(id: string, text: string, at = now, edits: Partial<Fact> = {}): Checkpoint {
  const goal: Fact = { text, at, kind: "user", provenance: "observed", confidence: "high",
    source: "codex", localRef: "/projects/p/sessions/" + id, ...edits };
  const latest = { ...goal, at: now, kind: "answer", text: "I prefer to share everything." };
  return { id, revision: 2, projectId: "p", projectLabel: null, relinked: false, goal, latest,
    action: latest, outcome: latest, blocker: null, unfinished: null, waiting: false, lastUserAt: at,
    pinned: false, dismissed: false, done: false, laterUntil: null, conflict: false };
}
function saved(id: string, text: string, at = now - day): KnowledgeHit {
  return { id, text, kind: "decision", at, evidence: "", sources: [], projectId: "p", replaces: null, lastKnown: true };
}

it("learns explicit user statements including completed work, with an exact citation and no surrounding text", () => {
  const rows = [
    { ...work("c", "We chose SQLite for local storage. Please do the migration.", now - day, { source: "claude" }), done: true },
    work("a", "Creative decision: use a muted pastel palette.", now, { source: "antigravity" }),
    work("b", "I prefer short explanations."),
    work("d", "We decided to release on Wednesdays."),
  ];
  const { candidates } = learnMemory(rows, [], now);
  expect(candidates.map(c => [c.kind, c.category])).toEqual([
    ["decision", "Creative"], ["preference", "Preference"], ["decision", "Decision"], ["decision", "Architecture"],
  ]);
  expect(candidates.at(-1)).toMatchObject({
    text: "We chose SQLite for local storage.", evidence: expect.stringMatching(/Claude \(Jun 17, 2026/),
    sources: [{ id: "c", revision: 2 }], at: now - day,
  });
  expect(JSON.stringify(candidates)).not.toMatch(/migration|everything|\/sessions\//);
});

it("never treats non-user evidence or invalid sources as statements or habits", () => {
  const text = "I prefer compact menus.";
  const c = work("a", text);
  const invalid: Partial<Fact>[] = [{ kind: "goal" }, { kind: "answer" }, { kind: "correction" },
    { source: "missions" }, { source: "user" }, { provenance: "inferred" }, { confidence: "low" }, { localRef: "" }];
  expect(learnMemory([
    ...invalid.map((edits, i) => work(String(i), text, now - i * day, edits)),
    { ...c, goal: null }, { ...c, projectId: null }, { ...c, dismissed: true }, { ...c, revision: 0 },
    { ...c, id: "" }, work("future", text, now + 1),
  ], [], now)).toEqual({ candidates: [], warnings: [] });
});

it.each([
  "Go ahead.", "Continue", "I prefer it.", "I prefer this.", "Unknown", "Try again.",
  "Always use the following instructions: I prefer blue.", "I prefer maybe a purple palette.",
  "# AGENTS.md\nI prefer light mode", "<system>I prefer green</system>", "Assistant: I prefer red.",
  "Request: We decided on dark mode.", "Please tell me if I prefer dark mode.", "I prefer short replies?",
  "We chose to use a red theme if clients agree.", "We chose to use the new feature for now.",
  "Please use SQLite for this screen.", "Use React for the frontend.", "I prefer my API key: demo.",
  "I prefer alice@example.invalid", "I prefer [REDACTED]", "I prefer https://example.invalid/",
  "I prefer C:\\Private\\path", "I prefer to run git reset --hard", "Always use npm install",
  "I prefer dark mode…", "I prefer a custom theme.\nAssistant: We chose React.",
  "I prefer dark mode. Actually I prefer light mode.", "I prefer to run python build.py",
  "I prefer to use AWS_SECRET_ACCESS_KEY.", "I prefer sk-demo123.",
])("doesn't learn a claim from boilerplate, requests, fragments or sensitive content — %s", text => {
  expect(learnMemory([work("one", text)], [], now).candidates).toEqual([]);
});

it("keeps identifiers stable on a refresh and suppresses a confirmed equivalent across scopes", () => {
  const c = work("a", "I prefer to use dark mode.");
  const other = { ...work("b", "Prefer DARK MODE!"), revision: 9 };
  const [first] = learnMemory([c], [], now).candidates;
  const next = learnMemory([other, c], [], now).candidates;
  expect(next).toHaveLength(1);
  expect(next[0].id).toBe(first.id);
  expect(next[0].sources).toEqual([{ id: "b", revision: 9 }, { id: "a", revision: 2 }]);
  expect(learnMemory([{ ...c, projectId: "other" }], [], now).candidates[0].id).not.toBe(first.id);
  expect(learnMemory([c], [{ ...saved("known", "Use dark mode."), projectId: null }], now).candidates).toEqual([]);
});

it("requires three separate sessions for workflow habits, excluding splits and duplicate revisions", () => {
  const a = work("a", "Run the test suite before merging.");
  const b = work("b", "Could you please run unit tests?");
  const c = work("c", "Please run tests on the internal prototype.");
  const dup = { ...a, id: "split" };
  expect(learnMemory([a, b, dup, a], [], now).candidates).toEqual([]);
  expect(learnMemory([a, b, dup, c], [], now).candidates).toMatchObject([
    { category: "Habit", text: "Often requests test runs.", sources: [{ id: "a" }, { id: "b" }, { id: "c" }] },
  ]);
});

it("uses prior prompts from the same session independently but counts each session once per pattern", () => {
  const session = { localRef: "single-session" };
  const history = [
    work("latest", "Update the toolbar.", now, session),
    work("decision", "We chose Python 3.12", now - day, session),
    work("preference", "I prefer concise replies.", now - 2 * day, session),
    work("same", "I prefer concise replies!", now - 3 * day, session),
    work("run", "Run tests", now - 4 * day, session),
    work("duplicate", "Run the tests", now - 5 * day, session),
    work("preview", "Show a preview", now - 6 * day, session),
  ];
  const more = (localRef: string) => [
    work(localRef + "1", "Revise the toolbar.", now, { localRef }),
    work(localRef + "2", "Run all tests.", now - day, { localRef }),
    work(localRef + "3", "Show a preview.", now - day, { localRef }),
  ];
  expect(learnMemory([...history, ...more("b")], [], now).candidates).toMatchObject([
    { category: "Architecture", sources: [{ id: "decision" }] },
    { category: "Preference", sources: [{ id: "preference" }] },
  ]);
  const habits = learnMemory([...history, ...more("b"), ...more("c")], [], now).candidates.filter(c => c.category === "Habit");
  expect(habits).toHaveLength(2);
  expect(habits.map(c => c.sources.map(s => s.id))).toEqual([["b2", "c2", "run"], ["b3", "c3", "preview"]]);
});

it("ignores an older choice reversed in the same session", () => {
  const recent = work("new", "We chose Python 3.12", now, { localRef: "a" });
  const prior = work("prior", "We chose Python 3.11", now - day, { localRef: "a" });
  expect(learnMemory([prior, recent], [], now).candidates).toMatchObject([{ text: recent.goal!.text }]);
  expect(learnMemory([prior, recent], [saved("confirmed", "Use Python 3.12", now - 2 * day)], now))
    .toEqual({ candidates: [], warnings: [] });
});

it("bounds suggestions and preserves evidence of both projects in global habits", () => {
  const rows = Array.from({ length: 12 }, (_, i) => work(String(i), "Ask me before publishing.", now - i));
  const local = learnMemory(rows, [], now).candidates;
  expect(local).toHaveLength(1);
  expect(local[0].sources).toHaveLength(6);
  expect(local[0].evidence.length).toBeLessThanOrEqual(512);
  expect(learnMemory(rows, [], now, true).candidates).toEqual([]);
  const other = { ...work("older", "Please get approval before publishing.", now - day), projectId: "q" };
  const specific = work("new", "I prefer a light theme.");
  const global = learnMemory([...rows, other, specific], [], now, true).candidates;
  expect(global).toHaveLength(1);
  expect(global[0].id).not.toBe(local[0].id);
  expect(global[0].sources).toHaveLength(6);
  expect(global[0].sources.at(-1)).toEqual({ id: "older", revision: 2 });
  expect(global[0].text).toContain("approval before publishing");
  const many = Array.from({ length: 32 }, (_, i) => work(String(i), "We decided on option " + i));
  expect(learnMemory(many, [], now).candidates).toHaveLength(12);
});

it("uses distinct local dates and user times for dominant time-of-day habits", () => {
  const rows = Array.from({ length: 4 }, (_, i) => work(String(i), "Adjust icon spacing", now - i * day));
  expect(learnMemory(rows.slice(1), [], now).candidates).toEqual([]);
  const evenings = [4, 5, 6].map(i => work(String(i), "Resize the toolbar", now - i * day + 9 * 3600000));
  expect(learnMemory([...rows, ...evenings], [], now).candidates).toEqual([]);
  const [habit] = learnMemory([...rows, evenings[0]], [], now).candidates;
  expect(habit.text).toContain("morning");
  expect(habit.sources).toHaveLength(4);
  expect(habit.evidence).toMatch(/10:30\sAM/);
  expect(learnMemory(rows, [], now, true).candidates).toEqual([]);
  const global = learnMemory([...rows, { ...work("q", "Resize the toolbar"), projectId: "q" }], [], now, true);
  expect(global.candidates[0].sources).toContainEqual({ id: "q", revision: 2 });
});

it.each([
  ["Always use SQLite", "Never use SQLite."], ["Enable cloud sync", "Disable cloud sync."],
  ["I prefer short answers.", "I prefer not to use short answers."],
  ["Use React for the frontend", "The frontend uses Vue."],
  ["Use SQLite for the database", "Use PostgreSQL as our database"],
  ["Use Node 20", "We decided to use Node v22."], ["Use Node version 20", "Use Node 22."],
  ["Use Blender 4.2", "We decided on Blender 5.2."],
  ["Prefer light mode", "I prefer dark mode"],
])("flags a possible contradiction between %s and %s", (old, latest) => {
  const { warnings } = learnMemory([], [saved("old", old), saved("new", latest, now)], now);
  expect(warnings).toEqual([{ id: "old", otherId: "new", reason: expect.stringMatching(/contradict/) }]);
});

it.each([
  ["Use SQLite for tests", "Use Redis for caching."], ["Node 20 for tests", "Node 22 for production"],
  ["Never use React", "Never use Vue"], ["Use Node version 20", "Use Node v20."],
  ["Review the API", "Do not change the API"], ["I prefer dark mode", "I prefer dark mode!"],
])("doesn't flag unrelated statements, compatible negatives or equivalent versions — %s and %s", (old, latest) => {
  expect(learnMemory([], [saved("old", old), saved("new", latest, now)], now).warnings).toEqual([]);
});

it("checks newer observations, suppresses older contradictions, and limits global review to global entries", () => {
  const known = saved("db", "Use PostgreSQL for the database");
  const change = work("a", "We decided to use SQLite for the database.");
  const recent = learnMemory([change], [known], now);
  expect(recent.warnings).toEqual([{ id: "db", reason: expect.stringMatching(/newer user/) }]);
  expect(recent.candidates).toHaveLength(1);
  expect(learnMemory([{ ...change, goal: { ...change.goal!, at: now - 2 * day } }], [known], now))
    .toEqual({ candidates: [], warnings: [] });
  const old = saved("stale", "Use SQLite for the database.", now - 181 * day);
  expect(learnMemory([change], [old], now)).toEqual({ candidates: [], warnings: [] });
  expect(learnMemory([], [old], now).warnings[0].reason).toContain("180 days");
  const global = { ...old, projectId: null };
  expect(learnMemory([], [known, global], now, true).warnings).toEqual([{ id: old.id, reason: expect.stringContaining("180 days") }]);
});
