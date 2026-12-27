import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, isSnapshot, isTauri } from "../api";
import { Grants } from "../components/continuity/Grants";
import { Page } from "../components/Layout";
import { Button, cn, EmptyState, Field, Loading, Menu, Modal, Notice, Section, Status, Switch, TryAgain, type Tone } from "../components/ui";
import { nextAutomationRun } from "../lib/automationForecast";
import { addAutomation, automationStatus, isRunOf, removeAutomation, runAutomation, slugify, toggleAutomation, useAutomations, type Automation } from "../lib/automations";
import { useContinuity, useContinuityNotice } from "../lib/continuity/client";
import { fmtClock, fmtWhen } from "../lib/deck";
import { prettyModel } from "../lib/format";
import { useWindowSize } from "../lib/frame";
import { loadHistory, openJobs, recoverJobs, useJobs } from "../lib/jobs";
import { getSettings, useSettings } from "../lib/settings";
import { messageOf, notify } from "../lib/toast";
import { useAsync } from "../lib/useAsync";
import type { AuditEntry, Job, Skill } from "../types";

type Gate = (action: () => void) => void;
/** How reading the audit log went; the runs themselves come from the jobs store, which keeps them current. */
type HistoryState = { loading: boolean; error: string | null };

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAY_TOKENS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

export const defaultPrompt = (skill: Skill): string => `Use the "${skill.name}" skill.\n\n`;

/** "Every day 8:00 AM", "Fridays 5:30 PM", "Mon, Wed 10:00 PM". */
function whenLabel({ days, time }: Automation): string {
  const clock = fmtClock(time);
  const on = !days || days.length === 7 ? "Every day"
    : days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d)) ? "Weekdays"
    : days.length === 1 ? `${DAYS[days[0]]}s`
    : days.map((d) => DAYS[d]?.slice(0, 3)).join(", ");
  return `${on} ${clock.includes("NaN") ? time : clock.replace(" ", "\u00a0")}`;
}

/** The newest run on record. */
function latestRun(a: Automation, jobs: Job[], history: AuditEntry[]): Job | AuditEntry | undefined {
  return [...history, ...jobs]
    .filter(isRunOf(a))
    .sort((left, right) => right.startedAt.localeCompare(left.startedAt))[0];
}

