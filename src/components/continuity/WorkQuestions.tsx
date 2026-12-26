import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from "react";
import { Link } from "react-router-dom";
import { Button, cn, Field, Notice, Press, Spinner, Status, TryAgain } from "../ui";
import { sourceName } from "./parts";
import { Statement } from "./PrivateGroup";

export type WorkAnswer = {
  heading: string;
  summary: string;
  sections: {
    title: string;
    items: {
      project: string;
      text: string;
      note?: string;
      evidence: { label: string; text: string; at: number; to?: string; linkLabel?: string }[];
    }[];
  }[];
  notice?: string;
};

type Props = {
  projects: { id: string; name: string }[];
  project: string;
  onProject: (id: string) => void;
  onAsk: (question: string) => void;
  onClear: () => void;
  question: string;
  answer: WorkAnswer | null;
  pending: boolean;
  error: string;
};

type Item = WorkAnswer["sections"][number]["items"][number];

export const QUICK = ["Give me a work brief", "What am I working on?", "Where did I leave off?", "What's blocking me?", "What should I do next?"];
export const MAX = 512;

// Only in-app routes: no scheme, protocol-relative, backslash, encoded slash or whitespace tricks.
const internal = (to: string) => to.startsWith("/") && !/\/\/|\\|%2f|%5c|[\s\x00-\x1f\x7f]|script:/i.test(to);

export function WorkQuestions({ projects, project, onProject, onAsk, onClear, question, answer, pending, error }: Props) {
  const [draft, setDraft] = useState(question);
  const [seen, setSeen] = useState(question);
  // Follow the parent's submitted (or preloaded) question without an effect round-trip.
  if (question !== seen) { setSeen(question); setDraft(question); }
  const input = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef({ question, answered: !!answer });
  const ids = { note: useId(), input: useId() };

  // Move keyboard/screen-reader focus to a newly arrived answer, never on first render.
  useEffect(() => {
    if (answer && (previous.current.question !== question || !previous.current.answered))
      heading.current?.focus();
    previous.current = { question, answered: !!answer };
  }, [question, answer]);

  function ask(text: string) {
    const q = text.trim().slice(0, MAX);
    // An answer already shown for this exact question is not asked again; "Try again" handles errors.
    if (pending || !q || (q === question && answer && !error)) return;
    onAsk(q);
  }
  const clear = () => { setDraft(""); onClear(); input.current?.focus(); };
  const canClear = !!(draft || question || answer || error);
  const repeat = draft.trim() === question && !!answer && !error;

  return <section aria-describedby={ids.note} className="converse work wrap-anywhere">
    <div className="@container overflow-y-auto">
      {/* Always there, so that its words are read out. */}
      <div role="status">{pending && <p className="flex items-center gap-2 py-5 text-muted"><Spinner />Answering privately on this PC…</p>}</div>

      {error && !pending && <Notice tone="bad">
        {error}{question && <> <TryAgain onRetry={() => onAsk(question)} /></>}
      </Notice>}

      {/* The field says the question until something else is typed there. */}
      {answer && <WorkAnswerView key={question} answer={answer} pending={pending} heading={heading}
        aside={question && draft.trim() !== question && <p className="truncate text-muted" title={question}>You asked: {question}</p>} />}
    </div>

    <div className="dock">
      {/* Large as long as there is nothing else to read. */}
      <div role="group" aria-label="Quick questions" className={cn("ready", !question && "large")}>
        {QUICK.map(q => <Press key={q} type="button" disabled={pending} aria-pressed={q === question} onClick={() => ask(q)}>{q}</Press>)}
      </div>
      <form onSubmit={e => { e.preventDefault(); ask(draft); }}>
        <Field label="Scope" className="w-56 max-w-full">
          {/* What was asked or typed for one project is not carried over to another. */}
          <select className="field" value={project} onChange={e => { setDraft(""); onProject(e.target.value); }}>
            <option value="">All projects</option>
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
        <div className="min-w-56 flex-1">
          <label htmlFor={ids.input} className="mb-1 block text-muted">Work question</label>
          <div className="field-box">
            <input ref={input} id={ids.input} autoComplete="off" spellCheck={false}
              maxLength={MAX} value={draft} onChange={e => setDraft(e.target.value)}
              onKeyDown={e => { if (e.key === "Escape" && draft) { e.preventDefault(); setDraft(""); } }} />
            {canClear && <button type="button" className="w-auto px-3 text-muted hover:text-text" onClick={clear} aria-label="Clear question and answer">Clear</button>}
          </div>
        </div>
        <Button type="submit" variant="primary" disabled={pending || !draft.trim() || repeat}>Ask</Button>
      </form>
      <p id={ids.note} className="note">
        Private to this PC. Cipher uses local work history. No chat provider sees your question, and past questions aren't stored.
      </p>
    </div>
  </section>;
}

/** The answer: what it says in one sentence, then its evidence. */
export function WorkAnswerView({ answer, pending, className, heading, aside }: { answer: WorkAnswer; pending?: boolean; className?: string; heading?: Ref<HTMLHeadingElement>; aside?: ReactNode }) {
  const id = useId();
  return <article className={className} aria-labelledby={id} aria-busy={pending}>
    <div className="group-head">
      <h2 id={id} ref={heading} tabIndex={-1} className="flex-none outline-0">{answer.heading}</h2>
      {aside}
    </div>
    {answer.summary && <p className="max-w-[60ch] py-1">{answer.summary}</p>}
    {answer.notice && <Notice tone="warn" className="mb-0">{answer.notice}</Notice>}
    <div className={cn("mt-4 grid gap-x-7 gap-y-7 empty:hidden", answer.sections.length > 1 && "@4xl:grid-cols-2")}>
      {answer.sections.map((s, i) => <section key={i} className="min-w-0" aria-label={s.title}>
        {/* "Saved evidence" under "Matching evidence" would say it twice. */}
        {s.title !== answer.heading && s.title !== "Saved evidence" &&
          <div className="group-head small"><h3 className="text-xs font-medium text-muted">{s.title}</h3></div>}
        {s.items.length ? <ul>{s.items.map((item, j) => <Entry key={j} item={item} said={answer.summary.split(": ")[0]} />)}</ul> :
          <p className="py-1 text-muted">Nothing found.</p>}
      </section>)}
    </div>
  </article>;
}

/** `said`: when the summary already names the project, the rows don't repeat it. */
function Entry({ item, said }: { item: Item; said: string }) {
  const seen = new Set<string>();
  const links = item.evidence.filter(e => e.to && internal(e.to) && !seen.has(e.to) && seen.add(e.to));
  // What the note says about the entry, then the warning that it may be out of date.
  const [, note, old] = /^(.*?)\s*(Last known\b.*)?$/s.exec(item.note ?? "")!;
  return <Statement text={item.text}
    about={<>
      {item.project !== said && <span>{item.project}</span>}
      {note && <span>{sourceName(note)}</span>}
      {old && <Status tone="warn">{old}</Status>}
    </>}
    links={links.map(e => <Link key={e.to} className="link" to={e.to!}>{e.linkLabel || "Open"}</Link>)}
    evidence={item.evidence.map(e => ({ ...e, label: sourceName(e.label) }))} />;
}
