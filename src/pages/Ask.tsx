import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { isSnapshot } from "../api";
import { Page } from "../components/Layout";
import { Markdown } from "../components/Markdown";
import { MicButton } from "../components/MicButton";
import { SearchHealth } from "../components/SourceHealth";
import { SpeakButton } from "../components/SpeakButton";
import { Announce, Button, EmptyState, ErrorState, Loading, Notice, Press, Section } from "../components/ui";
import { answerWithContext, isProviderReady } from "../lib/ai";
import { historyMatches, historySources } from "../lib/historySearch";
import { useSettings } from "../lib/settings";
import { messageOf } from "../lib/toast";
import { useSourceSearch } from "../lib/useSourceSearch";
import { NoteResult, SessionResult } from "./HistoryResult";

const EXAMPLES = ["How did I set up the deploy?", "What fixed the audio sync?", "Which port does the local server use?"];

const STOP = new Set(
  "the a an and or of to in on for with how did do i my me is was are what when where why that this it we you can get set up over about into from your".split(
    " "
  )
);

function keywords(q: string): string[] {
  return [...new Set(q.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w)))].slice(
    0,
    6
  );
}

const TITLE = "Recall history";

export default function AskPage() {
  const settings = useSettings();
  const navigate = useNavigate();
  const [question, setQuestion] = useState("");
  const [submitted, setSubmitted] = useState<{ query: string; sources: ReturnType<typeof historySources> } | null>(null);
  const [answer, setAnswer] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const generation = useRef(0);
  const wantsAnswer = useRef(false);
  const results = useRef<HTMLDivElement>(null);
  const inputs = useMemo(() => submitted?.sources ?? [], [submitted]);
  const { hits, issues, pending, retry, retryAll } = useSourceSearch(inputs);
  // Notes come first in what the model is given, so its [1] is the first note.
  const { sources: passages, vaultHits: notes } = useMemo(() => historyMatches(hits), [hits]);
  const canAI = isProviderReady(settings);
  const running = pending || generating;
  const incomplete = issues.some((s) => s.state === "failed" || s.state === "timeout");
  const found = notes.length + passages.length;
  const partly = incomplete && found > 0;
  const nothing = !incomplete ? { title: "No matching transcripts or vault notes.", hint: "Try different keywords." }
    : issues.length === inputs.length ? { title: "None of the sources could be searched." }
    : { title: "No matches from available sources.", hint: "Try the unavailable sources again to finish the search." };

  function resetAnswer() {
    generation.current++;
    setAnswer(null);
    setFailed(null);
    setGenerating(false);
    wantsAnswer.current = false;
  }

  function ask(text = question) {
    const q = text.trim();
    if (q.length < 3 || (running && q === submitted?.query)) return;
    resetAnswer();
    wantsAnswer.current = canAI;
    setSubmitted({ query: q, sources: historySources(q, keywords(q)) });
  }

  function generate() {
    if (!submitted || !canAI || !found || pending) return;
    const token = ++generation.current;
    setGenerating(true);
    setFailed(null);
    void answerWithContext(submitted.query, [
      // Everything that is listed, or the numbers in the answer would point at other rows.
      ...notes.map((v) => ({ projectName: "vault", sessionTitle: v.name, snippet: v.snippet })),
      ...passages.map((r) => ({ projectName: r.projectName, sessionTitle: r.sessionTitle, snippet: r.snippet })),
    ])
      .then((value) => {
        if (token === generation.current) setAnswer(value);
      })
      .catch((e) => {
        if (token === generation.current) setFailed(messageOf(e));
      })
      .finally(() => {
        if (token === generation.current) setGenerating(false);
      });
  }

  // A submitted question may generate one answer. Retrying a source only
  // repeats that read. Let the user decide whether to synthesize again.
  useEffect(() => {
    if (pending || !submitted || !wantsAnswer.current) return;
    wantsAnswer.current = false;
    generate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, submitted, hits]);

  // An example goes away once it is asked.
  useEffect(() => { if (document.activeElement === document.body) results.current?.focus(); }, [submitted]);

  /** What was pressed goes away with its line, so the focus moves to the results. */
  function again(work: () => void) {
    results.current?.focus();
    work();
  }

  if (isSnapshot()) return (
    <Page title={TITLE}>
      <Notice>History search needs live sources. Open Cipher or the local server to search.</Notice>
    </Page>
  );

  const words = keywords(submitted?.query ?? "");
  const terms = words.length ? words : [submitted?.query ?? ""];

  return (
    <Page
      title={TITLE}
      subtitle="Answers from your own transcripts and notes"
    >
      <form
        className="field-box ask-field"
        onSubmit={(e) => {
          e.preventDefault();
          ask();
        }}
      >
        <input
          autoFocus
          aria-label="Your question"
          placeholder="What are you looking for?"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <MicButton onText={(t) => setQuestion((q) => (q.trim() ? `${q.trim()} ${t}` : t))} />
        <Press type="submit" disabled={(running && question.trim() === submitted?.query) || question.trim().length < 3}>Ask</Press>
      </form>
      <Announce>{submitted && !running && (answer ? "Answer ready" : found ? `${found} matching passage${found === 1 ? "" : "s"}` : nothing.title)}</Announce>
      {!canAI && (
        <Notice>
          No AI provider is set up, so you'll see the matching passages without a written answer. <Link to="/settings?tab=ai" className="link">Choose a provider</Link>
        </Notice>
      )}

      {!submitted ? (
        <section className="ask-examples">
          <h2>Ask about something you worked on, for example:</h2>
          <ul>
            {EXAMPLES.map((q) => (
              <li key={q}><button type="button" onClick={() => { setQuestion(q); ask(q); }}>{q}</button></li>
            ))}
          </ul>
        </section>
      ) : (
        <div ref={results} tabIndex={-1} role="region" aria-label="Results" className="outline-0">
          <SearchHealth
            className={partly ? "mb-1.5" : found || running ? "mb-7" : undefined}
            sources={issues.filter((s) => s.state !== "loading")}
            onRetry={(id) => again(() => { resetAnswer(); retry(id); })}
            onRetryAll={() => again(() => { resetAnswer(); retryAll(); })}
          />
          {partly && <p className="mb-7 text-muted">Only available sources are included.</p>}
          {!running && !found && <EmptyState {...nothing} />}
          {pending && !canAI && <Loading label="Searching your history…" />}

          <div className="recalled">
            {canAI && (pending || found > 0) && (
              <Section className="answer" title="Answer" right={answer && <SpeakButton id="ask-answer" text={answer} label="Read aloud" outlined />}>
                {pending ? (
                  <Loading label="Searching your history…" />
                ) : generating ? (
                  <Loading label="Preparing an answer…" />
                ) : failed ? (
                  <ErrorState message={`Couldn't write an answer, so here are the matching passages. (${failed})`} onRetry={() => again(generate)} />
                ) : answer ? (
                  <Markdown text={answer} />
                ) : (
                  <Button className="mt-2" onClick={() => again(generate)}>Generate answer from these results</Button>
                )}
              </Section>
            )}
            {found > 0 && (
              <div className="sources">
                {notes.length > 0 && (
                  <Section title="From your vault" right={`${notes.length} ${notes.length === 1 ? "note" : "notes"}`}>
                    <ul className="hits">
                      {notes.map((v, i) => (
                        <li key={v.link}>
                          <NoteResult number={i + 1} title={v.name} about={v.rel} passage={v.snippet} terms={terms} onOpen={() => navigate(v.link)} />
                        </li>
                      ))}
                    </ul>
                  </Section>
                )}
                {passages.length > 0 && (
                  <Section title="From your transcripts" right={`${passages.length} ${passages.length === 1 ? "source" : "sources"}`}>
                    <ul className="hits">
                      {passages.map((r, i) => <li key={i}><SessionResult number={notes.length + i + 1} hit={r} terms={terms} /></li>)}
                    </ul>
                  </Section>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </Page>
  );
}
