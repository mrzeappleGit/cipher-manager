// "Jump to" in the dialog of the one field: every page, project, program and file by its name, a few actions, and the answer to a sum.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { api, isSnapshot } from "../api";
import { calc } from "../lib/calc";
import { collecting, dispatch, useContinuity } from "../lib/continuity/client";
import { isQuestion } from "../lib/field";
import { parentOf } from "../lib/format";
import { openJobs } from "../lib/jobs";
import { createMission, useMissionConnection } from "../lib/missions";
import { findScreens, placeOf, PLACES } from "../lib/navigation";
import { openRundown } from "../lib/rundown";
import { getSettings, usePatchrookUrl } from "../lib/settings";
import { openPatchrook, patchrookOrigin } from "../lib/patchrook";
import { notify } from "../lib/toast";
import { useCachedAsync } from "../lib/useAsync";
import { searchSources } from "../lib/useSourceSearch";
import type { FileHit } from "../types";
import { PathLine } from "./ui";

export interface Jump {
  key: string;
  group: string;
  label: string;
  /** Beside it: where it is, or what it is. */
  place?: ReactNode;
  /** Below it. */
  sub?: ReactNode;
  /** The whole path, where `sub` only has room for the folder. */
  title?: string;
  /** What Enter does with it, after "Enter ". Without it Enter opens it. */
  does?: string;
  /** `false`: nothing came of it, and the text is still needed. */
  run: () => unknown;
}

/** A sign says their name and leads there, so an empty field doesn't list them. */
const HIDDEN = new Set(PLACES.filter((p) => p.label === p.pages[0].label).map((p) => p.pages[0].to));

