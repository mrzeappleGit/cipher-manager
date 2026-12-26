import { memo, useDeferredValue, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";
import { Houses } from "../components/City";
import { Page } from "../components/Layout";
import { Announce, Button, Choice, cn, EmptyState, ErrorState, Field, Loading, Menu, Modal, PathLine, Status, type Option } from "../components/ui";
import { boardSize, box, HILL, houseAlone, type House, type Lot } from "../lib/city";
import { useCity } from "../lib/cityData";
import { formatBytes, formatCompact, formatRelative } from "../lib/format";
import { isPhone, useWindowSize } from "../lib/frame";
import { getSettings, setSettings, useSettings } from "../lib/settings";
import { withToast } from "../lib/toast";
import { tokenTotal, type ProjectSummary } from "../types";
import { FolderPath, GroupTable, modelNames, WHOLE_ROW } from "./ProjectParts";

type SortKey = "recent" | "tokens" | "size" | "sessions" | "name";

const SORTS: Option<SortKey>[] = [
  { value: "recent", label: "Recent" },
  { value: "tokens", label: "Tokens" },
  { value: "size", label: "Size" },
  { value: "sessions", label: "Sessions" },
  { value: "name", label: "Name" },
];

const LAYOUTS: Option<"list" | "grid">[] = [
  { value: "list", label: "List", title: "List" },
  { value: "grid", label: "Grid", title: "Grid" },
];

function sortProjects(list: ProjectSummary[], key: SortKey): ProjectSummary[] {
  const arr = [...list];
  switch (key) {
    case "tokens":
      return arr.sort((a, b) => tokenTotal(b.tokens) - tokenTotal(a.tokens));
    case "size":
      return arr.sort((a, b) => b.sizeBytes - a.sizeBytes);
    case "sessions":
      return arr.sort((a, b) => b.sessionCount - a.sessionCount);
    case "name":
      return arr.sort((a, b) => a.name.localeCompare(b.name));
    case "recent":
    default:
      return arr.sort((a, b) => (b.lastActivity ?? "").localeCompare(a.lastActivity ?? ""));
  }
}

const LAST_PARENT_KEY = "cipher-manager.lastProjectParent";

type Row = { p: ProjectSummary; lot: Lot };

export default function Projects() {
  const { projects: data, lots, behind, error, loading, reload } = useCity();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("recent");
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);
  const { projectsLayout: layout, actingMode, projectGroups } = useSettings();
  const phone = isPhone(useWindowSize());
  // Typing goes on while the list below catches up.
  const wanted = useDeferredValue(query);

  const rows = useMemo(() => {
    const lot = new Map(lots.map((l) => [l.id, l]));
    // Projects that are in no lot are quiet: nothing recent, nothing that waits, nothing running.
    return new Map((data ?? []).map((p): [string, Row] => [p.id, { p, lot: lot.get(p.id) ?? { id: p.id, name: p.name, all: p.sessionCount, lit: 0, needs: 0, running: false } }]));
  }, [data, lots]);

  const filtered = useMemo(() => {
    if (!data) return [];
    const q = wanted.trim().toLowerCase();
    const matched = q
      ? data.filter(
          (p) => p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q)
            || (projectGroups[p.id] ?? "").toLowerCase().includes(q)
        )
      : data;
    return sortProjects(matched, sort);
  }, [data, wanted, sort, projectGroups]);

  const groups = new Map<string, Row[]>();
  for (const p of filtered) {
    const name = projectGroups[p.id] ?? "";
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(rows.get(p.id)!);
  }
  const most = Math.max(1, ...(data ?? []).map((p) => p.sessionCount));
  const about = `${data?.length ? `${data.length} project` : "Project"} ${data?.length === 1 ? "folder" : "folders"} across Claude, Codex and Antigravity`;
  const setLayout = (projectsLayout: "list" | "grid") => setSettings({ projectsLayout });
  const filter = (
    <input
      className="field min-w-0 flex-1 md:max-w-md"
      aria-label="Filter projects"
      placeholder={phone ? "Filter projects" : "Filter projects by name, path or group…"}
      value={query}
      onChange={(e) => setQuery(e.target.value)}
    />
  );

  return (
    <Page
      title="Projects"
      subtitle={phone ? undefined : about}
      actions={phone ? undefined : (
        <>
          <Button onClick={() => setGroupOpen(true)} disabled={!loading && !data?.length}>Group items</Button>
          {actingMode && (
            <Button onClick={() => setNewProjectOpen(true)} title="Create a folder and open a Claude Code conversation in it">New project</Button>
          )}
        </>
      )}
    >
      {loading && !data ? (
        <Loading label="Loading projects…" />
      ) : error && !data ? (
        <ErrorState message={error} onRetry={reload} />
      ) : !data?.length ? (
        <EmptyState title="No projects yet." hint="A folder shows up here after its first conversation with Claude Code, Codex or Antigravity.">
          {actingMode && <Button onClick={() => setNewProjectOpen(true)}>New project</Button>}
        </EmptyState>
      ) : (
        <>
          {phone ? (
            <>
              <PhoneStreet rows={rows} lots={lots} behind={behind} most={most} />
              <div className="mb-1 flex items-center gap-2.5">
                {filter}
                <Menu title="Sort, layout and groups" label="View" className="px-4">
                  <p className="px-2.5 pt-1.5 text-muted">Sort by</p>
                  {SORTS.map((o) => <button key={o.value} type="button" aria-pressed={sort === o.value} onClick={() => setSort(o.value)}>{o.label}</button>)}
                  <hr />
                  <p className="px-2.5 pt-1.5 text-muted">Layout</p>
                  {LAYOUTS.map((o) => <button key={o.value} type="button" title={o.title} aria-pressed={layout === o.value} onClick={() => setLayout(o.value)}>{o.label}</button>)}
                  <hr />
                  <button type="button" onClick={() => setGroupOpen(true)}>Group items</button>
                  {actingMode && <button type="button" onClick={() => setNewProjectOpen(true)}>New project</button>}
                </Menu>
              </div>
            </>
          ) : (
            <div className="mb-5 flex flex-wrap items-center gap-x-8 gap-y-2">
              {filter}
              <div className="flex items-center gap-x-4">
                <span className="text-muted">Sort by</span>
                <Choice label="Sort by" options={SORTS} value={sort} onChange={setSort} />
              </div>
              <Choice label="Layout" options={LAYOUTS} value={layout} onChange={setLayout} className="ml-auto" />
            </div>
          )}

          <Announce>{wanted.trim() && (filtered.length ? `${filtered.length === 1 ? "1 project matches" : `${filtered.length} projects match`}` : "No matching projects")}</Announce>
          {filtered.length === 0 ? (
            <EmptyState title="No matching projects." hint="Try a different filter.">
              <Button onClick={() => setQuery("")}>Clear filter</Button>
            </EmptyState>
          ) : (
            <div className="project-list space-y-8 max-md:space-y-4">
              {[...groups].sort(([a], [b]) => (!a ? 1 : !b ? -1 : a.localeCompare(b))).map(([name, items]) => (
                <details key={name} open>
                  {/* Without groups there is nothing to tell apart. */}
                  <summary className={cn("relative z-1 mb-1.5 border-b border-outline pb-1.5 font-semibold max-md:pt-3", phone && groups.size === 1 && !name && "sr-only")}>
                    {name || "Ungrouped"} <span className="font-normal text-muted">{items.length}</span>
                  </summary>
                  {layout === "grid" ? <ProjectGrid items={items} most={most} k={phone ? 0.36 : 0.6} /> : <ProjectTable items={items} />}
                </details>
              ))}
            </div>
          )}
          {phone && <p className="pt-5 text-sm text-muted">{about}</p>}
        </>
      )}

      <NewProjectDialog open={newProjectOpen} onClose={() => setNewProjectOpen(false)} />
      {groupOpen && <GroupDialog projects={data ?? []} onClose={() => setGroupOpen(false)} />}
    </Page>
  );
}

