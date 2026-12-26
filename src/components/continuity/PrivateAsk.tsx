import { useId, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { askLocal, isContinuityDesktop, type Answer, type Checkpoint, type Choice, type Snapshot } from "../../lib/continuity/client";
import { Button, Field, focusGroup, Press, Section, Spinner, Status } from "../ui";
import { Exact, Handoff } from "./Handoff";
import { Evidence, sourceName, When } from "./parts";

const shortcuts = ["What am I working on?", "Where did I leave off?", "What should I do next?"];
const normalize = (text: string) => text.trim().toLowerCase().replace(/[?.!]+$/, "").replace(/\s+/g, " ");

// Keep the source's original Next line under evidence. The dedicated next
// step may already have been replaced by a user correction.
export function stoppingPoint(c: Checkpoint) {
  const fact = c.outcome ?? c.latest;
  if (fact.kind !== "answer" && fact.kind !== "user") return fact.text;
  return fact.text.split("\n").filter(line => !/^\s*(next|next step|follow-up)\s*:\s*\S/i.test(line))
    .join("\n").trim() || "No outcome recorded.";
}

export function connected(s: Snapshot, c: Checkpoint) {
  const source = s.sources[c.latest.source];
  return !s.paused && source?.enabled && source.status === "fresh";
}

export function lastKnown(s: Snapshot, c: Checkpoint, choice?: Choice | null) {
  return !connected(s, c) || choice?.lastKnown ||
    Date.now() - Math.min(c.latest.at, c.action.at) >= 86_400_000;
}

// Keep unranked handoffs consistent with rank.rs::waiting. A later
// automatic observation cannot supersede a user's waiting correction.
export function waiting(c: Checkpoint) {
  return c.waiting && !(c.action.provenance === "userConfirmed" && c.blocker && c.action.at > c.blocker.at);
}

export function savedStep(c: Checkpoint) {
  return waiting(c) ? "Waiting on " + (c.blocker?.text ?? "a response") : c.action.text;
}

type Props = { snapshot: Snapshot; project?: Checkpoint | null; projectId?: string; small?: boolean };
function answer({ snapshot: s, project }: Props, question: string): Omit<Turn, "question"> | null {
  const { current, suggested, reason, warnings } = s.recommendation;
  const which = shortcuts.findIndex(q => normalize(q) === normalize(question));
  if (which === -1) return null;
  const choice = which === 2 ? suggested : current;
  const c = choice ? s.checkpoints.find(x => x.id === choice.id) : project;
  if (!c) {
    if (which === 2 && suggested) return { reply: [suggested.label, reason, ...warnings].join("\n") };
    return { reply: which === 2 ? reason : "No current work recorded here." };
  }
  const text = which === 2 ? [choice?.label ?? savedStep(c), reason, ...warnings] :
    [which === 0 ? (c.goal ?? c.latest).text : stoppingPoint(c)];
  const blocker = which === 1 || (which === 2 && !waiting(c)) ? c.blocker?.text : null;
  return { reply: [c.projectLabel, ...text, blocker && "Blocked by: " + blocker].filter(Boolean).join("\n"),
    tone: lastKnown(s, c, choice) ? "warn" : undefined, checkpoint: { id: c.id, revision: c.revision } };
}

export function PrivateAsk(props: Props) {
  // Forget and exclusion writes advance the policy revision. Drop the whole
  // conversation, including unsent input, even when another project changed.
  return props.snapshot.paused || !isContinuityDesktop() ? null :
    <Questions key={JSON.stringify([props.snapshot.policyRevision, props.projectId])} {...props} />;
}

function Questions(props: Props) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const [closed, setClosed] = useState(0); // every time it closes the questions start afresh
  const id = useId();
  const current = props.snapshot.recommendation.current;
  const projectId = props.projectId ?? props.snapshot.checkpoints.find(c => c.id === current?.id)?.projectId ?? null;
  const label = props.snapshot.checkpoints.find(c => c.projectId === projectId)?.projectLabel;
  const scope = (
    <div className="flex flex-wrap items-center gap-x-5">
      <label className="flex min-h-6 items-center gap-2.5 max-md:min-h-10"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Search all projects</label>
      {!all && <span className="text-muted">{projectId ? `Now ${label || projectId}, and entries kept for every project` : "Now only entries kept for every project"}</span>}
    </div>
  );
  // On the page of a project the field is always there. What belongs to it opens as soon as it is used.
  if (!props.small) return (
    <section aria-label="Private questions" className="ask-private grid gap-3" onFocus={(e) => { if (e.target instanceof HTMLInputElement) setOpen(true); }}>
      <Conversation key={JSON.stringify([all, projectId, closed])} {...props} scopeProject={projectId} all={all} open={open} />
      {open && <>
        {scope}
        <p className="max-w-[60ch] text-sm text-muted">
          Searches confirmed knowledge and linked notes by keyword. The three ready questions use your saved handoff.
          Closing or changing the scope clears your questions. Only reviewed evidence can be exported.{" "}
          <button type="button" className="link text-text" aria-label="Close private questions" onClick={(e) => { focusGroup(e.currentTarget); setOpen(false); setAll(false); setClosed(closed + 1); }}>Close</button>
        </p>
      </>}
    </section>
  );
  return (
    <Section
      small={props.small}
      title="Private questions"
      right={
        <button type="button" className="link" aria-label={open ? "Close private questions" : undefined} aria-controls={id} aria-expanded={open} onClick={() => { setOpen(!open); setAll(false); }}>
          {open ? "Close" : "Ask privately"}
        </button>
      }
    >
      <div id={id} className="py-1.5">
        {!open ? <p className="max-w-[60ch] text-muted">Ask about your handoffs, saved knowledge and linked notes. Your questions stay on this PC.</p> : (
          <div className="grid gap-3">
            <p className="max-w-[60ch] text-muted">
              Searches confirmed knowledge and linked notes by keyword. The three ready questions use your saved handoff.
              Closing or changing the scope clears your questions. Only reviewed evidence can be exported.
            </p>
            {scope}
            <Conversation key={JSON.stringify([all, projectId])} {...props} scopeProject={projectId} all={all} open />
          </div>
        )}
      </div>
    </Section>
  );
}