/** What the text finds. Files take the longest, and are only looked up from three letters on. What stays on this PC is not made into a mission either. */
export function useJump(text: string, onPc: boolean) {
  const navigate = useNavigate();
  const patchrookUrl = usePatchrookUrl();
  const projects = useCachedAsync("projects", api.listProjects);
  const apps = useCachedAsync("palette-apps", api.listApps);
  const query = text.trim();
  const history = useContinuity();
  const pause = history?.paused ? false : history && collecting(history) ? true : undefined; // undefined: it is off, or not on this device
  const locked = isSnapshot() || !!useMissionConnection();
  const [files, setFiles] = useState<{ query: string; hits: FileHit[]; failed: boolean }>();
  // Another query's files are gone at once, before the pause below.
  const found = files?.query === query ? files.hits : undefined;

  useEffect(() => {
    if (query.length < 3) return;
    let alive = true;
    const t = setTimeout(async () => {
      const result = await searchSources([{ id: "files", label: "Files", run: () => api.searchFiles(query, 8) }]);
      if (alive) setFiles({ query, hits: result.hits, failed: result.issues.length > 0 });
    }, 180);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [query]);

  const items = useMemo<Jump[]>(() => {
    const q = query.toLowerCase();
    const match = (s: string) => s.toLowerCase().includes(q);
    const answer = calc(query);
    const pages = q ? findScreens(query) : PLACES.flatMap((p) => p.pages).filter((p) => !HIDDEN.has(p.to));
    return [
      ...(answer ? [{
        key: "calc", group: "Answer", label: answer.text, sub: answer.expr, does: `copies ${answer.text}`,
        run: () => {
          navigator.clipboard.writeText(answer.text)
            .then(() => notify.success(`Copied ${answer.text}`))
            .catch(() => notify.error("Couldn't copy to the clipboard"));
        },
      }] : []),
      ...pages.map(({ to, label }) => {
        const place = placeOf(to)?.label;
        return { key: `nav:${to}`, group: "Pages", label, place: place && place !== label && `in ${place}`, run: () => navigate(to) };
      }),
      // The list comes with the latest first.
      ...(projects.data ?? []).filter((p) => match(p.name) || match(p.path)).slice(0, q ? 8 : 3).map((p) => ({
        key: `proj:${p.id}`, group: "Projects", label: p.name, title: p.path,
        ...(q && { place: "project", sub: <PathLine path={parentOf(p.path)} /> }),
        run: () => navigate(`/projects/${encodeURIComponent(p.id)}`),
      })),
      ...[
        { key: "act:rundown", label: "Give me the rundown", does: "gives you the rundown", run: openRundown },
        { key: "act:universal", label: "Universal search", place: <kbd className="max-md:hidden">Ctrl+Alt+Space</kbd>,
          run: () => void api.openSearchWindow().catch((e) => notify.error(`Couldn't open search: ${e}`)) },
        { key: "act:jobs", label: "Show jobs", does: "shows the jobs", run: () => openJobs() },
        ...(patchrookUrl && patchrookOrigin(patchrookUrl) ? [{
          key: "act:patchrook", label: "Open Patchrook dashboard", does: "opens the dashboard in your browser",
          run: () => openPatchrook(patchrookUrl),
        }] : []),
        { key: "act:refresh", label: "Refresh data", does: "reads the data again",
          run: async () => { await api.refresh().catch(() => {}); window.location.reload(); } },
        ...(pause === undefined ? [] : [{
          key: "act:history", label: `${pause ? "Pause" : "Resume"} private history`, does: `${pause ? "pauses" : "resumes"} the private history`,
          run: () => void dispatch({ type: "pause", paused: pause })
            .then(() => notify.success(`Private history ${pause ? "paused" : "resumed"}`))
            .catch(() => notify.error(`Couldn't ${pause ? "pause" : "resume"} the private history. Try again.`)),
        }]),
      ].filter((a) => match(a.label)).map((a) => ({ ...a, group: "Actions" })),
      // Several words can be an objective as well as a question. Never the first choice: it makes something.
      ...(!locked && !onPc && !answer && !query.endsWith("?") && isQuestion(query) ? [{
        key: "act:mission", group: "Actions", label: `Create a mission: ${query}`, does: "creates the mission",
        run: () => {
          try {
            navigate(`/missions/${createMission(query, { cwd: getSettings().workDir }).id}`);
          } catch (e) {
            notify.error(e instanceof Error ? e.message : String(e));
            return false;
          }
        },
      }] : []),
      ...(q ? apps.data ?? [] : []).filter((a) => match(a.name)).slice(0, 6).map((a) => ({
        key: `app:${a.path}`, group: "Programs", label: a.name, place: "program", does: `starts ${a.name}`,
        run: () => void api.openPath(a.path).catch((e) => notify.error(`Couldn't launch ${a.name}: ${e}`)),
      })),
      ...(found ?? []).map((f) => ({
        key: `file:${f.path}`, group: "Files", label: f.name, place: "file", title: f.path, sub: <PathLine path={parentOf(f.path)} />,
        run: () => void api.openPath(f.path).catch((e) => notify.error(`Couldn't open ${f.name}: ${e}`)),
      })),
    ];
  }, [query, locked, onPc, projects.data, apps.data, found, navigate, pause, patchrookUrl]);

  return { items, loading: projects.loading || apps.loading || (query.length >= 3 && !found), failed: !!(projects.error || apps.error || (found && files!.failed)) };
}

/** The rows. The choice and its keys belong to the field, which keeps the focus. */
export function JumpList({ id, items, active, loading, query, onActive, onLeave, onRun }: {
  id: string;
  items: Jump[];
  /** Index into `items`; -1 for none. */
  active: number;
  loading: boolean;
  query: string;
  onActive: (index: number) => void;
  /** The pointer has left the list, and the choice was its own. */
  onLeave: () => void;
  onRun: (index: number) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  // Scrolling and new rows fire pointer events too, although the pointer has not moved.
  const pointer = useRef("");
  const pointed = useRef(-1);

  useEffect(() => { list.current!.scrollTop = 0; }, [query]);
  useEffect(() => {
    if (active === pointed.current) return; // under the pointer the list stays still
    pointed.current = -1;
    document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [id, active, query]);

  return (
    <div
      ref={list}
      id={id}
      role="listbox"
      aria-label="Results"
      aria-busy={loading || undefined}
      hidden={!items.length}
      className="results"
      // A press on a row, or beside one, must not take the focus out of the field.
      onMouseDown={(e) => e.preventDefault()}
      onPointerLeave={() => {
        if (active >= 0 && active === pointed.current) onLeave();
      }}
    >
      {[...new Set(items.map((item) => item.group))].map((group) => (
        <div key={group} role="group" aria-label={group}>
          {items.map((item, i) => item.group === group && (
            <div
              key={item.key}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              title={item.title}
              className="row"
              onPointerMove={(e) => {
                const at = `${e.clientX},${e.clientY}`;
                if (pointer.current === at) return;
                pointer.current = at;
                if (i === active) return;
                pointed.current = i;
                onActive(i);
              }}
              onClick={() => onRun(i)}
            >
              <span>{item.label}</span>
              {item.place && <small>{item.place}</small>}
              {item.sub && <small className="sub">{item.sub}</small>}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