const recently = (n: number) => `${n} ${n === 1 ? "session" : "sessions"} in the last 7 days`;
const Needs = ({ n }: { n: number }) => (n ? <b className="needs" title={`${n} ${n === 1 ? "needs" : "need"} you`}>{n}<span className="sr-only"> {n === 1 ? "needs" : "need"} you</span></b> : null);
/** The middle of the picture on the phone: from its left edge to the street, in pixels. */
const STREET_AT = 374;

/** The project that needs the user most in the middle of its street, in cyan. A neighbour that is touched takes its place. */
function PhoneStreet({ rows, lots, behind, most }: { rows: Map<string, Row>; lots: readonly Lot[]; behind: number; most: number }) {
  const { width } = useWindowSize();
  const [picked, setPicked] = useState<string>();
  const name = useRef<HTMLHeadingElement>(null);
  const street = useMemo(() => {
    const last = (l: Lot) => rows.get(l.id)?.p.lastActivity ?? "";
    const ranked = [...lots].sort((a, b) => b.needs - a.needs || Number(b.running) - Number(a.running) || last(b).localeCompare(last(a)));
    const side = (from: number) => ranked.filter((_, i) => i && i % 2 === from);
    return { first: ranked[0], order: [...side(0).reverse(), ranked[0], ...side(1)] };
  }, [lots, rows]);
  const lot = street.order.find((l) => l.id === picked) ?? street.first;
  const { p } = rows.get(lot.id)!;
  const k = 0.79;
  const houses = useMemo(() => {
    const at = street.order.indexOf(lot);
    const one = (l: Lot): House => houseAlone(l, most, 1);
    const middle = one(lot);
    const from = Math.round(width / k / 2 - middle.w / 2);
    // No antenna behind its board.
    const all: House[] = [{ ...middle, x: from, kit: "" }];
    for (let x = from + middle.w, i = at + 1; x * k < width && i < street.order.length; i++) { const h = one(street.order[i]); all.push({ ...h, x }); x += h.w; }
    for (let x = from, i = at - 1; x > 0 && i >= 0; i--) { const h = one(street.order[i]); x -= h.w; all.push({ ...h, x }); }
    return all;
  }, [street, lot, most, width]);

  const roofOf = (h: House) => STREET_AT - (h.h + HILL) * k;
  const [middle, ...others] = houses;
  const size = boardSize(middle.name, middle.needs, 130);
  const own = { ...size, x: Math.round((width - size.w) / 2), y: Math.max(4, Math.round(roofOf(middle) - 12 - size.h)) };
  // The others have theirs where they can be seen, beside the one in the middle.
  const boards = others.flatMap((h) => {
    const fit = (a: number, b: number) => {
      const s = boardSize(h.name, h.needs, b - a - 21 - (h.needs ? 26 : 0));
      return { ...s, room: b - a, house: h, x: Math.round((a + b - s.w) / 2), y: Math.max(4, Math.round(roofOf(h) - 12 - s.h)) };
    };
    const [a, b] = [Math.max(4, h.x * k), Math.min(width - 4, (h.x + h.w) * k)];
    let board = fit(a, b);
    if (board.y < own.y + own.h + 4 && board.y + board.h > own.y - 4) board = h.x > middle.x ? fit(Math.max(a, own.x + own.w + 6), b) : fit(a, Math.min(b, own.x - 6));
    return board.room < 62 ? [] : [board];
  });
  const pick = (id: string) => {
    if (id === lot.id) return;
    setPicked(id);
    requestAnimationFrame(() => { name.current?.focus({ preventScroll: true }); });
  };
  const poles = (b: { x: number; y: number; w: number; h: number }, roof: number) => (b.y + b.h < roof ? [0.33, 0.67].map((t) => `M${Math.round(b.x + b.w * t)} ${b.y + b.h}V${roof}`).join("") : "");
  return (
    <section aria-label="Projects at a glance" className="phone-street">
      <div className="picture" style={{ height: STREET_AT + 1 }}>
        <svg className="city" width={width} height={STREET_AT + 1} aria-hidden="true">
          <g transform={`translate(0 ${STREET_AT}) scale(${k})`}>
            <Houses street={{ width: width / k, houses, sign: null, dropped: [] }} behind={Math.min(behind, 8)} chosen={lot.id} onPick={pick} />
            <path className="chosen" transform={`translate(${middle.x} ${-HILL})`} d={middle.roof} />
          </g>
          <path className="poles" d={boards.map((b) => poles(b, roofOf(b.house))).join("")} />
          <path className="poles own" d={poles(own, roofOf(middle))} />
          <path className="ground" d={`M0 ${STREET_AT}H${width}`} />
        </svg>
        <div className="board own" aria-hidden="true" style={{ left: own.x, top: own.y, width: own.w, height: own.h }}>
          {own.lines.map((l, i) => <span key={i}>{l}</span>)}
          {lot.needs > 0 && <b className="needs">{lot.needs}</b>}
        </div>
        {boards.map((b) => (
          <button key={b.house.id} type="button" className="board" aria-label={`Show ${b.house.name}`} onClick={() => pick(b.house.id)} style={{ left: b.x, top: b.y, width: b.w, height: b.h }}>
            {b.lines.map((l, i) => <span key={i}>{l}</span>)}
            {b.house.needs > 0 && <b className="needs">{b.house.needs}</b>}
          </button>
        ))}
      </div>
      <p className="text-xs text-muted">A lit window is one session of the last 7 days.</p>
      <div className="flex items-start gap-2">
        <h2 ref={name} tabIndex={-1} title={p.path} className={cn(p.name.length > 24 && "long")}>{p.name}</h2>
        <ProjectMenu p={p} />
      </div>
      <div className="what">
        <p>
          {p.sessionCount} {p.sessionCount === 1 ? "session" : "sessions"}{lot.needs > 0 ? <>, <b className="needs">{lot.needs}</b> {lot.needs === 1 ? "needs you" : "need you"}</> : lot.running && ", running"}
          <br />
          {lot.lit ? `${lot.lit} in the last 7 days` : `last used ${formatRelative(p.lastActivity)}`}
          {!p.pathExists && <><br /><Status tone="warn">folder missing</Status></>}
        </p>
        <Link to={`/projects/${p.id}`} className="btn btn-main">Open project</Link>
      </div>
    </section>
  );
}

