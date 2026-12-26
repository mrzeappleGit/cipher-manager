import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useId, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { formatDate } from "../../lib/format";
import { useWindowSize } from "../../lib/frame";
import { MISSION_STATE, type Mission } from "../../lib/missions";
import { notify } from "../../lib/toast";
import { Button, cn, Field, IconButton, Modal, Notice, Press, Status } from "../ui";
import { GoalStreet, type FloorKind } from "./GoalStreet";

type Engine = "claude" | "codex" | "gemini";
export type GoalDraft = { title: string; due: string; cwd: string; stages: { title: string; objective: string; engine: Engine }[] };
export type GoalView = {
  id: string; title: string; due: string; progress: number; overdue: boolean; archived: boolean;
  stages: { id: string; title: string; objective: string; engine: Engine; status: string; ready: boolean; reason: string; complete: boolean; running: boolean; run?: string }[];
};
type Props = {
  goals: GoalView[]; defaultCwd: string; busy: boolean; creating: boolean;
  /** The button that stands on the empty street. */
  newGoal?: ReactNode;
  /** The missions couldn't be read, so nobody knows if there are goals. */
  unread?: boolean;
  /** Why the last change couldn't be saved. */
  error?: string;
  onClose: () => void;
  onCreate: (draft: GoalDraft) => Promise<boolean>;
  onReview: (id: string) => void;
  onArchive: (id: string, archived: boolean) => void;
};
type Stage = GoalView["stages"][number];

const ENGINES: Record<Engine, string> = { claude: "Claude", codex: "Codex", gemini: "Gemini" };
const MAX_STAGES = 8;
const pct = (n: number) => Number.isFinite(n) ? Math.round(Math.min(100, Math.max(0, n))) : 0;
// Local calendar day: `new Date("2026-12-13")` would parse as UTC and can show the day before.
function localDay(due: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(due);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getFullYear() === +m[1] && d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d : null;
}
const state = (s: Stage) => s.complete ? "complete" : s.running ? "running" : s.ready ? "ready" : /block/i.test(s.status) ? "blocked" : "waiting";

/** The first stage that waits for you. What it needs is the one main button of the page. */
export const firstWaiting = (goals: GoalView[]) => goals.filter(g => !g.archived).flatMap(g => g.stages).find(s => state(s) === "ready")?.id;

/** What stands under the title of a floor. `needs`: it waits for you. `current` is the first stage that is not accepted. */
export function sayStage(s: Stage, current: boolean): { words: string; needs?: boolean; failed?: boolean } {
  const who = ENGINES[s.engine] ?? s.engine;
  if (s.complete) return { words: "Accepted" };
  if (s.running) return s.run === "uncertain" ? { words: `Check whether ${who}'s latest run started`, needs: true } : { words: `${who} is running` };
  const needs = current && ["review", "blocked"].includes(s.status);
  if (s.ready) {
    if (s.status === "review") return { words: `Ready to review, ${who} is done`, needs };
    if (s.status === "blocked") return s.run === "failed" ? { words: `${who}'s latest run failed`, needs, failed: true } : { words: s.run === "interrupted" ? `${who}'s latest run was interrupted` : "Blocked", needs };
    return { words: `Ready to launch ${s.run ? "again " : ""}with ${who}` };
  }
  const words = s.reason.replace("acceptance of ", "").replace(/\.$/, "") || (MISSION_STATE[s.status as Mission["status"]]?.text ?? s.status);
  return { words: words.charAt(0).toUpperCase() + words.slice(1), needs };
}

/** The first stage that is not accepted: -1 when all are. */
const nextOf = (g: GoalView) => g.stages.findIndex(s => !s.complete);
const working = (s: Stage) => s.running && s.run !== "uncertain";
const floorOf = (s: Stage, current: boolean): FloorKind => s.complete ? "accepted"
  : working(s) || (s.status === "review" && current) ? "open"
  : (s.status === "blocked" && current) || s.running ? "failed"
  : current || state(s) === "ready" ? "launch" : "waiting";