export default function AutomationsPage() {
  const { actingMode } = useSettings();
  const snapshot = useContinuity();
  const unread = useContinuityNotice();
  const automations = useAutomations();
  const { error: jobsError } = useJobs();
  const history = useAsync(() => api.getAudit(100), []);
  const skills = useAsync(() => api.getSkills(), []);
  const [adding, setAdding] = useState(false);
  const readOnly = isSnapshot();

  function gated(action: () => void): void {
    if (readOnly) { notify.info("This snapshot is read-only. Open the app to manage automations."); return; }
    if (!getSettings().actingMode) {
      notify.info("Acting mode is off. Open Settings to review and enable it before running automations.");
      return;
    }
    action();
  }
  const add = () => gated(() => setAdding(true));
  const table = <AutomationTable history={history} onGate={gated} onAdd={add} />;

  return (
    <Page
      title="Automations"
      subtitle="Scheduled prompts and skills"
      actions={
        <>
          <Link to="/settings?tab=ai" className="link mr-2">Execution settings</Link>
          <Button onClick={() => openJobs()}>All jobs</Button>
          <Button variant="primary" disabled={readOnly} onClick={add}>Add automation</Button>
        </>
      }
    >
      {readOnly ? (
        <Notice>This is a saved snapshot. Open the app to see the current schedules or change them.</Notice>
      ) : !actingMode && (
        <Notice tone="warn">
          Acting mode is off, so nothing here starts.{automations.length > 0 && " The next runs below show when each one would."}{" "}
          <Link to="/settings?tab=ai" className="link">Turn it on in Settings</Link>
        </Notice>
      )}
      {!readOnly && !isTauri() && (
        <Notice>Automations start from the desktop app while it is open. This browser shows their schedule. Windows tasks keep the schedule they have in Windows.</Notice>
      )}
      {jobsError && <Retry onRetry={() => void recoverJobs()}>{jobsError}</Retry>}
      {history.error && <Retry onRetry={() => { history.reload(); void loadHistory(); }}>Run history unavailable: {history.error}</Retry>}
      {skills.error && <Retry onRetry={skills.reload}>Skill suggestions are unavailable, but you can still write your own prompts: {skills.error}</Retry>}

      {automations.length === 0 ? table : (
        <Section title={<>All automations <span className="font-normal text-muted">{automations.length}</span></>}>
          {table}
          <div className="side-notes">
            <p>Times are in this device's time zone.</p>
            <p>A next run is a forecast: it only starts while Acting mode is on. Run now also counts as today's run.</p>
            {automations.some((a) => a.system) && <p>Windows tasks show the time they are set to. Whether Windows still has them switched on isn't checked here.</p>}
          </div>
        </Section>
      )}
      {!readOnly && isTauri() && (
        <div className="mt-11">
          {snapshot ? <Grants snapshot={snapshot} actingMode={actingMode} /> : (
            <Section title="Private drafts">
              {unread ? <p className="py-1 text-muted">Couldn't open your private history, so its permissions can't be shown.</p> : <Loading label="Loading your private history…" />}
            </Section>
          )}
        </div>
      )}
      {adding && <AddAutomation skills={skills.data ?? []} onClose={() => setAdding(false)} />}
    </Page>
  );
}

export function Retry({ onRetry, children }: { onRetry: () => void; children: ReactNode }) {
  return <Notice tone="bad">{children} <TryAgain onRetry={onRetry} /></Notice>;
}

/** Every automation once, the next one to run first and those switched off last. Also on the Skills page. */
export function AutomationTable({ history, onGate, onAdd }: { history: HistoryState; onGate: Gate; onAdd: () => void }) {
  const automations = useAutomations();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    void loadHistory();
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);

  if (automations.length === 0) {
    return (
      <EmptyState chapter="/automations" title="No automations yet." hint="Schedule a prompt or a skill to run once a day at a set time while the app is open, for example a morning brief.">
        <Button disabled={isSnapshot()} onClick={onAdd}>Add automation</Button>
      </EmptyState>
    );
  }
  const place = (a: Automation, next: Date | null) => (a.enabled ? next?.getTime() ?? 1e16 : 2e16); // no date reaches 1e16
  const rows = automations
    .map((a) => ({ a, next: nextAutomationRun(a, now) }))
    .sort((x, y) => place(x.a, x.next) - place(y.a, y.next));
  return (
    <table className="tbl full md:on-head">
      <thead className="max-md:hidden">
        <tr>
          <th><span className="sr-only">Automation</span></th>
          <th className="w-44 max-xl:hidden">When</th>
          <th className="w-42 xl:w-40">Next run</th>
          <th className="w-[33%] max-xl:hidden">Last result</th>
          <th className="w-15">On</th>
          <th className="w-26"><span className="sr-only">Run now</span></th>
          <th className="w-10.5"><span className="sr-only">More</span></th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ a, next }) => <AutomationRow key={a.id} a={a} next={next} now={now} history={history} onGate={onGate} />)}
      </tbody>
    </table>
  );
}