/** Its sessions of the last 7 days as lit windows: up to ten in a row, more of them smaller in two. The number always tells. */
const LitWindows = memo(function LitWindows({ n }: { n: number }) {
  const [w, h, step, per] = n > 10 ? [4, 5, 6, 13] : [7, 10, 9, 10];
  const shown = Math.min(n, n > 10 ? 2 * per : per);
  return (
    <span className="flex items-center justify-end gap-2.5">
      <svg className="city lit-windows" width={Math.min(shown, per) * step} height="12" aria-hidden="true">
        <path className="lit" d={Array.from({ length: shown }, (_, i) => box((i % per) * step, (n > 10 ? 0 : 1) + Math.floor(i / per) * 7, w, h)).join("")} />
      </svg>
      <span className={cn("min-w-5", n ? "text-text" : "text-faint")}>{n}</span>
    </span>
  );
});

const ProjectTable = memo(function ProjectTable({ items }: { items: Row[] }) {
  return (
    <GroupTable
      heads={
        <>
          <th><span className="sr-only">Project</span></th>
          <th className="w-44 max-xl:hidden">Models</th>
          <th className="num w-20">Sessions</th>
          <th className="num w-36">Last 7 days</th>
          <th className="num w-24 max-lg:hidden">Messages</th>
          <th className="num w-20">Size</th>
          <th className="num w-20">Tokens</th>
          <th className="num w-28">Last used</th>
          <th className="w-14"><span className="sr-only">Actions</span></th>
        </>
      }
    >
      {items.map(({ p, lot }) => (
        <tr key={p.id} className="relative">
          <td className="wrap-anywhere">
            <div className="flex items-center gap-2.5"><ProjectLink p={p} /><Marks lot={lot} className="max-md:hidden" /></div>
            <Folder p={p} onPhone={[lot.lit ? recently(lot.lit) : `last used ${formatRelative(p.lastActivity)}`, `${formatCompact(tokenTotal(p.tokens))} tokens`].join(", ")} />
          </td>
          <td className="text-muted max-xl:hidden">{modelNames(p.models, 2)}</td>
          <td className="num max-md:hidden">{p.sessionCount}</td>
          <td className="num max-md:hidden"><LitWindows n={lot.lit} /></td>
          <td className="num max-lg:hidden">{formatCompact(p.messageCount)}</td>
          <td className="num max-md:hidden">{formatBytes(p.sizeBytes)}</td>
          <td className="num max-md:hidden">{formatCompact(tokenTotal(p.tokens))}</td>
          <td className="num max-md:hidden">{formatRelative(p.lastActivity)}</td>
          <td className="relative w-14 max-md:w-24 md:align-top!">
            <div className="flex items-center justify-end gap-1 md:-my-1"><Marks lot={lot} className="md:hidden" /><ProjectMenu p={p} /></div>
          </td>
        </tr>
      ))}
    </GroupTable>
  );
});

