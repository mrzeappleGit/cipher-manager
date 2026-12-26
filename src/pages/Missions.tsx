import { Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { api, isSnapshot } from "../api";
import { MissionState } from "../components/MissionState";
import { Page } from "../components/Layout";
import { MissionContext } from "../components/MissionContext";
import { RunOutput, RunState } from "../components/RunOutput";
import { ShellInput, ShellThread } from "../components/ShellThread";
import { Button, Choice, cn, EmptyState, Field, focusGroup, IconButton, Menu, Notice, Press, Section, Spinner, TryAgain } from "../components/ui";
import { isContinuityDesktop } from "../lib/continuity/client";
import { formatDateTime, formatRelative } from "../lib/format";
import { newLocalId } from "../lib/id";
import { openJobs } from "../lib/jobs";
import { reconcileMissions, startMission, stopMission } from "../lib/missionExecution";
import { buildMissionPrompt, createMission, getMission, getProjectBrief, proposeMissionPlan, saveProjectBrief, updateMission, useMissionConnection, useMissions, type Mission, type MissionRun } from "../lib/missions";
import { useSettings } from "../lib/settings";
import { notify } from "../lib/toast";
import { useAsync } from "../lib/useAsync";

const ENGINE: Record<Mission["engine"], string> = { claude: "Claude", codex: "Codex", gemini: "Gemini" };
const FILTERS = [{ value: "open", label: "Open" }, { value: "complete", label: "Done" }, { value: "all", label: "All" }] as const;

type Filter = (typeof FILTERS)[number]["value"];

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const done = (m: Mission) => m.plan.filter((p) => p.done).length;
/** A step as a window: lit once it is done, framed while it is the next one. */
const windows = (m: Mission) => { const at = m.plan.findIndex((p) => !p.done); return m.plan.map((p, i) => p.done ? "lit" : i === at ? "now" : undefined); };
const isOpen = (m: Mission) => !m.goal?.archived && !["complete", "archived"].includes(m.status);
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export default function Missions() {
  const { missionId } = useParams();
  const mission = useMissions().find((m) => m.id === missionId);
  // Kept here, so the list is as you left it when you come back from a mission.
  const [objective, setObjective] = useState("");
  const [filter, setFilter] = useState<Filter>("open");
  if (!missionId) return <MissionList {...{ objective, setObjective, filter, setFilter }} />;
  if (mission) return <MissionDetail key={mission.id} mission={mission} />;
  return (
    <Page title="Mission unavailable">
      <EmptyState title="This mission isn't in the current saved workspace.">
        <Link className="btn" to="/missions">Back to missions</Link>
      </EmptyState>
    </Page>
  );
}

function MissionList({ objective, setObjective, filter, setFilter }: { objective: string; setObjective: (text: string) => void; filter: Filter; setFilter: (filter: Filter) => void }) {
  const missions = useMissions();
  const connectionError = useMissionConnection();
  const navigate = useNavigate();
  const settings = useSettings();
  const field = useRef<HTMLInputElement>(null);
  const { state } = useLocation();
  useEffect(() => { if (state?.create) field.current?.focus(); }, [state]);
  const locked = isSnapshot() || !!connectionError;
  const lists: Record<Filter, Mission[]> = { open: missions.filter(isOpen), complete: missions.filter((m) => m.status === "complete"), all: missions };
  const shown = lists[filter];

  return (
    <Page title="Missions">
      {isSnapshot() && <Notice>This is a saved snapshot. Open the app to change missions.</Notice>}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-8 gap-y-3 pt-1">
        <form
          className="field-box w-full max-w-160 md:order-2 md:w-auto md:flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            try {
              navigate(`/missions/${createMission(objective, { cwd: settings.workDir }).id}`);
              setObjective("");
            } catch (error) {
              notify.error(errorText(error));
            }
          }}
        >
          <input ref={field} aria-label="New mission objective" placeholder="What should get done?" maxLength={6000} value={objective} onChange={(e) => setObjective(e.target.value)} disabled={locked} />
          <button type="submit" className="w-auto border-l border-outline px-4 font-semibold" disabled={!objective.trim() || locked}><span>Create<span className="max-md:sr-only"> mission</span></span></button>
        </form>
        {missions.length > 0 && <Choice label="Filter missions" options={FILTERS.map((f) => ({ ...f, label: `${f.label} (${lists[f.value].length})` }))} value={filter} onChange={setFilter} />}
      </div>
      {shown.length === 0 && (
        <EmptyState title={!missions.length ? "A mission keeps an objective, its steps, its sources and its results together." : filter === "open" ? "No open missions." : "No finished missions yet."}>
          {!locked && filter !== "complete" && <Button onClick={() => field.current?.focus()}>Create a mission</Button>}
          {!missions.length && isContinuityDesktop() && <Link to="/goals" className="link self-center px-1">Goals &amp; approvals</Link>}
        </EmptyState>
      )}
      <ul className="lines">
        {shown.map((m) => (
          <li key={m.id}>
            {/* Three cells, each with a second line under the first. In a wide window the lines become columns. */}
            <Link to={`/missions/${m.id}`} className="row grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-5 gap-y-1 py-3 md:grid-cols-[minmax(0,1fr)_10.5rem_8.5rem] md:gap-x-8 xl:grid-cols-[minmax(0,1fr)_170px_9.5rem_9rem_6rem] 2xl:grid-cols-[minmax(0,4fr)_minmax(0,6fr)_170px_9.5rem_9rem_6rem]">
              <div className="min-w-0 [overflow-wrap:anywhere] 2xl:contents">
                <div className="line-clamp-2 font-semibold" title={m.title}>{m.title}</div>
                <div className="line-clamp-2 max-w-[80ch] text-muted empty:max-2xl:hidden max-md:hidden">{m.objective !== m.title && m.objective}</div>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 md:flex-col md:items-start xl:contents">
                <span className="flex min-h-[21px] items-center max-xl:empty:hidden">
                  {m.plan.length > 0 && <span className="steps" role="img" aria-label={`${done(m)} of ${count(m.plan.length, "step")} done`}>{windows(m).map((look, i) => <i key={i} className={look} />)}</span>}
                </span>
                <span className="text-muted">
                  {m.plan.length ? `${done(m)} of ${count(m.plan.length, "step")}` : "no steps yet"}
                  {m.runs.length > 0 && `, ${count(m.runs.length, "run")}`}
                </span>
              </div>
              <div className="flex flex-col max-md:col-start-2 max-md:row-span-2 max-md:row-start-1 max-md:items-end max-md:justify-between max-md:self-stretch xl:contents">
                <span className="flex"><MissionState status={m.status} /></span>
                <span className="text-muted xl:text-right">{formatRelative(m.updatedAt)}</span>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </Page>
  );
}

const configuration = (m: Mission) => ({ title: m.title, objective: m.objective, cwd: m.cwd, engine: m.engine, model: m.model ?? "", skill: m.skill ?? "", projectId: m.projectId ?? "" });

function MissionDetail({ mission: m }: { mission: Mission }) {
  const settings = useSettings();
  const navigate = useNavigate();
  const connectionError = useMissionConnection();
  const [draft, setDraft] = useState(configuration(m));
  const baseline = useRef(JSON.stringify(configuration(m)));
  const [conflict, setConflict] = useState(false);
  const persisted = JSON.stringify(configuration(m));
  useEffect(() => {
    if (persisted === baseline.current) return;
    if (JSON.stringify(draft) === baseline.current) { setDraft(JSON.parse(persisted)); baseline.current = persisted; setConflict(false); }
    else setConflict(true);
    // A saved revision refreshes untouched fields, while unsaved edits require review.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [persisted]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [step, setStep] = useState("");
  const [brief, setBrief] = useState(getProjectBrief(m.projectId ?? "")?.text ?? "");
  const [note, setNote] = useState(m.reviewNote);
  const [tab, setTab] = useState<"plan" | "conversation" | "results">(m.goal && m.runs.length ? "results" : "plan");
  const projects = useAsync(() => api.listProjects(), []);
  const skills = useAsync(() => api.getSkills(), []);
  const last = m.runs[m.runs.length - 1];
  const running = !!last && ["launching", "running"].includes(last.status);
  const locked = busy || running || isSnapshot() || !!connectionError;

  function save() {
    const current = getMission(m.id)!;
    const latest = JSON.stringify(configuration(current));
    if (latest !== baseline.current) {
      if (JSON.stringify(draft) !== baseline.current) throw new Error("This mission changed while you were editing. Reload saved fields and review your changes before starting.");
      setDraft(configuration(current)); baseline.current = latest; return current;
    }
    if (JSON.stringify(draft) === latest) return current;
    const saved = updateMission(m.id, { ...draft, model: draft.model.trim() || undefined, skill: draft.skill || undefined, projectId: draft.projectId || undefined });
    baseline.current = JSON.stringify(configuration(saved)); setDraft(configuration(saved)); setConflict(false); return saved;
  }

  async function action(fn: () => Promise<unknown> | unknown) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  function reload() {
    const current = getMission(m.id)!;
    setDraft(configuration(current));
    baseline.current = JSON.stringify(configuration(current));
    setConflict(false);
    setError("");
  }

  function editStep(id: string, before: string, field: HTMLTextAreaElement) {
    const text = field.value.replace(/\s+/g, " ").trim();
    if (!text) {
      field.value = before;
      setError("A plan step needs text.");
    } else if (text !== before) {
      try {
        const latest = getMission(m.id)!;
        updateMission(m.id, { plan: latest.plan.map((s) => s.id === id ? { ...s, text } : s) });
      } catch (error) {
        setError(errorText(error));
      }
    }
  }

  const field = (key: "title" | "objective" | "cwd" | "model") => ({ value: draft[key], onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft({ ...draft, [key]: e.target.value }) });
  const start = (main: boolean) => m.goal ? isContinuityDesktop() && (
    <Button
      variant={main ? "primary" : "subtle"}
      disabled={locked || !isOpen(m) || m.status === "paused"}
      onClick={() => void action(() => { save(); navigate(`/goals/${m.id}`); })}
    >
      Review stage launch
    </Button>
  ) : (
    <Button
      variant={main ? "primary" : "subtle"}
      disabled={locked || !settings.actingMode || !isOpen(m)}
      onClick={() => void action(async () => { save(); await startMission(m.id); setTab("results"); })}
    >
      {last ? "Start follow-up" : "Start mission"}
    </Button>
  );
  // A stage counts as accepted only if its last run finished.
  const toAccept = m.status === "review" && (!m.goal || last?.status === "done");
  // The one thing to do next stands at the current step.
  const next = running ? <Button disabled={busy} onClick={() => void action(() => stopMission(m.id))}>Stop run</Button>
    : toAccept ? <Button variant="primary" disabled={locked} onClick={() => void action(() => updateMission(m.id, { status: "complete", reviewNote: note }))}>Accept result</Button>
    : m.status === "complete" ? <Button disabled={locked} onClick={() => updateMission(m.id, { status: "draft" })}>Reopen mission</Button>
    : m.status === "archived" ? <Button disabled={locked} onClick={() => updateMission(m.id, { status: "draft" })}>Restore mission</Button>
    : start(true);
  const at = m.plan.findIndex((p) => !p.done);
  const about = m.plan.length ? at < 0 && "Every step is ticked off." : isOpen(m) && !last && "Add steps below, or start without a plan.";

  return (
    <Page
      title={m.title}
      back={{ to: "/missions", label: "All missions" }}
      subtitle={<span><MissionState status={m.status} />{m.plan.length ? `, ${done(m)} of ${count(m.plan.length, "step")}` : ", no steps yet"}</span>}
      actions={
        <>
          {toAccept && !running && start(false)}
          {m.status !== "complete" && (
            <Button disabled={locked} onClick={() => updateMission(m.id, { status: m.status === "paused" ? "draft" : "paused" })}>{m.status === "paused" ? "Resume planning" : "Pause"}</Button>
          )}
          <Menu title="More for this mission">
            <button type="button" disabled={busy || isSnapshot()} onClick={() => void action(reconcileMissions)}>Reconcile runs</button>
            {m.status !== "archived" && <button type="button" disabled={locked} onClick={() => updateMission(m.id, { status: "archived" })}>Archive</button>}
          </Menu>
        </>
      }
    >
      {m.goal && (
        <Notice>
          Stage {m.goal.index} of {m.goal.count} in the goal {isContinuityDesktop() ? <Link to="/goals" className="link">{m.goal.title}</Link> : m.goal.title}.{" "}
          {m.goal.archived ? "This goal is archived." : `Each launch needs your approval${isContinuityDesktop() ? "" : " in the desktop app"}.`}
        </Notice>
      )}
      {!settings.actingMode && <Notice>You can plan and collect sources now. To run this mission, <Link to="/settings?tab=ai" className="link">turn on Acting mode in Settings</Link>.</Notice>}
      {/* Stays in sight: the button that failed and the fields that changed are further down. */}
      {(error || conflict) && (
        <div className="sticky top-0 z-10 flow-root bg-bg pt-2">
          {error && <Notice tone="bad">{error}</Notice>}
          {conflict && <Notice tone="warn">A saved revision changed while you were editing. <button type="button" className="link" onClick={reload}>Reload saved fields</button></Notice>}
        </div>
      )}

      {(m.plan.length > 0 || next) && (
        <section className="now-at" aria-label="Where it stands">
          <div>
            {m.plan.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <ol className="steps" aria-label="Steps">
                  {windows(m).map((look, i) => <li key={m.plan[i].id} title={m.plan[i].text}><i className={look} /><span className="sr-only">{m.plan[i].text}{look && (look === "lit" ? ", done" : ", current step")}</span></li>)}
                </ol>
                {at >= 0 && <span className="text-muted">Step {at + 1} of {m.plan.length}</span>}
              </div>
            )}
            {at >= 0 && <p className="step" aria-hidden="true">{m.plan[at].text}</p>}
            {about && <p className="text-muted">{about}</p>}
          </div>
          {next}
        </section>
      )}

      <div className="mt-4 grid gap-x-8 gap-y-9 xl:grid-cols-[minmax(0,1fr)_clamp(340px,27vw,440px)]">
        <div className="min-w-0">
          <div className="group-head max-md:min-h-[45px] max-md:flex-wrap">
            <Choice
              label="Mission views"
              className="self-end"
              value={tab}
              onChange={setTab}
              options={[{ value: "plan", label: "Plan" }, { value: "conversation", label: "Conversation" }, { value: "results", label: m.runs.length ? `Results (${m.runs.length})` : "Results" }]}
            />
            {tab === "plan" && (
              <div className="right">
                <Button size="sm" disabled={locked} title={m.plan.length ? "Writes a new list of steps that replaces this one" : undefined} onClick={() => void action(async () => { save(); await proposeMissionPlan(m.id); })}>
                  {busy && <Spinner />}Propose a plan
                </Button>
              </div>
            )}
          </div>

          {tab === "plan" && (
            <div className="grid gap-x-10 gap-y-9 min-[87.5rem]:grid-cols-2">
              <section aria-label="Plan" className="min-w-0">
                <ul>
                  {m.plan.map((p) => (
                    <li key={p.id} className="flex items-center">
                      <label className="-ml-2 flex min-h-(--row) items-center px-2 max-md:-ml-3 max-md:min-h-10 max-md:px-3">
                        <input type="checkbox" aria-label={`Complete ${p.text}`} checked={p.done} disabled={isSnapshot()} onChange={() => updateMission(m.id, { plan: m.plan.map((s) => s.id === p.id ? { ...s, done: !s.done } : s) })} />
                      </label>
                      <textarea
                        key={`${p.id}:${p.text}`}
                        rows={1}
                        aria-label={`Edit step ${p.text}`}
                        defaultValue={p.text}
                        maxLength={300}
                        disabled={locked}
                        onKeyDown={(e) => {
                          if (e.key !== "Enter") return;
                          e.preventDefault();
                          e.currentTarget.closest("li")!.querySelector("input")!.focus(); // leaving the field saves it
                        }}
                        onBlur={(e) => editStep(p.id, p.text, e.currentTarget)}
                        className={cn("field-sizing-content min-w-0 flex-1 resize-none rounded border border-transparent px-1.5 py-1 hover:enabled:border-outline-2 max-md:min-h-10 max-md:py-2", p.done && "text-muted line-through")}
                      />
                      <IconButton title={`Remove step ${p.text}`} className="ml-1.5" disabled={locked} onClick={(e) => { focusGroup(e.currentTarget); updateMission(m.id, { plan: m.plan.filter((s) => s.id !== p.id) }); }}><X /></IconButton>
                    </li>
                  ))}
                </ul>
                <form
                  className="field-box mt-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!step.trim()) return;
                    void action(() => { updateMission(m.id, { plan: [...m.plan, { id: newLocalId("p-"), text: step.trim(), done: false }] }); setStep(""); });
                  }}
                >
                  <input value={step} onChange={(e) => setStep(e.target.value)} aria-label="New plan step" placeholder="Add a concrete step…" maxLength={300} disabled={locked || m.plan.length >= 30} />
                  <Press type="submit" title="Add step" aria-label="Add step" disabled={locked || !step.trim() || m.plan.length >= 30}><Plus /></Press>
                </form>
                <p className="mt-2 text-muted">Tick a step off once you have checked it. A finished run doesn't do that for you.</p>
              </section>

              <Section title="Mission details">
                <fieldset disabled={locked} className="mt-3 grid min-w-0 gap-x-5 gap-y-4 md:grid-cols-6">
                  <Field label="Mission title" className="md:col-span-6"><input className="field" {...field("title")} maxLength={120} /></Field>
                  <Field label="Objective" className="md:col-span-6"><textarea className="field min-h-28 resize-y" {...field("objective")} maxLength={6000} /></Field>
                  <Field label="Project" className="md:col-span-3 min-[87.5rem]:col-span-6 min-[112.5rem]:col-span-3">
                    <select
                      className="field"
                      value={draft.projectId}
                      onChange={(e) => {
                        const project = projects.data?.find((p) => p.id === e.target.value);
                        setDraft({ ...draft, projectId: e.target.value, cwd: project?.path ?? draft.cwd });
                        setBrief(getProjectBrief(e.target.value)?.text ?? "");
                      }}
                    >
                      <option value="">No project selected</option>
                      {/* What is saved stays readable while the list loads, fails, or no longer has it. */}
                      {draft.projectId && !projects.data?.some((p) => p.id === draft.projectId) && <option value={draft.projectId}>{draft.projectId}</option>}
                      {projects.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </Field>
                  <Field label="Working folder" className="md:col-span-3 min-[87.5rem]:col-span-6 min-[112.5rem]:col-span-3"><input className="field" {...field("cwd")} placeholder={settings.workDir || "Default folder"} /></Field>
                  <Field label="Engine" className="md:col-span-2">
                    <select className="field" value={draft.engine} onChange={(e) => setDraft({ ...draft, engine: e.target.value as Mission["engine"] })}>
                      {Object.entries(ENGINE).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
                    </select>
                  </Field>
                  <Field label="Skill" className="md:col-span-2">
                    <select className="field" value={draft.skill} onChange={(e) => setDraft({ ...draft, skill: e.target.value })}>
                      <option value="">Free prompt</option>
                      {draft.skill && !skills.data?.some((s) => s.id === draft.skill) && <option value={draft.skill}>{draft.skill}</option>}
                      {skills.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </Field>
                  <Field label="Model" className="md:col-span-2"><input className="field" {...field("model")} placeholder="Engine default" maxLength={240} /></Field>
                  <div className="md:col-span-6"><Button onClick={() => void action(() => { save(); notify.success("Mission saved"); })}>Save mission</Button></div>
                </fieldset>
                {(projects.error || skills.error) && (
                  <Notice tone="warn" className="mt-3">Some projects or skills couldn't load. <TryAgain onRetry={() => { projects.reload(); skills.reload(); }} /></Notice>
                )}
                <details className="mt-5">
                  <summary className="py-1 text-muted max-md:py-2.5">Preview the prompt</summary>
                  <p className="mt-1 mb-2.5 text-muted">Save the mission first to see your changes here. The selected skill, if any, is added as an instruction when it starts.</p>
                  <RunOutput log text={buildMissionPrompt(m, m.projectId ? getProjectBrief(m.projectId) : undefined)} none="" />
                </details>
              </Section>
            </div>
          )}

          {tab === "conversation" && (
            <>
              {/* As high as the window leaves under the current step, so the field stays in sight. */}
              <div className="-mx-2 max-h-[60vh] overflow-y-auto px-2 pb-4 md:-mr-3 md:pr-0.5 md:max-h-[max(240px,calc(100vh-540px))] md:[scrollbar-gutter:stable]">
                <p className="mb-3 py-1 text-muted">This conversation stays with the mission and uses its saved objective and sources.</p>
                <ShellThread />
              </div>
              <ShellInput />
            </>
          )}

          {tab === "results" && <Results runs={m.runs} />}
        </div>

        <aside className="min-w-0 space-y-9 xl:border-l xl:border-outline xl:pt-2 xl:pl-8">
          <MissionContext mission={m} locked={locked} />
          {draft.projectId && (
            <Section small title="Shared project brief" right={`version ${getProjectBrief(draft.projectId)?.version ?? 0}`}>
              <p className="mb-2 py-1 text-muted">Shared with every mission in this project. Each run keeps the version it used.</p>
              <textarea aria-label="Shared project brief" className="field min-h-36 resize-y" value={brief} onChange={(e) => setBrief(e.target.value)} maxLength={6000} disabled={locked} placeholder="Goals, decisions, and what comes next…" />
              <Button className="mt-2.5" disabled={locked} onClick={() => void action(() => { save(); saveProjectBrief(draft.projectId, brief); notify.success("Shared brief saved"); })}>Save shared brief</Button>
            </Section>
          )}
          <Section small title="Review notes">
            <p className="mb-2 py-1 text-muted">The next run gets these notes too.</p>
            <textarea aria-label="Review notes and follow-up" className="field min-h-24 resize-y" value={note} onChange={(e) => setNote(e.target.value)} disabled={isSnapshot()} maxLength={8000} placeholder="What worked? What needs another pass?" />
            <Button className="mt-2.5" disabled={isSnapshot() || busy} onClick={() => void action(() => { updateMission(m.id, { reviewNote: note }); notify.success("Review notes saved"); })}>Save review notes</Button>
          </Section>
        </aside>
      </div>
    </Page>
  );
}

function Results({ runs }: { runs: MissionRun[] }) {
  if (!runs.length) return <EmptyState title="No runs yet." hint="Look over the plan and the sources, then start the mission. What each run writes is kept here." />;
  return (
    <ul className="space-y-9 pt-2">
      {[...runs].reverse().map((run) => (
        <li key={run.requestId}>
          <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-muted">
            <h2 className="text-text">{formatDateTime(run.startedAt)}</h2>
            <RunState status={run.status} />
            <span>{ENGINE[run.engine]}</span>
            {run.jobId && <button type="button" className="link ml-auto" onClick={() => openJobs(run.jobId)}>Open run</button>}
          </div>
          {run.error && <p className="selectable mb-2 [overflow-wrap:anywhere]">{run.error}</p>}
          <RunOutput text={run.output ?? ""} log={run.status === "failed"} none={["launching", "running"].includes(run.status) ? "Waiting for output…" : "No output."} />
          <details className="mt-1.5">
            <summary className="py-1 text-muted max-md:py-2.5">Prompt of this run{run.briefVersion ? `, with project brief version ${run.briefVersion}` : ""}</summary>
            <div className="mt-1.5"><RunOutput log text={run.prompt} none="" /></div>
          </details>
        </li>
      ))}
    </ul>
  );
}
