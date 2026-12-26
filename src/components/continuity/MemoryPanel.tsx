import { useId, useState, type ReactNode } from "react";
import type { KnowledgeHit } from "../../lib/continuity/client";
import type { MemoryCandidate, MemoryWarning } from "../../lib/continuity/memoryLearning";
export type { MemoryCandidate, MemoryWarning } from "../../lib/continuity/memoryLearning";
import { Button, Field, Notice, Press, Status } from "../ui";
import { When } from "./parts";
import { Confirm, KIND, Part, preview, Statement } from "./PrivateGroup";

type Kind = KnowledgeHit["kind"];
type Props = {
  project: string;
  /** null: no single project is chosen. */
  facts: { label: string; text: string; at: number; source: string }[] | null;
  candidates: MemoryCandidate[];
  entries: KnowledgeHit[];
  warnings: MemoryWarning[];
  busy: boolean;
  /** Stands at the memory with this id, at "add", or with "" under the suggestions. */
  error?: { id: string; text: string } | null;
  /** Given when the recent work, which suggestions come from, could not be read. */
  onReread?: () => void;
  onSave: (candidate: MemoryCandidate, text: string) => void;
  onDismiss: (candidate: MemoryCandidate) => void;
  onRestore?: () => void;
  onReplace: (entry: KnowledgeHit, text: string, evidence: string) => void;
  onForget: (entry: KnowledgeHit) => void;
  onAdd: (kind: Kind, text: string, evidence: string) => void;
  /** A step was left without an answer: what went wrong in it is over. */
  onLeave: () => void;
  children?: ReactNode;
};

const TEXT_MAX = 2048, EVIDENCE_MAX = 512;
const fits = (value: string, max: number) => !!value.trim() && value.trim().length <= max;