/** What is going on in a project: how much waits for the user, and whether a job runs. */
const Marks = ({ lot, className }: { lot: Lot; className?: string }) => (lot.needs || lot.running ? (
  <span className={cn("flex flex-none items-center gap-2.5 text-sm text-muted", className)}>{lot.running && "running"}<Needs n={lot.needs} /></span>
) : null);

/** Every project with its own building, all at one scale: the taller one has more sessions. `k` is that scale. */
const ProjectGrid = memo(function ProjectGrid({ items, most, k }: { items: Row[]; most: number; k: number }) {
  return (
    <ul className="house-grid">
      {items.map(({ p, lot }) => {
        const h = houseAlone(lot, most, 1);
        const [w, high] = [h.w * k, (h.h + HILL) * k];
        return (
          <li key={p.id}>
            <svg className="city" width={w} height={high} aria-hidden="true" style={{ "--top": `${lot.running ? 72 : 40}px` } as CSSProperties}>
              <g transform={`translate(0 ${high}) scale(${k})`}><Houses street={{ width: h.w, houses: [h], sign: null, dropped: [] }} behind={0} /></g>
            </svg>
            <div>
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1 wrap-anywhere"><ProjectLink p={p} /></div>
                <div className="relative -my-1 flex items-center gap-1 max-md:-my-2.5 max-md:flex-col-reverse"><Marks lot={lot} /><ProjectMenu p={p} /></div>
              </div>
              <Folder p={p} />
              <p>{p.sessionCount} {p.sessionCount === 1 ? "session" : "sessions"}, <span className={lot.lit ? "text-text" : undefined}>{lot.lit} in the last 7 days</span></p>
              <p>{formatCompact(tokenTotal(p.tokens))} tokens, {formatBytes(p.sizeBytes)}</p>
              <p>{[formatRelative(p.lastActivity), modelNames(p.models, 2)].filter(Boolean).join(", ")}</p>
            </div>
          </li>
        );
      })}
    </ul>
  );
});