/** What was found and where each piece comes from. A source that goes away marks it for as long as it stands here. */
function Found({ result, s }: { result: Answer; s: Snapshot }) {
  const scope = (id: string | null) => id ? s.checkpoints.find(c => c.projectId === id)?.projectLabel || id : "all projects";
  const stale = (item: Answer["evidence"][number]) =>
    item.lastKnown || item.sources.some(c => s.sources[c.source]?.status !== "fresh");
  const mark = <div><Status tone="warn">Last known</Status></div>;
  const highlights = (result.summary?.highlights ?? []).flatMap(({ sourceId }) => {
    const item = result.allowed.find(e => e.sourceId === sourceId);
    const old = result.evidence.some(e => e.sourceId === sourceId && stale(e));
    return item ? [{ label: `Inferred highlight, ${sourceId}`, text: <>{old && mark}{item.text}</> }] : [];
  });
  const evidence = result.evidence.map(item => ({
    label: `${item.sourceId}, ${item.kind.toLowerCase()}, ${scope(item.projectId)}`, at: item.at,
    text: <>
      {stale(item) && mark}
      {item.text}
      {item.evidence && <p className="text-muted">{item.evidence}</p>}
      {item.sources.map(c => (
        <p key={c.id} className="text-muted">
          From {sourceName(c.source)}{c.projectId !== item.projectId && `, ${scope(c.projectId)}`}, <When at={c.at} />, handoff {c.id.slice(0, 8)}, version {c.revision}
        </p>
      ))}
    </>,
  }));
  return <Evidence items={[...highlights, ...evidence]} />;
}

