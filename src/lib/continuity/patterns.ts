import type { Checkpoint, Fact, KnowledgeHit } from "./client";

type Match = { issue: Checkpoint; related?: Checkpoint; solution?: KnowledgeHit; terms: string[] };
type Keywords = { words: Set<string>; codes: string[] };

// Only diagnostic identifiers strong enough to stand on their own. In
// particular, an exit status, line number or version is not a signature.
const signature = /^(?:(?:e|ts|cs|lnk|msb|nu)\d{3,6}|0x[0-9a-f]{8}|(?:err|sqlite|error)_[a-z0-9_]+|e(?:addrinuse|acces|noent|connrefused|connreset|timedout|notfound|perm|pipe|nospc|busy|hostunreach|resolve))$/;
const noise = new Set((
  "about after again ahead also always and are before being but can cannot could does don end for from get getting has have " +
  "help here how into just keep keeps like more need next not now only our over please same see should still than that the " +
  "their then there these they this those through too try trying was what when where which while why will with won would you your " +
  "blocked blocker broken build builds check checks code command compile crash crashed crashes crashing did error errors exit " +
  "fail failed failing fails failure failures file files find fix found investigate issue issues job local logs make message mission " +
  "non status zero such directory module path line look missing unable open load doesn didn isn " +
  "problem problems project repo result review run running runs start step task test tests unit unknown update use using waiting " +
  "work working works wrong"
).split(" "));

function keywords(text: string): Keywords {
  const words = new Set((text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])
    .filter(w => w.length >= 3 && w.length <= 64 && /\p{L}/u.test(w) && !noise.has(w)));
  return { words, codes: [...words].filter(w => signature.test(w)) };
}

const success = /\b(?:fixed|resolved|solved|passed|succeeded|successful(?:ly)?|works now|now works|is gone|(?:zero|0) errors?)\b/i;
const negated = /\b(?:without|no(?! such\b)|never|(?:not|\w+n['’]t) (?:a |an )?(?:error|issue|problem|blocked|broken|fail\w*|crash\w*)|if|unless|error handling)\b/i;
const symptom = /\b(?:fail(?:ed|s|ing|ures?)?|blocked|blocker|broken|crash(?:ed|es|ing)?|errors?|stuck|hangs?|hanging|freezes?|frozen|timed? out|timeout|denied|missing|cannot|can['’]t|won['’]t|unable to|not (?:working|found)|does(?:n['’]t| not) work|(?:issue|problem) (?:with|in))\b/i;

function problem(c: Checkpoint) {
  const facts = [c.blocker, c.goal, c.outcome, c.latest, c.action]
    .filter((f): f is Fact => !!f && f.provenance !== "inferred" &&
      (f === c.blocker || ["failed", "user", "goal", "correction"].includes(f.kind)))
    .sort((a, b) => b.at - a.at);
  for (const f of facts) {
    if (success.test(f.text) || negated.test(f.text)) return;
    const keys = keywords(f.text);
    if (!keys.codes.length && (keys.words.size < 2 ||
        (f !== c.blocker && f.kind !== "failed" && !symptom.test(f.text)))) continue;
    return { value: c, at: f.at, keys, fact: f };
  }
}

export function problemFact(c: Checkpoint) { return problem(c)?.fact; }

// Prefer a shared code even over many shared words. With prose alone require
// multiple distinct terms and some coverage of the shorter description.
function strongest<T>(issue: Keywords, candidates: { value: T; keys: Keywords }[], eligible: (value: T) => boolean) {
  let best: { value: T; terms: string[]; score: number } | undefined;
  for (const { value, keys } of candidates) {
    if (!eligible(value)) continue;
    const codes = issue.codes.filter(code => keys.words.has(code));
    if (!codes.length && issue.codes.length && keys.codes.length) continue;
    const terms = [...issue.words].filter(w => keys.words.has(w));
    if (!codes.length && (terms.length < 2 || terms.length * 3 < Math.min(issue.words.size, keys.words.size))) continue;
    const score = codes.length + terms.length / (issue.words.size + keys.words.size);
    if (!best || score > best.score) best = { value, terms, score };
  }
  return best;
}

/** Newest-first, policy-scoped checkpoints and current user-confirmed knowledge only. */
export function problemMatches(work: Checkpoint[], solutions: KnowledgeHit[]): Match[] {
  const seen = new Set<string>();
  const problems = [];
  for (const c of work) {
    if (!c.projectId || c.dismissed || seen.has(c.id)) continue;
    seen.add(c.id);
    const p = problem(c);
    if (p) problems.push(p);
  }
  const fixes = solutions.filter(s => s.kind === "solution")
    .map(value => ({ value, keys: keywords(value.evidence + " " + value.text) }));
  const pairs = new Map<string, string>();
  const results: Match[] = [];
  for (const { value: issue, keys, at } of problems) {
    if (issue.done) continue;
    const other = strongest(keys, problems, c => c.projectId !== issue.projectId);
    const related = other && pairs.get(other.value.id) !== issue.id ? other : undefined;
    const fix = strongest(keys, fixes, s => s.at < at && !s.sources.some(src => src.id === issue.id));
    if (!related && !fix) continue;
    if (related) pairs.set(issue.id, related.value.id);
    const shared = new Set([...(related?.terms ?? []), ...(fix?.terms ?? [])]);
    const terms = [...shared].sort((a, b) => Number(signature.test(b)) - Number(signature.test(a)));
    results.push({ issue, related: related?.value, solution: fix?.value, terms });
  }
  return results;
}