function ProjectLink({ p }: { p: ProjectSummary }) {
  return (
    <Link
      to={`/projects/${p.id}`}
      title={p.pathExists ? p.path : `${p.path}\nProject folder no longer exists on disk`}
      className={WHOLE_ROW}
    >
      {p.name}
    </Link>
  );
}

/** The folder under a project's name. */
function Folder({ p, onPhone }: { p: ProjectSummary; onPhone?: string }) {
  return (
    <div className="flex min-w-0 gap-3 text-muted">
      {!p.pathExists && <Status tone="warn" className="flex-none">folder missing</Status>}
      <PathLine path={p.path} className={onPhone && "max-md:hidden"} />
      {onPhone && <span className="md:hidden">{onPhone}</span>}
    </div>
  );
}

/** What can be done with a project besides opening it. */
function ProjectMenu({ p }: { p: ProjectSummary }) {
  const navigate = useNavigate();
  const { actingMode, projectGroups } = useSettings();
  return (
    <Menu title={`More for ${p.name}`}>
      <button type="button" disabled={!p.pathExists} onClick={() => withToast(api.openPath(p.path), { error: "Couldn't open folder" })}>
        Open folder
      </button>
      <button type="button" disabled={!p.pathExists} onClick={() => withToast(api.openInEditor(p.path), { error: "Couldn't open editor" })}>
        Open in editor (VS Code)
      </button>
      <button
        type="button"
        disabled={!p.pathExists}
        onClick={() => withToast(api.openTerminal(p.path, getSettings().claudeBin || "claude"), { error: "Couldn't open terminal" })}
      >
        Open Claude Code in this folder
      </button>
      {actingMode && (
        <button
          type="button"
          title="A fresh Claude Code conversation here, in the app"
          disabled={!p.pathExists}
          onClick={async () => {
            const r = await withToast(
              api.agentSpawn({ bin: getSettings().claudeBin || "claude", cwd: p.path, title: p.name }),
              { error: "Couldn't start agent session" }
            );
            if (r) navigate(`/agents?attach=${r.id}`);
          }}
        >
          New chat
        </button>
      )}
      {p.gitUrl && (
        <button type="button" title={p.gitUrl} onClick={() => withToast(api.openUrl(p.gitUrl!), { error: "Couldn't open URL" })}>
          Open on GitHub
        </button>
      )}
      <hr />
      <label className="block px-2.5 pb-2 pt-1">
        <span className="mb-1 block text-muted">Move to group</span>
        <select
          className="field"
          aria-label={`Group for ${p.name}`}
          value={projectGroups[p.id] ?? ""}
          onChange={(e) => {
            const next = { ...getSettings().projectGroups };
            if (e.target.value) next[p.id] = e.target.value;
            else delete next[p.id];
            setSettings({ projectGroups: next });
          }}
        >
          <option value="">Ungrouped</option>
          {[...new Set(Object.values(projectGroups))].sort().map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
    </Menu>
  );
}

function GroupDialog({ projects, onClose }: { projects: ProjectSummary[]; onClose: () => void }) {
  const { projectGroups } = useSettings();
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const names = [...new Set(Object.values(projectGroups))].sort();
  function save() {
    const group = names.find((n) => n.toLowerCase() === name.trim().toLowerCase()) ?? name.trim();
    if (!group || !selected.length) return;
    const next = { ...getSettings().projectGroups };
    for (const id of selected) next[id] = group;
    setSettings({ projectGroups: next });
    onClose();
  }
  return (
    <Modal
      open
      title="Group project items"
      unsaved={!!name.trim() || selected.length > 0}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!name.trim() || !selected.length} onClick={save}>Save group</Button>
        </>
      }
    >
      <Field label="Group name">
        <input
          autoFocus
          className="field"
          list="project-group-names"
          placeholder="Choose an existing group or type a new name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <datalist id="project-group-names">{names.map((n) => <option key={n} value={n} />)}</datalist>
      <p className="mb-2 mt-4 text-muted">Select folders to move into this group. Their sessions stay with them.</p>
      {projects.map((p) => (
        <label key={p.id} className="row items-start py-1.5">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={selected.includes(p.id)}
            onChange={(e) => setSelected(e.target.checked ? [...selected, p.id] : selected.filter((id) => id !== p.id))}
          />
          <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] gap-x-3 wrap-anywhere">
            <span>{p.name}</span>
            <span className="col-span-2 row-start-2 text-muted"><FolderPath path={p.path} /></span>
            {projectGroups[p.id] && <span className="col-start-2 row-start-1 text-muted"><span className="sr-only">Group: </span>{projectGroups[p.id]}</span>}
          </span>
        </label>
      ))}
    </Modal>
  );
}

function NewProjectDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [parent, setParent] = useState(() => localStorage.getItem(LAST_PARENT_KEY) ?? "");
  const [busy, setBusy] = useState(false);

  const nameOk =
    name.trim().length > 0 && !/[\\/:]/.test(name.trim()) && !/^\.+$/.test(name.trim());
  // ponytail: plain text path + drive-letter check, no folder picker — native
  // dialog via Tauri is the upgrade path but breaks on phone anyway.
  const parentOk = /^[A-Za-z]:[\\/]/.test(parent.trim());

  async function create() {
    const cwd = parent.trim().replace(/[\\/]+$/, "") + "\\" + name.trim();
    setBusy(true);
    try {
      const r = await withToast(
        api.agentSpawn({
          bin: getSettings().claudeBin || "claude",
          cwd,
          createCwd: true,
          title: name.trim(),
        }),
        { error: "Couldn't create project" }
      );
      if (r) {
        localStorage.setItem(LAST_PARENT_KEY, parent.trim());
        onClose();
        navigate(`/agents?attach=${r.id}`);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title="New project"
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={create} disabled={!nameOk || !parentOk || busy}>
            {busy ? "Starting…" : "Create & open chat"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Project name" hint={name.trim() && !nameOk && <Status tone="warn">Name can't contain \ / or : characters.</Status>}>
          <input autoFocus className="field" placeholder="my-new-thing" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Parent folder" hint={parent.trim() && !parentOk && <Status tone="warn">Must be an absolute Windows path (e.g. C:\dev).</Status>}>
          <input className="field" placeholder="C:\Projects" value={parent} onChange={(e) => setParent(e.target.value)} />
        </Field>
        <p className="text-muted">
          The folder is created and a Claude Code conversation opens inside it. The project appears in this list after the
          first conversation writes a transcript.
        </p>
      </div>
    </Modal>
  );
}