/** `tone` is "warn" for a reply that is only last known and "bad" for a search that failed. */
type Turn = { question: string; reply: string | Answer; tone?: "warn" | "bad"; requestedHighlights?: boolean; checkpoint?: Pick<Checkpoint, "id" | "revision"> };
function Conversation({ all, scopeProject, open, ...props }: Props & { all: boolean; scopeProject: string | null; open: boolean }) {
  const [draft, setDraft] = useState("");
  const [history, setHistory] = useState<Turn[]>([]);
  const [pending, setPending] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const generation = useRef(props.snapshot.generation);
  generation.current = props.snapshot.generation;
  const latest = history.at(-1);
  const citation = latest?.checkpoint;
  const work = citation && props.snapshot.checkpoints.find(c => c.id === citation.id && c.revision === citation.revision);
  const review = latest && !latest.requestedHighlights && typeof latest.reply !== "string" ? latest.reply : null;
  async function ask(question: string, approval?: string) {
    if (pending || !question.trim()) return;
    if (!approval) setDraft((next) => (next.trim() === question ? "" : next)); // another one can be half typed by now
    // A failed search only stands there until the next one.
    const previous = approval || latest?.tone === "bad" ? history.slice(0, -1) : history;
    const saved = answer(props, question);
    if (saved !== null) {
      setHistory([...previous, { question, ...saved }]);
      return;
    }
    setPending(approval ? "Selecting local highlights…" : "Searching local evidence. Your question stays on this PC.");
    try {
      const result = await askLocal(question, { projectId: scopeProject, crossProject: all,
        policyRevision: props.snapshot.policyRevision, ...(approval ? { approval } : {}) });
      if (result.generation !== generation.current) throw new Error();
      setHistory([...previous, { question, reply: result, requestedHighlights: !!approval }]);
    } catch {
      setHistory([...previous, { question, tone: "bad", reply: "Couldn't search: the evidence changed or is unavailable. Your question stays on this PC." }]);
    } finally { setPending(""); }
  }
  // The button that was pressed goes away or is switched off, so the focus moves on to the field.
  function send(question: string, approval?: string) {
    field.current?.focus();
    void ask(question, approval);
  }
  // Citations stay in memory, so that what is shown here follows the live state of their sources.
  const turns = history.map(({ question, reply, tone, requestedHighlights }, i) => (
    <div key={i}>
      <p className="selectable max-w-[60ch] font-semibold">{question}</p>
      {typeof reply === "string" ? (
        <>
          {tone === "warn" && <Status tone="warn">Last known. Check the original before continuing.</Status>}
          {tone === "bad" ? <Status tone="bad">{reply} <button type="button" className="link" onClick={() => send(question)}>Try again</button></Status> : <p className="selectable max-w-[60ch] whitespace-pre-line">{reply}</p>}
        </>
      ) : !reply.evidence.length ? <p className="text-muted">No matching local evidence. Your question stays on this PC.</p> : (
        <>
          {requestedHighlights && !reply.summary && <p className="text-muted">Local highlights unavailable. Showing saved evidence.</p>}
          <Found result={reply} s={props.snapshot} />
        </>
      )}
    </div>
  ));
  const wait = pending && <p key="wait" className="flex items-center gap-2 text-muted"><Spinner />{pending}</p>;
  // Under the field the newest answer comes first, or it would end up below all the others.
  const log = <div role="log" className="space-y-4 empty:absolute">{props.small ? [...turns, wait] : [wait, ...turns.reverse()]}</div>;
  const excerpts = !pending && latest && review?.preview && props.snapshot.localSummaries && (
    <details>
      <summary className="py-1 text-muted max-md:py-2.5">Review excerpts for local highlights</summary>
      <div className="grid justify-items-start gap-2.5 py-1">
        <p className="max-w-[60ch] text-muted">
          Sends only these numbered excerpts to llama3.2:3b on this PC. Ollama picks up to two highlights and doesn't
          get your question. The logs of the local server may keep copies.
        </p>
        {review.allowed.map(e => <Exact key={e.sourceId}>{`${e.sourceId}: ${e.text}`}</Exact>)}
        <Button onClick={() => send(latest.question, review.preview!)}>Send excerpts to local Ollama</Button>
      </div>
    </details>
  );
  const handoffs = <>
    {!pending && !draft && work && <Handoff key={history.length} projectId={work.projectId} selection={{ kind: "checkpoint", id: work.id,
      revision: work.revision, policyRevision: props.snapshot.policyRevision }} />}
    {!pending && !draft && latest && typeof latest.reply !== "string" && latest.reply.exportKey &&
      <Handoff projectId={scopeProject} selection={{ kind: "answer", question: latest.question,
        scope: { projectId: scopeProject, crossProject: all, policyRevision: props.snapshot.policyRevision },
        key: latest.reply.exportKey }} />}
  </>;
  const ready = (
    <div className="flex flex-wrap gap-x-5 gap-y-1">
      {shortcuts.map(q => <Press key={q} type="button" className="link" disabled={!!pending} onClick={() => ask(q)}>{q}</Press>)}
    </div>
  );
  const input = { ref: field, autoComplete: "off", spellCheck: false, maxLength: 512, value: draft, onChange: (e: ChangeEvent<HTMLInputElement>) => setDraft(e.target.value) };
  const submit = (e: FormEvent) => { e.preventDefault(); send(draft.trim()); };
  if (!props.small) return <>
    <form className="field-box" onSubmit={submit}>
      <input {...input} aria-label="Private question" placeholder="Ask privately about handoffs, knowledge and notes" />
      <span>stays on this device</span>
      {open && draft && <button type="submit" disabled={!!pending || !draft.trim()}>Ask</button>}
    </form>
    {open && <>{ready}{log}{excerpts}{handoffs}</>}
  </>;
  return (
    <section aria-label="Private questions" className="grid gap-3">
      {log}
      {excerpts}
      {handoffs}
      <form className="flex max-w-[60ch] items-end gap-2" onSubmit={submit}>
        <Field label="Private question" className="min-w-0 flex-1">
          <input {...input} className="field" placeholder="Ask about this handoff" />
        </Field>
        <Button type="submit" className="md:min-h-8.5" disabled={!!pending || !draft.trim()}>Ask</Button>
      </form>
      {ready}
    </section>
  );
}