function AutomationRow({ a, next, now, history, onGate }: { a: Automation; next: Date | null; now: Date; history: HistoryState; onGate: Gate }) {
  const readOnly = isSnapshot();
  const { actingMode } = useSettings();
  const when = whenLabel(a);
  const due = !a.system && next !== null && next <= now;
  const nextRun = !a.enabled ? <i>paused</i> : !next ? <Status tone="warn">no valid day or time</Status> : (
    <>
      {due ? "due now" : <><span className="md:hidden">Next run </span>{fmtWhen(next, now)}</>}
      {(!actingMode || due) && <i className="text-muted max-md:ml-2 md:block">{actingMode ? "starts at the app's next check" : "paused"}</i>}
    </>
  );
  const result = <LastResult a={a} now={now} history={history} />;
  const run = () => onGate(() => { void runAutomation(a.id); });

  const [switching, setSwitching] = useState(false);
  function toggle() {
    if (a.system) {
      if (switching) return; // Windows hasn't answered yet
      setSwitching(true);
      api
        .setSystemTaskEnabled(slugify(a.name), !a.enabled)
        .then(() => toggleAutomation(a.id))
        .catch((e) => notify.error(`Couldn't update the scheduled task: ${messageOf(e)}`))
        .finally(() => setSwitching(false));
    } else {
      toggleAutomation(a.id);
    }
  }
  function remove() {
    if (a.system) {
      api
        .deleteSystemTask(slugify(a.name))
        .then(() => removeAutomation(a.id))
        .catch((e) => notify.error(`Couldn't remove the scheduled task: ${messageOf(e)}`));
    } else {
      removeAutomation(a.id);
    }
  }

  return (
    <tr className={cn(!a.enabled && "text-muted")}>
      <td className="wrap-anywhere max-md:w-full">
        <b className="mr-2 font-medium">{a.name}</b>
        <span className="text-muted" title={a.model}>{[a.model && prettyModel(a.model), a.system && "Windows task"].filter(Boolean).join(", ")}</span>
        <div className="md:hidden">{nextRun}</div>
        <div className="text-muted md:hidden">{when}</div>
        <p className="line-clamp-2 max-w-[72ch] text-muted" title={a.prompt}>{a.prompt}</p>
        <div className="xl:hidden">{result}</div>
      </td>
      <td className="max-xl:hidden">{when}</td>
      <td className="max-md:hidden">
        {nextRun}
        <div className="text-muted xl:hidden">{when}</div>
      </td>
      <td className="wrap-anywhere max-xl:hidden">{result}</td>
      <td className="does">
        <Switch hideLabel label={a.name} title={a.enabled ? "Switch off" : "Switch on"} checked={a.enabled} disabled={readOnly} onChange={toggle} />
      </td>
      <td className="does max-md:hidden">
        <Button size="sm" title="Run now (also counts as today's run)" aria-label={`Run now: ${a.name}`} disabled={readOnly} onClick={run}>Run now</Button>
      </td>
      <td className="does">
        <Menu title={`More for ${a.name}`}>
          <button type="button" className="md:!hidden" disabled={readOnly} onClick={run}>Run now</button>
          <button type="button" className="danger" disabled={readOnly} onClick={remove}>Delete automation</button>
        </Menu>
      </td>
    </tr>
  );
}

/** What the newest run came to, and today's failed launches, which leave no run behind. */
function LastResult({ a, now, history: { loading, error } }: { a: Automation; now: Date; history: HistoryState }) {
  const { jobs, history } = useJobs();
  const run = latestRun(a, jobs, history);
  const found = run && { output: "", outputExcerpt: "output" in run ? run.output : "", prompt: "", bin: "", args: "", ...run };
  const ran = found && automationStatus({ ...a, fail: undefined }, [found], [found], { now });
  const launch = automationStatus(a, [], [], { now });
  if (!ran && !launch) return <span className="text-muted">{loading ? "loading run history…" : error ? "run history unavailable" : "not run yet"}</span>;
  return (
    <>
      {run && ran && (
        <Message tone={ran.tone === "bad" || ran.tone === "warn" ? ran.tone : undefined} title={ran.title} text={ran.text}>
          <button type="button" className="link" aria-label={`View output: ${a.name}`} onClick={() => openJobs(run.id)}>View output</button>
        </Message>
      )}
      {launch && <Message tone="bad" text={launch.text} />}
    </>
  );
}

/** Two lines of what happened, the rest on request: an error can be as long as it likes. `children` stand behind it. */
function Message({ tone, text, title, children }: { tone?: Tone; text: string; title?: string; children?: ReactNode }) {
  const [all, setAll] = useState(false);
  const [cut, setCut] = useState(false);
  const words = useRef<HTMLSpanElement>(null);
  const { width } = useWindowSize();
  useLayoutEffect(() => {
    const el = words.current!;
    if (!all) setCut(el.scrollHeight > el.clientHeight + 1);
  }, [all, text, width]);
  return (
    <div className="flex flex-wrap gap-x-4">
      <Status tone={tone} title={title ?? text}><span ref={words} className={all ? undefined : "line-clamp-2"}>{text}</span></Status>
      {(cut || all) && <button type="button" className="link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show less" : "Show all"}</button>}
      {children}
    </div>
  );
}

