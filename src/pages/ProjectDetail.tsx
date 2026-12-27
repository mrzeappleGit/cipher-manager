import { memo, useCallback, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { Knowledge } from "../components/continuity/Knowledge";
import { ProjectMemory } from "../components/continuity/ProjectMemory";
import { Resume } from "../components/continuity/Resume";
import { Page } from "../components/Layout";
import { isRecent, newestFirst, ProjectHouse, sessionName, SessionWindow } from "../components/ProjectHouse";
import { Button, cn, EmptyState, ErrorState, Loading, Menu, Notice, PathLine, Status } from "../components/ui";
import { useContinuity } from "../lib/continuity/client";
import { useNow } from "../lib/day";
import { formatBytes, formatCompact, formatNumber, formatRelative } from "../lib/format";
import { isPhone, marginOf, useWindowSize } from "../lib/frame";
import { getSettings, useSettings } from "../lib/settings";
import { withToast } from "../lib/toast";
import { useAsync } from "../lib/useAsync";
import { tokenTotal, type ProjectSummary, type SessionSummary } from "../types";
import { FolderPath, modelNames, OTHER_TOOL, WHOLE_ROW } from "./ProjectParts";

const sessionHref = (s: SessionSummary, projectId: string) => `/projects/${projectId}/sessions/${s.id}`;

export default function ProjectDetail() {
  const { projectId = "" } = useParams();
  const navigate = useNavigate();
  const actingMode = useSettings().actingMode;

  // Spawn an in-app agent session (hosted by serve) and jump to its terminal.
  const spawnAndAttach = useCallback(async (params: Parameters<typeof api.agentSpawn>[0]) => {
    const r = await withToast(api.agentSpawn(params), {
      error: "Couldn't start agent session",
    });
    if (r) navigate(`/agents?attach=${r.id}`);
  }, [navigate]);
  const { data, error, loading, reload } = useAsync(async () => {
    const [projects, sessions] = await Promise.all([
      api.listProjects(),
      api.listSessions(projectId),
    ]);
    return { project: projects.find((p) => p.id === projectId) ?? null, sessions };
  }, [projectId]);

  const shown = loading || error ? null : data;
  const project = shown?.project;
  const found = shown?.sessions;
  const sessions = useMemo(() => newestFirst(found ?? []), [found]);
  const name = project?.name ?? "Unknown project";
  const path = project?.path ?? projectId;
  const noFolder = !project?.pathExists;
  const group = { projectId, projectPath: project?.path, sessions };

  const size = useWindowSize();
  const phone = isPhone(size);
  const now = useNow().getTime();
  // The same session is marked in the index and in the list.
  const [over, setOver] = useState<string | null>(null);
  // What Project memory and Private knowledge open stands below both columns.
  const [panels, setPanels] = useState<HTMLElement | null>(null);

  return (
    <Page
      back={{ to: "/projects", label: "All projects" }}
      title={shown ? name : "Project"}
      subtitle={shown && (
        <span className="flex gap-x-3 text-xs text-faint max-md:flex-wrap max-md:wrap-anywhere">
          {project && noFolder && <Status tone="warn" title="Project folder no longer exists on disk" className="flex-none">folder missing</Status>}
          {phone ? <span><FolderPath path={path} /></span> : <span title={path} className="min-w-0"><PathLine path={path} /></span>}
        </span>
      )}
      actions={
        <>
          <Menu title="Open the folder, the editor or GitHub" label="Open…" className="cut-8 px-4 text-sm md:min-h-9">
            <button type="button" disabled={noFolder} onClick={() => withToast(api.openPath(path), { error: "Couldn't open folder" })}>
              Open folder
            </button>
            <button type="button" disabled={noFolder} onClick={() => withToast(api.openInEditor(path), { error: "Couldn't open editor" })}>
              Open in editor (VS Code)
            </button>
            {project?.gitUrl && (
              <button type="button" title={project.gitUrl} onClick={() => withToast(api.openUrl(project.gitUrl!), { error: "Couldn't open URL" })}>
                Open on GitHub
              </button>
            )}
          </Menu>
          {actingMode ? (
            <>
              <Button
                disabled={noFolder}
                title="Start a fresh Claude Code conversation here, in the app"
                onClick={() => spawnAndAttach({ bin: getSettings().claudeBin || "claude", cwd: path, title: name })}
              >
                New chat
              </Button>
              <Button
                variant="primary"
                disabled={noFolder}
                title="Resume the latest Claude Code conversation here, in the app"
                onClick={() => spawnAndAttach({ bin: getSettings().claudeBin || "claude", args: ["--continue"], cwd: path, title: name })}
              >
                Resume
              </Button>
            </>
          ) : (
            <Button
              variant="primary"
              disabled={noFolder}
              title="Open a terminal here and resume the latest Claude Code session"
              onClick={() =>
                withToast(api.openTerminal(path, `${getSettings().claudeBin || "claude"} --continue`), { error: "Couldn't open terminal" })
              }
            >
              Resume in terminal
            </Button>
          )}
        </>
      }
    >
      {loading && <Loading label="Loading project…" />}
      {!loading && error && <><ErrorState message={error} onRetry={reload} /><div className="project-text mt-6 empty:hidden"><Resume projectId={projectId} /></div></>}
      {shown && (
        <div className="project-page">
          <ProjectHouse
            name={project?.name}
            sessions={sessions}
            now={now}
            over={over}
            onOver={setOver}
            {...(phone ? { width: size.width - 2 * marginOf(size), per: 12, high: 200 }
              : { width: size.width < 1180 ? 280 : 368, per: size.width < 1180 ? 9 : 11, high: 410, onPick: (id) => navigate(sessionHref(sessions.find((s) => s.id === id)!, projectId)) })}
          />
          <div className="project-text">
            {!project && (
              <Notice tone="warn">
                Couldn't find project metadata for this id. It may have been removed or never recorded a session. Any
                transcripts found on disk are listed below.
              </Notice>
            )}

            {/* From the private history. Without one, or while it is paused, none of it takes any room. */}
            <Resume {...group}>
              <ProjectMemory {...group} panel={panels} />
              <Knowledge {...group} panel={panels} />
            </Resume>
            <div ref={setPanels} className="panels" />
            <Sessions {...{ sessions, project, projectId, now, over }} onOver={setOver} onResume={actingMode ? spawnAndAttach : undefined} />
          </div>
        </div>
      )}
    </Page>
  );
}

type Spawn = (params: Parameters<typeof api.agentSpawn>[0]) => void;

function Sessions({ sessions, project, projectId, now, over, onOver, onResume }: {
  sessions: SessionSummary[]; project?: ProjectSummary | null; projectId: string; now: number;
  over: string | null; onOver: (id: string | null) => void; onResume?: Spawn;
}) {
  const [all, setAll] = useState(false);
  // Without saved work above it the list has the page to itself.
  const first = useContinuity() ? 5 : 10;
  const more = sessions.length - first;
  const totals = project && ([
    [formatCompact(project.messageCount), "messages"],
    [formatBytes(project.sizeBytes), "on disk"],
    [formatCompact(tokenTotal(project.tokens)), "tokens"],
  ] as const);
  const total = (i: number) => totals && <><b>{totals[i][0]}</b> {totals[i][1]}</>;
  return (
    <section className="sessions" aria-label="Sessions">
      <div className="top-line">
        <h2>Sessions</h2>
        {more > 0 && <button type="button" className="link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `${formatNumber(more)} more`}</button>}
        {totals && <p className="sums">{totals.map(([n, what]) => <span key={what} className="whitespace-nowrap"><b>{n}</b> {what}</span>)}</p>}
      </div>
      {sessions.length === 0 ? (
        <EmptyState title="No sessions recorded." hint="This project folder has no transcript files yet." />
      ) : (
        <table className="tbl" aria-label={totals ? `Sessions, in all ${totals.map((t) => t.join(" ")).join(", ")}` : "Sessions"}>
          <thead>
            <tr>
              <th className="pane"><span className="sr-only">Last 7 days</span></th>
              <th><span className="sr-only">Title</span></th>
              <th className="wide at-models">Models<br />and branch</th>
              <th className="num at-messages" aria-label="Messages">{total(0) || "Messages"}</th>
              <th className="num wide at-size" aria-label="Size">{total(1) || "Size"}</th>
              <th className="num at-tokens" aria-label="Tokens">{total(2) || "Tokens"}</th>
              <th className="num at-started">Started</th>
            </tr>
          </thead>
          <tbody>
            {(all ? sessions : sessions.slice(0, first)).map((s, i) => (
              <SessionRow key={s.id} {...{ s, i, projectId, onOver, onResume }} name={project?.name ?? ""} started={formatRelative(s.startTime)} lit={isRecent(s, now)} over={over === s.id} />
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

const SessionRow = memo(function SessionRow({ s, i, projectId, name, started, lit, over, onOver, onResume }: {
  s: SessionSummary; i: number; projectId: string; name: string; started: string; lit: boolean; over: boolean;
  onOver: (id: string | null) => void; onResume?: Spawn;
}) {
  const title = sessionName(s);
  const models = [OTHER_TOOL[s.tool ?? ""], modelNames(s.models, 2)].filter(Boolean).join(", ");
  const branch = [s.gitBranch, s.hasSubagents && "with subagents"].filter(Boolean).join(", ");
  const prompt = s.title && s.firstPrompt !== s.title && s.firstPrompt;
  return (
    // Keyboard focus and mouse hover point to the same page in the index.
    <tr className={cn(i === 0 && "newest", over && "over")} onPointerEnter={() => onOver(s.id)} onPointerLeave={() => onOver(null)}
      onFocus={() => onOver(s.id)} onBlur={() => onOver(null)}>
      <td className="pane"><SessionWindow i={i} lit={lit} first={i === 0} />{lit && <span className="sr-only">Yes</span>}</td>
      <td className="wrap-anywhere">
        {/* Two lines: a long name takes both, under a short one stands how it began. */}
        <div className="two-lines">
          <Link to={sessionHref(s, projectId)} title={prompt ? `${title}\n${prompt}` : title} className={`${WHOLE_ROW} block`}><span className="line-clamp-2">{title}</span></Link>
          {prompt && <div className="truncate max-md:hidden">{prompt}</div>}
        </div>
        <div className="how">{[models, branch].filter(Boolean).join(", ")}</div>
        <div className="md:hidden">{[`${formatNumber(s.messageCount)} messages`, `${formatCompact(tokenTotal(s.tokens))} tokens`, started].join(", ")}</div>
      </td>
      <td className="wide"><div className="truncate" title={models}>{models}</div><div className="truncate" title={branch}>{branch}</div></td>
      <td className="num max-md:hidden">{formatNumber(s.messageCount)}</td>
      <td className="num wide">{formatBytes(s.sizeBytes)}</td>
      <td className="num max-md:hidden">{formatCompact(tokenTotal(s.tokens))}</td>
      <td className={cn("num", !onResume && "max-md:hidden")}>
        <span className="block max-md:hidden">{started}</span>
        {onResume && (
          <button
            type="button"
            className="link again"
            title="Resume this conversation in an in-app agent session"
            aria-label={`Resume ${title}`}
            onClick={() =>
              onResume({
                bin: getSettings().claudeBin || "claude",
                resume: { projectId, sessionId: s.id },
                // Codepoint-safe: a split surrogate breaks the JSON spawn body.
                title: Array.from(s.title || name).slice(0, 48).join(""),
              })
            }
          >
            Resume
          </button>
        )}
      </td>
    </tr>
  );
});
