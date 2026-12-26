import { expect, it } from "vitest";
import type { Checkpoint, Fact, KnowledgeHit } from "./client";
import { problemMatches } from "./patterns";

function report(id: string, text: string, at = 20, kind = "user"): Checkpoint {
  const latest: Fact = { kind, text, at, source: "codex", localRef: id, provenance: "observed", confidence: "high" };
  return {
    id, projectId: id, projectLabel: null, revision: 1, relinked: false, lastUserAt: at,
    goal: kind === "user" ? latest : null, blocker: kind === "failed" ? latest : null,
    outcome: kind === "user" ? null : latest, latest, action: latest, unfinished: null,
    pinned: false, dismissed: false, done: false, waiting: false, laterUntil: null, conflict: false,
  };
}

function solution(evidence: string, at = 10): KnowledgeHit {
  return { id: "sol-" + at, text: "Change the connection settings", kind: "solution", projectId: "a",
    evidence, sources: [{ id: "history", revision: 1, projectId: "a", source: "codex", at: 1 }],
    at, replaces: null, lastKnown: false };
}

it("prefers the actual error code to broad overlap, even in completed evidence", () => {
  const issue = report("a", "Failed to start PostgreSQL tunnel: EADDRINUSE", 30, "failed");
  const partial = { ...report("b", "PostgreSQL tunnel crashes"), done: true };
  const related = { ...report("c", "Socket failed: eaddrinuse"), done: true };
  const fix = solution("EADDRINUSE");
  expect(problemMatches([issue, partial, related], [solution("PostgreSQL tunnel", 15), fix]))
    .toEqual([{ issue, related, solution: fix, terms: ["eaddrinuse"] }]);
});

it("links two active user reports once and preserves the original checkpoints", () => {
  const a = report("a", "OAuth callback doesn't work");
  const b = report("b", "I can't open the OAuth callback", 12);
  const hits = problemMatches([a, b], []);
  expect(hits).toHaveLength(1);
  expect(hits[0].terms).toEqual(["oauth", "callback"]);
  expect(hits[0].issue).toBe(a);
  expect(hits[0].related).toBe(b);
  expect(hits[0].solution).toBeUndefined();
});

it("can match a manual blocker against the body of a previously confirmed same-project fix", () => {
  const c = report("a", "Go ahead");
  const issue = { ...c, waiting: true, blocker: { ...c.latest, kind: "correction", source: "user",
    provenance: "userConfirmed" as const, text: "Registry signing certificate" } };
  const fix = { ...solution("Rotation verified"), text: "Renew the signing certificate" };
  expect(problemMatches([issue], [fix])).toEqual([{ issue, solution: fix, terms: ["signing", "certificate"] }]);
});

it("requires an independent, earlier solution and separate project evidence", () => {
  const a = report("a", "Redis replication failed");
  const b = { ...report("b", a.latest.text), projectId: "a" };
  const fix = solution(a.latest.text);
  expect(problemMatches([a], [
    { ...fix, kind: "decision" }, { ...fix, kind: "preference" },
    { ...fix, sources: [{ ...fix.sources[0], id: "a" }] }, { ...fix, at: 21 }, { ...fix, at: 20 },
  ])).toEqual([]);
  expect(problemMatches([a, b, { ...a, projectId: "duplicate" }, { ...b, projectId: null }], [])).toEqual([]);
  expect(problemMatches([{ ...a, done: true }], [fix])).toEqual([]);
});

it("ignores inferences and assistant answers as reports or fixes", () => {
  const a = report("a", "Redis replication failed");
  const answer = report("b", a.latest.text, 12, "answer");
  const inferred: Fact = { ...a.latest, provenance: "inferred" };
  const c = { ...report("c", "Go ahead"), action: inferred, unfinished: inferred, blocker: inferred };
  expect(problemMatches([a, answer, c], [])).toEqual([]);
  const success = report("d", "Fixed Redis replication", 22, "answer").latest;
  const pending = { ...a, latest: success, outcome: success };
  const related = { ...report("b", a.latest.text, 10), done: true };
  expect(problemMatches([pending, related], [])).toEqual([{ issue: pending, related, terms: ["redis", "replication"] }]);
});

it.each([
  "Tests failed, please run the build again", "Go ahead", "Mission run failed", "Build and unit tests failed",
  "Same problem as before", "Please fix this error", "Tests failed with exit code 1", "Next step unknown",
  "The build step failed with a non-zero exit status", "Please check why the tests are failing again",
])("never joins on boilerplate: %s", text => {
  expect(problemMatches([report("a", text, 20, "failed"), report("b", text, 18, "failed")], [solution(text)]))
    .toEqual([]);
});

it.each([
  "No more OAuth callback errors", "OAuth callback is not failing", "Fixed OAuth callback errors",
  "OAuth callback tests passed without errors", "OAuth callback failed before, now works",
  "OAuth callback is no longer broken", "Add error handling for the OAuth callback",
  "What happens if OAuth callback fails?", "No EADDRINUSE error", "EADDRINUSE resolved",
  "OAuth callback isn't failing", "OAuth callback never failed", "OAuth callback error is gone",
])("does not treat a success, hypothetical or negation as an issue: %s", text => {
  expect(problemMatches([report("a", text)], [solution("OAuth callback EADDRINUSE")])).toEqual([]);
});

it("does not match only one topic word or conflicting codes", () => {
  const issue = report("a", "Redis tunnel failed E0425");
  expect(problemMatches([issue], [solution("Redis schema"), solution("Redis tunnel E0502")])).toEqual([]);
  expect(problemMatches([report("a", "Cannot find module react"), report("b", "Cannot find module vite")], []))
    .toEqual([]);
});

it("preserves an exact diagnostic even when the description contains 'no such file'", () => {
  const issue = report("a", "ENOENT: no such file or directory");
  const fix = solution("ENOENT");
  expect(problemMatches([issue], [fix])).toEqual([{ issue, solution: fix, terms: ["enoent"] }]);
});