export function ModelField({ value, onChange }: { value: string; onChange: (model: string) => void }) {
  return (
    <Field label="Model" hint="haiku, sonnet, opus or a full model id">
      <input className="field" list="cm-model-suggestions" placeholder="Default" value={value} onChange={(e) => onChange(e.target.value)} />
      <datalist id="cm-model-suggestions">
        <option value="haiku" />
        <option value="sonnet" />
        <option value="opus" />
      </datalist>
    </Field>
  );
}

export function AddAutomation({ skills, onClose }: { skills: Skill[]; onClose: () => void }) {
  const [name, setName] = useState("");
  const [time, setTime] = useState("08:00");
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState("");
  const [days, setDays] = useState([0, 1, 2, 3, 4, 5, 6]);
  const [system, setSystem] = useState(false);
  const [busy, setBusy] = useState(false);

  async function add() {
    const some = days.length === 7 ? undefined : days;
    if (system) {
      const s = getSettings();
      setBusy(true);
      try {
        await api.createSystemTask({
          slug: slugify(name),
          time,
          days: (some ?? []).map((d) => DAY_TOKENS[d]),
          prompt: prompt.trim(),
          bin: s.claudeBin,
          args: [s.claudeArgs, model.trim() && `--model ${model.trim()}`].filter(Boolean).join(" "),
          cwd: s.workDir,
          vaultDir: s.vaultDir.trim() || undefined,
        });
      } catch (e) {
        notify.error(`Couldn't register the task: ${messageOf(e)}`);
        setBusy(false);
        return;
      }
      setBusy(false);
    }
    addAutomation({
      name: name.trim(),
      time,
      prompt: prompt.trim(),
      model: model.trim() || undefined,
      days: some,
      system: system || undefined,
      enabled: true,
    });
    onClose();
  }

  return (
    <Modal
      open
      title="Add automation"
      unsaved={!!(name + prompt).trim()}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={add} disabled={busy || !name.trim() || !prompt.trim() || !time || days.length === 0}>
            {busy ? "Adding…" : "Add automation"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex gap-3">
          <Field label="Name" className="min-w-0 flex-1">
            <input className="field" autoFocus placeholder="Morning brief" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Time">
            <input type="time" className="field" value={time} onChange={(e) => setTime(e.target.value)} />
          </Field>
        </div>
        {skills.length > 0 && (
          <Field label="Fill in from a skill (optional)">
            <select
              className="field"
              defaultValue=""
              onChange={(e) => {
                const sk = skills.find((x) => x.id === e.target.value);
                if (!sk) return;
                setPrompt(defaultPrompt(sk));
                setModel(sk.model ?? "");
                if (!name.trim()) setName(sk.name);
              }}
            >
              <option value="">No, write my own prompt</option>
              {skills.map((sk) => <option key={sk.id} value={sk.id}>{sk.name}</option>)}
            </select>
          </Field>
        )}
        <Field label="Prompt">
          <textarea className="field resize-y" rows={4} placeholder="What should run each day?" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        </Field>
        <ModelField value={model} onChange={setModel} />
        <div role="group" aria-label="Days">
          <span className="mb-1 block text-muted">Days</span>
          <div className="grid grid-cols-7 gap-1.5">
            {DAYS.map((day, i) => (
              <button
                key={day}
                type="button"
                title={day}
                aria-label={day}
                aria-pressed={days.includes(i)}
                className={cn("btn !px-0", !days.includes(i) && "border-outline text-muted")}
                onClick={() => setDays(days.includes(i) ? days.filter((d) => d !== i) : [...days, i].sort())}
              >
                {day.slice(0, 3)}
              </button>
            ))}
          </div>
        </div>
        <label className="flex items-start gap-2.5">
          <input type="checkbox" className="mt-0.5" checked={system} onChange={(e) => setSystem(e.target.checked)} />
          <span>
            Run even when the app is closed
            <span className="block text-muted">Adds a Windows scheduled task that hands the prompt to Claude. Its output is logged in ~/.claude/cipher-jobs/tasks.</span>
          </span>
        </label>
        <p className="text-muted">
          {system ? "Runs at the set time, whether or not the app is open." : "Runs once a day at the set time or, if the app was closed then, when it opens."}{" "}
          Starts Claude in your working folder and needs Acting mode.
        </p>
      </div>
    </Modal>
  );
}