export function MemoryPanel({ project, facts, candidates, entries, warnings, busy, error, children, ...on }: Props) {
  const byId = new Map(entries.map(e => [e.id, e]));
  const problem = (id: string) => error?.id === id && <Notice tone="bad" className="mt-2 mb-0">{error.text}</Notice>;
  return (
    <div aria-busy={busy} className="grid gap-x-7 gap-y-9 @4xl:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0 space-y-9">
        <Part title="Suggested memories" note={candidates.length > 0 && `${candidates.length} waiting`}
          empty={!on.onReread ? "Nothing waiting. Cipher suggests decisions and preferences it notices in recent work." :
            <Notice tone="bad" className="mb-0">Couldn't read recent activity, so nothing is suggested. <button type="button" className="link" onClick={on.onReread}>Try again</button></Notice>}
          foot={<>
            {on.onRestore && <Press type="button" className="link" disabled={busy} onClick={on.onRestore}>Restore dismissed suggestions in all projects</Press>}
            {problem("")}
          </>}>
          {candidates.map(c => <Candidate key={`${c.id}:${c.at}:${c.text}`} candidate={c} busy={busy} problem={problem(c.id)}
            onSave={on.onSave} onDismiss={on.onDismiss} onLeave={on.onLeave} />)}
        </Part>
        <Part title="Confirmed memories" note={entries.length > 0 && `${entries.length} kept`}
          empty={`Nothing kept for ${project} yet. Save a suggestion, or add a memory yourself.`}
          foot={<><AddMemory project={project} busy={busy} problem={problem("add")} onAdd={on.onAdd} onLeave={on.onLeave} />{children}</>}>
          {entries.map(e => <Entry key={`${e.id}:${e.at}`} entry={e} project={project} busy={busy} byId={byId} problem={problem(e.id)}
            warnings={warnings.filter(w => w.id === e.id || w.otherId === e.id)}
            onReplace={on.onReplace} onForget={on.onForget} onLeave={on.onLeave} />)}
        </Part>
      </div>
      <Part title="Project facts"
        empty={facts ? "No project facts yet. They appear when enabled sources have fresh activity." : "Select a project to see its recent work."}>
        {(facts ?? []).map((f, i) => <li key={i} className="py-1.5">
          <p className="text-muted">{f.label}, <span>{f.source}</span>, <When at={f.at} /></p>
          <p className="selectable max-w-[60ch] whitespace-pre-line">{f.text}</p>
        </li>)}
      </Part>
    </div>
  );
}

/** A field that says when its text gets too long to be kept. */
function Limited({ label, value, max, multiline, autoFocus, onChange }: {
  label: string; value: string; max: number; multiline?: boolean; autoFocus?: boolean; onChange: (v: string) => void;
}) {
  const id = useId();
  const length = value.trim().length, over = length > max;
  const props = { value, autoFocus, "aria-describedby": id, "aria-invalid": over || undefined, autoComplete: "off", spellCheck: false,
    onChange: (e: { target: { value: string } }) => onChange(e.target.value) };
  return <div className="max-w-[60ch]">
    <Field label={label}>
      {multiline ? <textarea rows={3} {...props} className="field resize-y" /> : <input {...props} className="field" />}
    </Field>
    <p id={id} className="mt-1 text-faint empty:hidden">
      {over ? <Status tone="bad">{length} of {max} characters, too long</Status> : length > max * 0.8 && `${length} of ${max} characters`}
    </p>
  </div>;
}

function Candidate({ candidate: c, busy, problem, onSave, onDismiss, onLeave }: {
  candidate: MemoryCandidate; busy: boolean; problem: ReactNode;
} & Pick<Props, "onSave" | "onDismiss" | "onLeave">) {
  const [text, setText] = useState(c.text);
  const [editing, setEditing] = useState(false);
  const [left, setLeft] = useState(false); // then "Edit" takes the focus back
  const n = c.sources.length;
  const name = preview(c.text);
  return <Statement kind={c.kind}
    text={editing ? <Limited label="Memory" value={text} max={TEXT_MAX} multiline autoFocus onChange={setText} /> : c.text}
    about={<span><span>{c.category}</span>{c.category !== KIND[c.kind] && `, saved as a ${c.kind}`}
      {n > 0 && `, from ${n} ${n === 1 ? "activity" : "activities"}`}, <When at={c.at} /></span>}
    evidence={[{ label: "What Cipher noticed", text: c.evidence }]}
    actions={!editing && <>
      <Button disabled={busy} aria-label={`Save ${name}`} onClick={() => onSave(c, c.text)}>Save</Button>
      <Button variant="ghost" autoFocus={left} disabled={busy} aria-label={`Edit ${name}`} onClick={() => setEditing(true)}>Edit</Button>
      <Button variant="ghost" disabled={busy} aria-label={`Not this: ${name}`} onClick={() => onDismiss(c)}>Not this</Button>
    </>}>
    {editing && <div className="mt-3 flex flex-wrap gap-2.5">
      <Button disabled={busy || !fits(text, TEXT_MAX)} onClick={() => onSave(c, text.trim())}>Save memory</Button>
      <Button variant="ghost" onClick={() => { setEditing(false); setText(c.text); setLeft(true); onLeave(); }}>Cancel</Button>
    </div>}
    {problem}
  </Statement>;
}

function Entry({ entry: e, project, busy, byId, warnings, problem, onReplace, onForget, onLeave }: {
  entry: KnowledgeHit; project: string; busy: boolean; byId: Map<string, KnowledgeHit>; warnings: MemoryWarning[]; problem: ReactNode;
} & Pick<Props, "onReplace" | "onForget" | "onLeave">) {
  const [mode, setMode] = useState<"view" | "edit" | "confirm" | "forget">("view");
  const [left, setLeft] = useState(""); // the step that was just closed: its button takes the focus back
  const [text, setText] = useState(e.text);
  const [evidence, setEvidence] = useState("");
  const reset = () => { setLeft(mode); setMode("view"); setText(e.text); setEvidence(""); onLeave(); };
  const type = (set: (v: string) => void) => (v: string) => { set(v); setLeft(""); setMode("edit"); };
  const ready = fits(text, TEXT_MAX) && fits(evidence, EVIDENCE_MAX) && text.trim() !== e.text.trim();
  const name = preview(e.text);
  return <Statement kind={e.kind} text={e.text}
    about={<>
      <span><span>{KIND[e.kind]}</span>, <span>{`for ${e.projectId ? project : "all projects"}`}</span>, {e.replaces && "updated "}<When at={e.at} /></span>
      {e.lastKnown && <Status tone="warn">Source may be out of date</Status>}
    </>}
    evidence={[{ label: "Confirmed by you", text: e.evidence }]}
    note={warnings.map((w, i) => {
      const other = byId.get(w.id === e.id ? w.otherId ?? "" : w.id);
      return <p key={i} role="note" className="mt-1 max-w-[60ch]"><Status tone="warn">
        {w.reason}{(w.otherId || w.id !== e.id) && ` Conflicts with ${other ? `“${preview(other.text)}”` : "another memory."}`}
      </Status></p>;
    })}
    actions={mode === "view" && <>
      <Button variant="ghost" autoFocus={left === "edit"} disabled={busy} aria-label={`Edit ${name}`} onClick={() => { setLeft(""); setMode("edit"); }}>Edit</Button>
      <Button variant="ghost" autoFocus={left === "forget"} disabled={busy} aria-label={`Forget ${name}`} onClick={() => setMode("forget")}>Forget</Button>
    </>}>
    {(mode === "edit" || mode === "confirm") && <div className="mt-3 space-y-3">
      <Limited label="Replacement" value={text} max={TEXT_MAX} multiline autoFocus onChange={type(setText)} />
      <Limited label="Why it changed (evidence)" value={evidence} max={EVIDENCE_MAX} onChange={type(setEvidence)} />
      {mode === "edit" && <div className="flex flex-wrap gap-2.5">
        <Button autoFocus={left === "confirm"} disabled={busy || !ready} onClick={() => setMode("confirm")}>Review replacement</Button>
        <Button variant="ghost" onClick={reset}>Cancel</Button>
      </div>}
    </div>}
    {mode === "confirm" && <Confirm label="Confirm replacement" question="Replace this memory? The old version is kept as history. Copies you shared before stay as they are.">
      <Button disabled={busy || !ready} onClick={() => onReplace(e, text.trim(), evidence.trim())}>Confirm replacement</Button>
      <Button variant="ghost" onClick={() => { setLeft("confirm"); setMode("edit"); }}>Back</Button>
    </Confirm>}
    {mode === "forget" && <Confirm label="Confirm forget" question="Permanently erase this memory and every replacement of it? This can't be undone.">
      <Button variant="danger" disabled={busy} onClick={() => onForget(e)}>Erase permanently</Button>
      <Button variant="ghost" onClick={reset}>Cancel</Button>
    </Confirm>}
    {problem}
  </Statement>;
}

function AddMemory({ project, busy, problem, onAdd, onLeave }: { project: string; busy: boolean; problem: ReactNode } & Pick<Props, "onAdd" | "onLeave">) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Kind>("decision");
  const [text, setText] = useState("");
  const [evidence, setEvidence] = useState("");
  const form = useId();
  const close = () => { setOpen(false); setKind("decision"); setText(""); setEvidence(""); onLeave(); };
  return <div className={open ? "w-full" : undefined}>
    <button type="button" className="link" aria-expanded={open} aria-controls={form}
      onClick={() => open ? close() : setOpen(true)}>{open ? "Cancel adding" : "Add a memory"}</button>
    {open && <div id={form} className="mt-3 mb-4 space-y-3">
      <Field label="Type" className="w-56 max-w-full">
        <select className="field" autoFocus value={kind} onChange={e => setKind(e.target.value as Kind)}>
          {Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </Field>
      <Limited label="Memory" value={text} max={TEXT_MAX} multiline onChange={setText} />
      <Limited label="Evidence" value={evidence} max={EVIDENCE_MAX} onChange={setEvidence} />
      <p className="max-w-[60ch] text-muted">Saved as confirmed to {project}.</p>
      <div>
        <Button disabled={busy || !fits(text, TEXT_MAX) || !fits(evidence, EVIDENCE_MAX)}
          onClick={() => onAdd(kind, text.trim(), evidence.trim())}>Save confirmed memory</Button>
        {problem}
      </div>
    </div>}
  </div>;
}