export function GoalBoard({ goals, defaultCwd, busy, creating, newGoal, unread, error, onClose, onCreate, onReview, onArchive }: Props) {
  const { height } = useWindowSize();
  const rise = height < 720 ? 84 : 132;
  const active = goals.filter(g => !g.archived);
  const archived = goals.filter(g => g.archived);
  const first = firstWaiting(goals);
  // A crane stands where an agent is working, and otherwise at the stage that is due next.
  const busySites = active.filter(g => g.stages.some(working));
  const cranes = busySites.length ? busySites : active.filter(g => g.stages.some(s => s.id === first));
  return (
    <div className="space-y-9">
      {creating && (
        <GoalForm
          defaultCwd={defaultCwd}
          busy={busy}
          error={error}
          onCreate={onCreate}
          onCancel={onClose}
          onSaved={title => { notify.success(`Saved “${title}” as a draft. Review each stage before it launches.`); onClose(); }}
        />
      )}

      <section aria-labelledby="active-goals">
        <h2 id="active-goals" tabIndex={-1} className="sr-only">Active goals ({active.length})</h2>
        <GoalStreet
          rise={rise}
          sites={active.map(g => ({ id: g.id, look: goals.indexOf(g), crane: cranes.includes(g), floors: g.stages.map((s, i) => floorOf(s, i === nextOf(g))) }))}
          legend={active.length > 0 && "One building is one goal, one floor is one stage, lit once it is accepted."}
        >
          {active.length ? (
            <ul className="sites">
              {active.map(g => <Goal key={g.id} goal={g} busy={busy} main={creating ? undefined : first} rise={cranes.includes(g) ? rise : undefined} onReview={onReview} onArchive={onArchive} />)}
            </ul>
          ) : (
            <div className="empty-lot">
              <h3>{unread ? "Your goals can't be shown right now." : "No active goals yet."}</h3>
              <p>A goal is work that is too big for one run, split into stages: for example a plan, the build and a review.</p>
              <p>Each goal becomes a building here, one floor for each stage. An agent starts a stage only after you approve it.</p>
              {newGoal}
            </div>
          )}
        </GoalStreet>
      </section>

      {!!archived.length && (
        <details>
          <summary className="w-fit py-1 text-muted">Archived ({archived.length})</summary>
          <ul aria-label="Archived goals" className="lines mt-1.5">
            {archived.map(g => (
              <li key={g.id} className="flex min-h-11 items-center gap-5 py-1">
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{g.title}</span>
                <span className="num text-sm text-muted">{pct(g.progress)}%, {accepted(g)}</span>
                <Button size="sm" disabled={busy || g.stages.some(s => s.running)} aria-label={`Restore goal: ${g.title}`} onClick={() => onArchive(g.id, false)}>Restore</Button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
const accepted = (g: GoalView) => `${g.stages.filter(s => s.complete).length} of ${g.stages.length} ${g.stages.length === 1 ? "stage" : "stages"} accepted`;

function Goal({ goal, busy, main, rise, onReview, onArchive }: { goal: GoalView; busy: boolean; main?: string; rise?: number } & Pick<Props, "onReview" | "onArchive">) {
  const heading = useId();
  const progress = pct(goal.progress);
  const running = goal.stages.some(s => s.running);
  const next = nextOf(goal);
  // Who works on a stage is said where it matters: when it is not the one the current floor names.
  const mixed = next < 0 || goal.stages.some(s => s.engine !== goal.stages[next].engine);
  const due = localDay(goal.due) ? <time dateTime={goal.due}>{formatDate(goal.due)}</time> : goal.due;
  return (
    <li data-site="" aria-labelledby={heading}>
      <h3 id={heading} className="sr-only">{goal.title}</h3>
      {/* As it stands: the last stage on top, and the keyboard goes down with the eye. */}
      <ol reversed className="floors" style={rise ? { marginTop: rise } : undefined} aria-label={`Stages for ${goal.title}`}>
        {goal.stages.map((s, i) => <Floor key={s.id} n={i + 1} stage={s} current={i === next} main={s.id === main} mixed={mixed} busy={busy} onReview={onReview} />).reverse()}
      </ol>
      <div className="goal">
        <p className="name" aria-hidden="true">{goal.title}</p>
        <p className="due">
          <span>
            {goal.due && (goal.overdue ? <span className="text-error">Overdue since {due}</span> : <>Due {due}</>)}{goal.due && ", "}
            <span title={`${progress}%`}>{accepted(goal)}</span>
          </span>
          <Press type="button" className="link" disabled={busy || running} aria-label={`Archive goal: ${goal.title}`} onClick={() => onArchive(goal.id, true)}>Archive</Press>
        </p>
        {running && <p className="text-xs text-faint">Archive is unavailable while a stage is running.</p>}
        <div role="progressbar" aria-label={`Progress: ${goal.title}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} className="sr-only" />
      </div>
    </li>
  );
}

function Floor({ n, stage: s, current, main, mixed, busy, onReview }: { n: number; stage: Stage; current: boolean; main: boolean; mixed: boolean; busy: boolean } & Pick<Props, "onReview">) {
  const st = state(s);
  const { words, needs, failed } = sayStage(s, current);
  const kind = floorOf(s, current);
  const turn = current || st === "ready";
  const advice = st === "ready" && s.reason !== "Ready for approval." ? s.reason : ""; // the state above says that one already
  // With a result to look at, that comes before another launch.
  const result = st === "ready" && s.status === "review";
  const details = (look: string, label: string) => <Link className={look} to={`/missions/${encodeURIComponent(s.id)}`} aria-label={`Details and results: ${s.title}`}>{label}</Link>;
  return (
    <li data-state={st} aria-current={current ? "step" : undefined} className={cn("floor", kind, turn && "turn")}>
      {/* The reasons speak of "stage 2". */}
      <h4 aria-label={`${n}. ${s.title}`}><span className="n">{n}</span>{s.title}</h4>
      <div className="says">
        <p title={advice ? undefined : s.reason || undefined}>
          {needs && <i />}
          <span className={cn(failed && "text-error")}>{words}{mixed && !turn && (s.complete ? `, work by ${ENGINES[s.engine] ?? s.engine}` : `, then ${ENGINES[s.engine] ?? s.engine}`)}</span>
        </p>
        {!turn && details("link", "Details")}
      </div>
      {advice && <p className="text-xs text-muted">{advice}</p>}
      {turn && (
        <div className="acts-row">
          {kind !== "launch" && details(cn("btn btn-sm", main && result && "btn-main"), "Details and results")}
          {st === "ready" && <Button size="sm" variant={main && !result ? "primary" : "subtle"} disabled={busy} aria-label={`Review launch: ${s.title}`} onClick={() => onReview(s.id)}>Review launch</Button>}
          {kind === "launch" && details("link", "Details")}
        </div>
      )}
    </li>
  );
}

type DraftStage = GoalDraft["stages"][number] & { key: number };

function GoalForm({ defaultCwd, busy, error, onCreate, onCancel, onSaved }:
  { defaultCwd: string; busy: boolean; error?: string; onCreate: Props["onCreate"]; onCancel: () => void; onSaved: (title: string) => void }) {
  const ids = useId();
  const next = useRef(1);
  const blank = (over: Partial<GoalDraft["stages"][number]> = {}): DraftStage =>
    ({ key: next.current++, title: "", objective: "", engine: "claude", ...over });
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [cwd, setCwd] = useState(defaultCwd);
  const [stages, setStages] = useState<DraftStage[]>(() => [blank()]);
  const [errors, setErrors] = useState<string[]>([]);
  const [failed, setFailed] = useState("");
  const [saving, setSaving] = useState(false);
  const errorBox = useRef<HTMLDivElement>(null);

  const patch = (key: number, over: Partial<DraftStage>) => setStages(list => list.map(s => s.key === key ? { ...s, ...over } : s));
  const move = (e: MouseEvent<HTMLButtonElement>, i: number, by: number) => {
    const button = e.currentTarget;
    setStages(list => {
      const copy = [...list];
      [copy[i], copy[i + by]] = [copy[i + by], copy[i]];
      return copy;
    });
    requestAnimationFrame(() => button.focus()); // a row that changes its place loses the focus
  };
  const remove = (key: number) => {
    setStages(list => list.filter(s => s.key !== key));
    document.getElementById(`${ids}-s`)?.focus({ preventScroll: true }); // its row is gone, the heading says how many are left
  };
  const template = () => {
    const goal = title.trim() || "this goal";
    setStages([
      blank({ title: "Plan", engine: "claude", objective: `Write a step-by-step plan for: ${goal}. List the files to change, the risks and how to verify it. Do not change any code.` }),
      blank({ title: "Implement", engine: "codex", objective: `Implement the accepted plan for: ${goal}. Keep the change small and run the project's checks.` }),
      blank({ title: "Review", engine: "claude", objective: `Review the implementation of: ${goal}. Check correctness, tests and risks, and list any required fixes.` }),
    ]);
  };

  const validate = () => {
    const out: string[] = [];
    const t = title.trim();
    if (!t) out.push("Goal title is required.");
    else if (t.length > 120) out.push("Goal title must be 120 characters or fewer.");
    if (due && !localDay(due)) out.push("Due date must be a real date (YYYY-MM-DD).");
    if (!cwd.trim()) out.push("Working folder is required.");
    else if (cwd.trim().length > 2048) out.push("Working folder must be 2048 characters or fewer.");
    if (stages.length < 1 || stages.length > MAX_STAGES) out.push(`Add between 1 and ${MAX_STAGES} stages.`);
    stages.forEach((s, i) => {
      if (!s.title.trim()) out.push(`Stage ${i + 1} needs a title.`);
      else if (s.title.trim().length > 120) out.push(`Stage ${i + 1} title must be 120 characters or fewer.`);
      if (!s.objective.trim()) out.push(`Stage ${i + 1} needs an objective.`);
      else if (s.objective.trim().length > 4000) out.push(`Stage ${i + 1} objective must be 4000 characters or fewer.`);
    });
    return out;
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || busy) return;
    const problems = validate();
    setErrors(problems);
    setFailed("");
    if (problems.length) { requestAnimationFrame(() => errorBox.current?.focus()); return; }
    const draft: GoalDraft = {
      title: title.trim(), due, cwd: cwd.trim(),
      stages: stages.map(s => ({ title: s.title.trim(), objective: s.objective.trim(), engine: s.engine })),
    };
    setSaving(true);
    let ok = false;
    try { ok = await onCreate(draft); } catch { ok = false; }
    setSaving(false);
    if (ok) { onSaved(draft.title); return; } // parent unmounts the form, which resets it
    setFailed("Couldn't save this goal. Your entries are kept, so you can try again.");
  };

  const field = (bad: boolean) => errors.length > 0 && bad ? { className: "field border-error", "aria-invalid": true } : { className: "field" };
  return (
    <Modal
      open
      size="lg"
      title="New goal"
      onClose={saving ? undefined : onCancel}
      unsaved={!!(title + due).trim() || cwd !== defaultCwd || stages.length > 1 || stages.some(s => (s.title + s.objective).trim() || s.engine !== "claude")}
      actions={
        <>
          <div role="status" className="mr-auto self-center">{failed && <Status tone="bad">{failed} {error}</Status>}</div>
          <Button type="button" onClick={onCancel}>Cancel</Button>
          <Button type="submit" form={`${ids}-f`} variant="primary" disabled={saving || busy}>{saving ? "Saving…" : "Save draft goal"}</Button>
        </>
      }
    >
      <form id={`${ids}-f`} aria-label="New goal" onSubmit={submit} noValidate>
        <p className="mb-4 max-w-[60ch] py-1 text-pretty text-muted">
          Saving only creates a draft goal, shared with your connected Cipher clients. Nothing runs on save: every stage launch needs your approval first.
        </p>
        {errors.length > 0 && (
          <div ref={errorBox} tabIndex={-1} className="mb-5">
            <Notice tone="bad" className="mb-0">
              <p>Fix these before saving:</p>
              <ul>{errors.map(e => <li key={e}>{e}</li>)}</ul>
            </Notice>
          </div>
        )}
        <div className="grid gap-x-5 gap-y-4 md:grid-cols-6">
          <Field label="Goal" className="md:col-span-6">
            <input {...field(!title.trim())} value={title} maxLength={120} required autoFocus onChange={e => setTitle(e.target.value)} placeholder="Ship the overlay editor" />
          </Field>
          <Field label="Due date (optional)" className="md:col-span-2">
            <input {...field(!!due && !localDay(due))} type="date" value={due} onChange={e => setDue(e.target.value)} />
          </Field>
          <Field label="Working folder" className="md:col-span-4">
            <input {...field(!cwd.trim())} value={cwd} maxLength={2048} required spellCheck={false} onChange={e => setCwd(e.target.value)} />
          </Field>
        </div>

        <div className="group-head mt-9">
          <h3 id={`${ids}-s`} tabIndex={-1}>Stages ({stages.length} of {MAX_STAGES})</h3>
          <div className="right"><Button type="button" size="sm" onClick={template} aria-describedby={`${ids}-t`}>Use plan, build and review</Button></div>
        </div>
        <p id={`${ids}-t`} className="mb-3 max-w-[60ch] py-1 text-pretty text-muted">
          They run from top to bottom. “Use plan, build and review” replaces them with a Claude plan, a Codex implementation and a Claude review.
        </p>
        <ol className="draft-stages" aria-labelledby={`${ids}-s`}>
          {stages.map((s, i) => (
            <li key={s.key}>
              <span className="n" aria-hidden="true">{i + 1}</span>
              <fieldset className="grid min-w-0 gap-x-5 gap-y-3 md:grid-cols-6">
                <legend className="sr-only">Stage {i + 1}</legend>
                <Field label={`Stage ${i + 1} title`} className="md:col-span-4">
                  <input {...field(!s.title.trim())} value={s.title} maxLength={120} onChange={e => patch(s.key, { title: e.target.value })} />
                </Field>
                <Field label={`Stage ${i + 1} engine`} className="md:col-span-2">
                  <select className="field" value={s.engine} onChange={e => patch(s.key, { engine: e.target.value as Engine })}>
                    {(Object.keys(ENGINES) as Engine[]).map(k => <option key={k} value={k}>{ENGINES[k]}</option>)}
                  </select>
                </Field>
                <Field label={`Stage ${i + 1} objective`} className="md:col-span-6">
                  <textarea {...field(!s.objective.trim())} rows={3} value={s.objective} maxLength={4000} onChange={e => patch(s.key, { objective: e.target.value })} />
                </Field>
                <div className="-ml-2 flex md:col-span-6">
                  <IconButton title={`Move stage ${i + 1} up`} disabled={i === 0} onClick={e => move(e, i, -1)}><ArrowUp /></IconButton>
                  <IconButton title={`Move stage ${i + 1} down`} disabled={i === stages.length - 1} onClick={e => move(e, i, 1)}><ArrowDown /></IconButton>
                  <IconButton title={`Remove stage ${i + 1}`} disabled={stages.length === 1} onClick={() => remove(s.key)}><X /></IconButton>
                </div>
              </fieldset>
            </li>
          ))}
        </ol>
        <Button type="button" className="mt-1 ml-14" disabled={stages.length >= MAX_STAGES} onClick={() => setStages(list => [...list, blank()])}>Add stage</Button>
      </form>
    </Modal>
  );
}
