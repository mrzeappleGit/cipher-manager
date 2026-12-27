import { ArrowRight, ArrowUpRight, BookOpen, Check, FileText, FolderOpen, History, Plus } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api, isSnapshot } from "../api";
import { projectOf } from "../lib/cityData";
import { useContinuity } from "../lib/continuity/client";
import { sourceName } from "../lib/continuity/sources";
import { fmtTime } from "../lib/deck";
import { formatDay } from "../lib/format";
import { newLocalId } from "../lib/id";
import { createMission, getMission, getProjectBrief, updateMission, useMissions, type Mission } from "../lib/missions";
import { notify } from "../lib/toast";
import { useCachedAsync } from "../lib/useAsync";
import type { ProjectSummary, SessionSummary } from "../types";
import { cartridgeStyle, LabelArt } from "./CartridgeArt";
import { newestFirst, sessionName } from "./ProjectHouse";
import { lastKnown, savedStep, stoppingPoint, waiting } from "./continuity/PrivateAsk";
import { isOpenCheckpoint, useProjectScopes } from "./continuity/Resume";
import { Button, cn, Modal, TryAgain } from "./ui";

type Props = { project: ProjectSummary; projects: ProjectSummary[]; number: number; locked: boolean };
const pageNumber = (n: number) => String(n).padStart(2, "0");
const busy = (m: Mission) => m.runs.some(r => r.status === "launching" || r.status === "running");

/** Explicit links win. Only unlinked missions inherit the nearest containing project folder. */
function projectMission(project: ProjectSummary, projects: ProjectSummary[], missions: Mission[], linkedId?: string) {
  const open = missions.filter(m => !m.goal?.archived && m.status !== "complete" && m.status !== "archived" &&
    (m.projectId || projectOf(projects, m.cwd)?.id) === project.id);
  return open.find(m => m.id === linkedId) ?? open.find(m => m.status === "active") ?? open.find(m => m.status === "review") ?? open[0];
}

function useJournalSessions(project: ProjectSummary, snapshot: boolean) {
  // A local list request can scan every rollout. Skip projects passed over on the way.
  const [settled, setSettled] = useState(snapshot);
  useEffect(() => {
    if (snapshot) return;
    const timer = setTimeout(() => setSettled(true), 160);
    return () => clearTimeout(timer);
  }, [snapshot]);
  const key = JSON.stringify(["journal", snapshot, project.id, project.lastActivity, project.sessionCount]);
  return useCachedAsync(key, () => api.listSessions(project.id), settled);
}

function Checks({ mission, locked }: { mission: Mission; locked: boolean }) {
  const [expanded, expand] = useState(false);
  const { plan } = mission;
  const next = plan.findIndex(item => !item.done);
  // Keep the first unfinished item in view. The whole list is available in place.
  const start = expanded ? 0 : Math.max(0, Math.min(next - 1, plan.length - 3));
  const disabled = locked || busy(mission);
  function toggle(id: string) {
    const current = getMission(mission.id);
    if (!current || current !== mission || busy(current) || locked) return;
    try {
      updateMission(current.id, { plan: current.plan.map(item => item.id === id ? { ...item, done: !item.done } : item) });
    } catch (error) { notify.error(error); }
  }
  return (
    <>
      <ul className="journal-tasks">
        {plan.slice(start, expanded ? undefined : start + 3).map((item, i) => (
          <li key={item.id}>
            <button type="button" className={cn("journal-task", item.done && "done", start + i === next && "current")}
              role="checkbox" aria-checked={item.done} disabled={disabled} onClick={() => toggle(item.id)}>
              <span className="journal-box">{item.done && <Check />}</span>
              <span className="task-text" title={item.text}>{item.text}</span>
              {start + i === next && <ArrowRight />}
            </button>
          </li>
        ))}
      </ul>
      {plan.length > 3 && <button type="button" className="journal-ref" aria-expanded={expanded} onClick={() => expand(!expanded)}>
        {expanded ? "Show fewer steps" : `All ${plan.length} steps`}
      </button>}
    </>
  );
}

/** An explicit save creates only a draft, in the same store as Missions. */
function NewChecklist({ project }: { project: ProjectSummary }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  function close() { setOpen(false); setText(""); setError(""); }
  function save(e: FormEvent) {
    e.preventDefault();
    const steps = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (!steps.length || steps.length > 30 || steps.some(s => s.length > 300)) {
      setError("Enter 1 to 30 steps, up to 300 characters each.");
      return;
    }
    try {
      createMission(steps[0], { projectId: project.id, cwd: project.path, plan: steps.map(text => ({ id: newLocalId("p-"), text, done: false })) });
      close();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  return (
    <>
      <button type="button" className="journal-ref" onClick={() => setOpen(true)}><Plus />Start a checklist</button>
      <Modal open={open} title="Start a checklist" onClose={close} unsaved={!!text.trim()}>
        <form onSubmit={save} className="grid gap-4">
          <p>Save a draft mission for {project.name}. Its first step will be the mission title.</p>
          <label>Steps, one per line
            <textarea autoFocus className="field mt-2 w-full" rows={5} value={text} onChange={e => setText(e.target.value)} />
          </label>
          {error && <p role="alert" className="text-error">{error}</p>}
          <Button type="submit" variant="primary" disabled={!text.trim()}>Save draft mission</Button>
        </form>
      </Modal>
    </>
  );
}

function JournalArt({ name }: { name: string }) {
  const { art } = cartridgeStyle(name);
  // Decorative level map for games, never a capture of the user's work.
  return <div className="journal-art" aria-hidden="true">
    {art !== 2 ? <div className="journal-print"><LabelArt art={art} /></div> :
      <svg viewBox="0 0 385 107" stroke="currentColor" fill="none" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round">
        <path d="M25 87L127 48L229 87M129 48V9M129 10L165 24V62L175 58V20L137 6L129 10M164 24L175 20M222 81V42L235 37L300 61V99L222 81M222 42L289 67V96M289 67L300 61M55 76V37L129 9M55 37L45 32V80M45 32L119 5L130 9M119 5L137 6M63 73L124 50M300 99L366 72M296 95L360 69M340 81L258 51M35 85L89 105M92 63L200 104M66 74L148 105M55 99L163 61M108 105L210 68M170 104L229 82" />
        <path opacity=".4" d="M20 90L132 47M126 11L180 31M131 46L132 11M226 42L226 78M141 12L144 52M260 60L262 90M57 35L134 8M47 31L45 84M222 43L288 69M50 73L126 45M73 70L74 32L101 22V54M70 57L103 45M76 51L87 38L91 33" />
        <path d="M127 72L197 58L170 87Z" stroke="none" fill="#18a28c" opacity=".18" />
        <circle cx="125" cy="72" r="5" fill="var(--sketch-pin, #167968)" /><circle cx="125" cy="72" r="8" />
        <path d="M132 72Q190 68 213 43T302 19" strokeWidth="2" strokeDasharray="5 5" />
        <path d="M290 13L304 19L292 25" strokeWidth="2" /><path d="M185 33L200 48M200 33L185 48" stroke="var(--sketch-target, #b7753c)" strokeWidth="2.6" />
      </svg>}
  </div>;
}

/** Keyed by project in CartridgeJournal. Never show the previous project's sessions while loading. */
export function JournalPages({ project, projects, number, locked }: Props) {
  const snapshot = isSnapshot();
  const continuity = useContinuity();
  const s = snapshot ? null : continuity;
  const missions = useMissions();
  const { data, loading, error, reload } = useJournalSessions(project, snapshot);
  const sessions = useMemo(() => newestFirst(data ?? []), [data]);
  const { links, scope } = useProjectScopes({ projectId: project.id, projectPath: project.path, sessions, s });
  const open = s?.checkpoints.filter(c => c.projectId && scope.has(c.projectId) && isOpenCheckpoint(c)) ?? [];
  const choice = [s?.recommendation.current, s?.recommendation.suggested].find(x => x && open.some(c => c.id === x.id));
  const checkpoint = open.find(c => c.id === choice?.id) ?? open.find(c => c.pinned) ?? open[0];
  const handoff = checkpoint && links.get(checkpoint.id);
  const mission = !snapshot ? projectMission(project, projects, missions, handoff?.missionId) : undefined;
  const brief = !snapshot ? getProjectBrief(project.id) : undefined;
  const latest = sessions[0];
  const projectPath = "/projects/" + encodeURIComponent(project.id);
  const sessionPath = (session: SessionSummary) => projectPath + "/sessions/" + encodeURIComponent(session.id);
  const missionPath = mission && "/missions/" + encodeURIComponent(mission.id);
  const sessionLink = !snapshot && latest ? sessionPath(latest) : undefined;
  const source = checkpoint ? sourceName(checkpoint.latest.source) : brief?.text ? "Project brief" :
    latest ? sourceName(latest.tool || "claude") + " session" : mission ? "Mission" : "Project";
  const sourcePath = checkpoint ? handoff?.to ?? projectPath : brief?.text ? projectPath : sessionLink ?? missionPath ?? projectPath;
  const date = checkpoint ? checkpoint.latest.at : Date.parse((brief?.text && brief.updatedAt) || latest?.endTime || latest?.startTime || mission?.updatedAt || project.lastActivity || "");
  const stamp = date > 0 && date <= 8.64e15 ? new Date(date) : null;
  const entry = checkpoint ? stoppingPoint(checkpoint) : brief?.text || (latest && sessionName(latest)) || mission?.objective;
  const next = checkpoint && (checkpoint.unfinished || waiting(checkpoint) || checkpoint.action.provenance === "userConfirmed") && savedStep(checkpoint);
  const warning = s && checkpoint && (checkpoint.conflict ? "Conflicting evidence" : lastKnown(s, checkpoint, choice) ? "Last known" : null);
  const count = mission?.plan.length ?? 0;
  const action = missionPath ?? (handoff?.sessionId ? handoff.to : sessionLink) ?? projectPath;
  const files = mission?.sources.filter(src => /^\/documents\?file=/.test(src.href) && ["document", "vault"].includes(src.kind)) ?? [];
  return (
    <>
      <article className="journal-page verso">
        <div className="entry-date">{stamp ? formatDay(stamp.toISOString()) : "Project journal"}<span className="ribbon"><BookOpen /></span></div>
        <h2 title={project.name}><Link to={projectPath}>{project.name}</Link></h2>
        {warning && <strong className="journal-warning">{warning}</strong>}
        <p className="journal-entry selectable" title={entry || undefined}>{entry || (loading ? "Reading the latest session…" : error ? "Session history unavailable." : "No saved session yet.")}</p>
        {error && <div>Sessions couldn’t load. <TryAgain onRetry={reload} /></div>}
        <JournalArt name={project.name} />
        <div className="journal-source">
          <Link to={sourcePath}><History />{source}{stamp && " · " + fmtTime(stamp)}<ArrowUpRight /></Link>
          <span>{pageNumber(number)}</span>
        </div>
      </article>
      <article className="journal-page recto">
        <div className="journal-tasktop"><h2>Next session</h2>{!!count && <span>{mission!.plan.filter(p => p.done).length} / {count}</span>}</div>
        {mission && <Link className="journal-mission" to={missionPath!} title={mission.title}>{mission.title}</Link>}
        {mission && count > 0 ? <Checks key={mission.id} mission={mission} locked={locked} /> :
          <div className="journal-next">
            <p className="selectable" title={next || undefined}>{next || (mission ? mission.objective : snapshot ? "Open the project to browse saved sessions." : "No next step saved yet.")}</p>
            {!mission && !locked && <NewChecklist project={project} />}
          </div>}
        <div className="journal-cap">References</div>
        <div className="journal-files">
          <Link className="journal-ref" to={projectPath}><FolderOpen />Project</Link>
          {files.slice(0, 2).map(src => <Link className="journal-ref" key={src.id} to={src.href}><FileText /><span className="truncate">{src.title}</span></Link>)}
          {!files.length && !snapshot && sessions.slice(0, 2).map((item, i) => (
            <Link key={item.id} className="journal-ref" title={sessionName(item)} to={sessionPath(item)}>
              <History /><span className="truncate">{i === 0 ? "Latest session" : "Previous session"}</span>
            </Link>
          ))}
          {snapshot && <span>{sessions.length} saved {sessions.length === 1 ? "session" : "sessions"}</span>}
        </div>
        <div className="journal-action">
          <Link to={action}>{mission ? mission.status === "review" ? "Review result" : "Open mission" : action === projectPath ? "Open project" : "Open session"}<ArrowUpRight /></Link>
          <span>{pageNumber(number + 1)}</span>
        </div>
      </article>
    </>
  );
}
