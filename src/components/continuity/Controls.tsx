import { useEffect, useId, useRef, useState, type ComponentPropsWithRef, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { liveDeckAt, useDeckData } from "../DeckReminders";
import { Part, Setting, SwitchSetting } from "../SettingRows";
import { Button, ErrorState, Loading, Notice, PathLine, settleFocus, Status, type Tone } from "../ui";
import { Knowledge } from "./Knowledge";
import { sourceTitle, When } from "./parts";
import {
  collecting, continuity, dispatch, MissionProjection, projectContext,
  useContinuity, useContinuityNotice, type Control, type Snapshot, type Source as SourceState,
} from "../../lib/continuity/client";
import { useMissionConnection, useMissions, type Mission } from "../../lib/missions";
import type { DeckDashboard } from "../../types";
import { useSettings } from "../../lib/settings";
import { notify } from "../../lib/toast";

const REMEMBER = "cipher-remember-here";
const POLL = 30_000;

// Mounted once by MainApp after settings and mission hydration. Unmount
// subscriptions and discard pending projections on every policy change.
export function ContinuityRunner() {
  const s = useContinuity();
  const active = !!s && collecting(s);
  useEffect(() => {
    if (active) return;
    if (!s) void continuity.read();
    // Retry startup errors, and enforce retention even during a long pause.
    const timer = window.setInterval(() => void continuity.read(), !s || s.grants?.length ? POLL : 3_600_000);
    return () => window.clearInterval(timer);
  }, [active, s]);
  if (!s || !active) return null;
  const missions = s.sources.missions?.enabled;
  return s.sources.calendar?.enabled || s.sources.tasks?.enabled
    ? <WithDeck key={s.policyRevision} missions={missions} />
    : <WithOptionalMissions key={s.policyRevision} missions={missions} deck={null} />;
}

function WithDeck({ missions }: { missions: boolean }) {
  const { data, error, loading } = useDeckData();
  return <WithOptionalMissions missions={missions} deck={error || loading ? null : data} />;
}

function WithOptionalMissions({ deck, missions }: { deck: DeckDashboard | null; missions: boolean }) {
  return missions ? <WithMissions deck={deck} /> : <Poll deck={deck} missions={null} />;
}

function WithMissions({ deck }: { deck: DeckDashboard | null }) {
  const missions = useMissions();
  const error = useMissionConnection();
  return <Poll deck={deck} missions={error ? null : missions} />;
}

function Poll({ deck, missions }: { deck: DeckDashboard | null; missions: Mission[] | null }) {
  const { hiddenTags } = useSettings();
  const sources = useContinuity()?.sources;
  const foreground = sources?.foreground?.enabled || sources?.browser?.enabled;
  const history = useRef(new MissionProjection());
  useEffect(() => {
    if (!missions) history.current = new MissionProjection();
    const items = missions ? history.current.update(missions) : null;
    const check = (remember = false, foregroundOnly = false) => void continuity.refresh(
      state => projectContext(state, deck, deck ? liveDeckAt(deck) : undefined, items, Date.now(), hiddenTags), remember, foregroundOnly,
    );
    const save = () => check(true);
    check();
    let tick = 0;
    const timer = window.setInterval(() => check(false, !!foreground && ++tick % 6 !== 0), foreground ? 5000 : POLL);
    window.addEventListener(REMEMBER, save);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(REMEMBER, save);
    };
  }, [deck, missions, foreground, hiddenTags]);
  return null;
}

/** `focus` is for what goes away when it works: the id of what gets the focus then. */
function change(control: Control, focus?: string) {
  const from = document.activeElement;
  // The local store surfaces a redacted error in Settings and the status bar.
  void dispatch(control).then(() => focus && settleFocus(document.getElementById(focus), from)).catch(() => {});
}

/** Every change in Settings makes all sources stale until the check a second later. Only after a while is that trouble. */
const overdue = (x: SourceState) => x.status === "stale" && Date.now() - (x.lastAt ?? Date.now()) >= 600_000;
const needsLook = (x: SourceState) => x.enabled && (overdue(x) || !["fresh", "waiting", "stale"].includes(x.status));

function statusLabel(s: Snapshot | null, error: string) {
  if (!s) return error ? "Unavailable" : "Loading";
  if (s.paused) return "Paused";
  if (!collecting(s)) return "Off";
  if (error || Object.values(s.sources).some(needsLook)) return "Check sources";
  return "Collecting";
}

const HEAD: Record<string, string | undefined> = {
  Unavailable: "Continuity unavailable", Paused: "Continuity paused", "Check sources": "Check continuity sources",
};

/** In the head of every page, while the private history is paused or needs a look. As long as it is simply on or off, Settings says so. */
export function ContinuityStatus() {
  const s = useContinuity();
  const error = useContinuityNotice();
  const label = statusLabel(s, error);
  if (!HEAD[label]) return null;
  return (
    <span className="flex items-center gap-3">
      <Link to="/settings?tab=general" title={error || "Workspace continuity keeps a private history of your work on this PC. Change it in Settings."} className="row-link">
        <Status tone={label === "Check sources" || label === "Unavailable" ? "warn" : undefined} className="!text-inherit">{HEAD[label]}</Status>
      </Link>
      {s?.paused && (
        <button type="button" className="link" aria-label="Resume continuity"
          onClick={() => void dispatch({ type: "pause", paused: false }).catch(() => notify.error("Couldn't resume continuity. Try again."))}>
          Resume
        </button>
      )}
    </span>
  );
}

export function ContinuityControls() {
  const s = useContinuity();
  const error = useContinuityNotice();
  return (
    <>
      {!s && <Part bare title="Workspace continuity" right={error ? <ErrorState message={error} onRetry={() => void continuity.read()} /> : <Loading label="Loading your private history…" />} />}
      {/* The group is long, and what failed can be far down in it: the message stays in view. */}
      {s && error && <Notice tone="bad" className="sticky top-0 z-10 !mb-0 border-b border-outline bg-surface-1 px-3 py-2">{error}</Notice>}
      {s && <Settings state={s} error={error} />}
    </>
  );
}

// Where the focus goes for what has to be chosen first, and when a line is taken out of a list.
const at = (what: string) => `continuity-${what}`;

function show(id: string) {
  const target = document.getElementById(id);
  target?.scrollIntoView({ block: "center" });
  target?.focus({ preventScroll: true });
}

function Settings({ state: s, error }: { state: Snapshot; error: string }) {
  const enabled = collecting(s);
  const on = Object.values(s.sources).filter((x) => x.enabled);
  const needy = Object.keys(READS).filter((id) => s.sources[id] && needsLook(s.sources[id]));
  const late = !!error && on.some((x) => x.status === "stale");
  return (
    <>
      <Part
        title="Workspace continuity"
        about={
          <>
            <p>Keeps a private history of your work on this PC, so you can pick up where you left off. What you do while it is paused stays out of it.</p>
            {Object.entries(s.sources).some(([id, x]) => importable(id, x)) && (
              <p className="mt-2">The first time you turn a source on, it starts from now or brings in up to seven days. Choose that beside its switch first.</p>
            )}
          </>
        }
        sign={<><h3>Sources</h3><p>Lit means on,<br />press to change</p></>}
        right={
          <>
            <p role="status" className="basis-full text-lg font-semibold text-text">
              {s.paused ? "Paused"
                : !enabled ? "Off, no source is on"
                : needy.length ? `On, but ${needy.length === 1 ? "one source needs" : `${needy.length} sources need`} a look`
                : late ? "On, but not up to date" : "On"}
            </p>
            {enabled && !s.paused && needy.length > 0 && (
              <ul aria-label="Sources that need a look" className="-mt-1.5 flex basis-full flex-wrap gap-x-4 gap-y-1">
                {needy.map((id) => <li key={id}><button type="button" className="link min-w-6" title={`Show ${sourceTitle(id)}`} onClick={() => show(at(`${id}-state`))}>{sourceTitle(id)}</button></li>)}
              </ul>
            )}
            <Button disabled={!enabled && !s.paused} onClick={() => change({ type: "pause", paused: !s.paused })}>
              {s.paused ? "Resume collection" : "Pause all"}
            </Button>
            <Button disabled={!enabled} onClick={() => window.dispatchEvent(new Event(REMEMBER))}>Remember where I am</Button>
            <div role="status" className="flex empty:absolute">{s.refreshedFor === "remember" && <Status tone="ok">Checked every source that is on</Status>}</div>
          </>
        }
        note="“Remember where I am” checks every source and notes where you left off."
      >
        {Object.keys(READS).filter((id) => !id.startsWith("vision-")).map((id) => <Source key={id} id={id} state={s} error={error} />)}
      </Part>

      <Places state={s} />

      <Part wide title="What is kept">
        <Retention days={s.retentionDays} />
        {!s.paused && (
          <Setting label="Kept until you forget it" help="Decisions, preferences and solutions that you confirmed.">
            <Knowledge />
          </Setting>
        )}
        <Excluded state={s} />
      </Part>

      <Part
        title="Highlights and screenshots"
        about="Both are optional and work on this PC. For screenshots, Windows reads the window of a linked file while it is in front, at most once a minute."
        note="Pictures and raw text are thrown away. Only short hints such as “Timeline visible” are kept, with their source."
      >
        <SwitchSetting
          label="Local highlights in private questions"
          help="Ollama picks one or two quotes for your answer. You review up to six excerpts before each use, and the question stays in Cipher."
          note="Needs llama3.2:3b already installed in Ollama on this PC, with cloud features off. If the model can't be verified, you still see the evidence."
          checked={!!s.localSummaries}
          disabled={s.paused && !s.localSummaries}
          onChange={(enabled) => change({ type: "localSummaries", enabled })}
        />
        {Object.keys(READS).filter((id) => id.startsWith("vision-")).map((id) => <Source key={id} id={id} state={s} error={error} />)}
      </Part>

      <Forget state={s} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

/** What each source reads, in the order they are listed. */
const READS: Record<string, string> = {
  claude: "Your prompts and the final answers, as short excerpts.",
  codex: "Your prompts and the final answers, as short excerpts.",
  antigravity: "Your prompts, as short excerpts. The answers are not read.",
  files: "Which files you save in the project folders, and when. Never what is in them.",
  git: "The latest commit of the branch that is checked out in each project folder.",
  missions: "Goals, next steps and results of missions that belong to a project.",
  tasks: "Your tasks as they are right now. They are never kept.",
  calendar: "Your events as they are right now. They are never kept.",
  foreground: "Which linked file is in front in Blender, Premiere Pro or After Effects. Takes no pictures.",
  meetings: "Dated Markdown notes about meetings, in the folders you link.",
  notes: "Dated Markdown notes, in the folders you link.",
  browser: "Which approved site is in front, and when. Private windows and your browsing history are left out.",
  "vision-blender": "What the window of a linked .blend file shows, as a short hint.",
  "vision-premiere": "What the window of a linked .prproj file shows, as a short hint.",
  "vision-afterfx": "What the window of a linked .aep file shows, as a short hint.",
};

/** Said under a source that couldn't read everything. */
const CHECK: Record<string, string> = {
  files: "Check that every project folder is still there.",
  git: "Check that every project folder is still there and has a Git repository.",
  meetings: "Check that the linked folder is still there.",
  notes: "Check that the linked folder is still there.",
};

const EXTENSION: Record<string, string> = { "vision-blender": ".blend", "vision-premiere": ".prproj", "vision-afterfx": ".aep" };

/** Whether the days before now can still be brought in: once, and never what is only shown as it is now. */
const importable = (id: string, x: SourceState) => x.canImport && x.canInspect === undefined && id !== "tasks" && id !== "calendar";

/** What a source can't be turned on without: the words, and the control that puts it right. */
function missing(s: Snapshot, id: string): [text: string, control: string] | null {
  const ready =
    id === "files" || id === "git" ? s.roots.length > 0
    : id === "browser" ? Object.keys(s.domains ?? {}).length > 0
    : id in EXTENSION ? s.links?.some((l) => l.source === "foreground" && l.path.toLowerCase().endsWith(EXTENSION[id]))
    : !(id in LINKS) || s.links?.some((l) => l.source === id);
  if (ready) return null;
  if (!s.roots.length) return ["Choose a project folder first", at("folder")];
  return id === "browser" ? ["Link a domain first", at(id)] : id in EXTENSION ? [`Link a ${EXTENSION[id]} file first`, at("foreground")] : [LINKS[id].first, at(id)];
}

function Source({ id, state: s, error }: { id: string; state: Snapshot; error: string }) {
  const [days, setDays] = useState(0);
  const info = s.sources[id];
  if (!info) return null;
  const name = sourceTitle(id);
  const visual = info.canInspect !== undefined;
  const notes = id === "meetings" || id === "notes";
  // For screenshots the backend decides, this only finds the words for its no.
  const first = visual && (info.enabled || info.canInspect) ? null : missing(s, id);
  const active = info.enabled && !s.paused;
  const preview = s.noteReview?.source === id ? s.noteReview : undefined;
  // Nothing is read from these until the user has looked.
  const held = notes && active && (info.needsReview || (info.status === "gap" && info.reviewLinkedFiles));
  // No button while a change here is still settling.
  const settling = info.status === "stale" && !info.needsReview && !error && !overdue(info);
  const review = active && !visual && id !== "browser" && !settling && (preview || info.needsReview || info.status !== "fresh");
  const trouble = info.status === "disconnected" || (info.status === "gap" && !held);
  const advice = trouble && !(notes && info.status === "gap") && CHECK[id];
  const checked = info.enabled && info.lastAt != null && <>Last checked <When at={info.lastAt} /></>;
  // Said only where nothing else is: a source that is off and has nothing to choose first.
  const idle = !info.enabled && !visual && !first && !importable(id, info);
  const reconnect = () => change({ type: "reconnect", source: id }, at(`${id}-state`));
  const again = review && !info.reviewLinkedFiles && (
    <Button aria-label={`Reconnect ${name}`} title="What happened while it was paused or off stays out" onClick={reconnect}>Reconnect</Button>
  );

  const state =
    info.status === "disconnected" ? <Status tone="bad">Source unavailable</Status>
    : held ? <Status tone="warn">{info.reviewLinkedFiles ? "Files need your review" : "Nothing is read until you reconnect"}</Status>
    : info.status === "gap" ? (
      <Status tone="bad">
        {visual ? "Screenshot check failed. It is tried again by itself." : notes ? "Some notes skipped. Check dates, linked recordings and file permissions." : "Some activity couldn't be checked"}
      </Status>
    )
    : first ? <button type="button" className="link" onClick={() => show(first[1])}>{first[0]}</button>
    : visual && !info.enabled && !info.canInspect ? <Status>{s.paused ? "Resume collection first" : !s.sources.foreground?.enabled ? "Turn on Creative apps first" : "The app or its file is excluded"}</Status>
    : info.status === "waiting" ? <Status>{visual ? "Waiting for a linked window or next interval" : "Waiting for an approved Chrome site"}</Status>
    : idle ? <Status>What is new stays out of the history</Status>
    : info.status !== "off" && <Status tone={active && overdue(info) ? "warn" : undefined}>{{ paused: "Paused", fresh: "Up to date", stale: "Waiting for the next check" }[info.status]}</Status>;

  return (
    <SwitchSetting
      label={name}
      help={READS[id]}
      checked={info.enabled}
      disabled={!info.enabled && (visual ? !info.canInspect : !!first)}
      onChange={(enabled) => change({ type: "source", source: id, enabled, importDays: (info.canImport && days) || undefined })}
    >
      <div className="source">
        <div>
          <div id={at(`${id}-state`)} tabIndex={-1} className="w-fit text-base">{state}</div>
          {(held || (review && info.reviewLinkedFiles)) && (
            <p className="text-pretty text-faint">
              {info.reviewLinkedFiles
                ? "Files may have moved from an excluded path. Exclude private files before confirming. New and changed files need another review."
                : "It was paused or off. Once you reconnect, notes that are new or changed from then on are kept."}
            </p>
          )}
          {(advice || checked) && <p className="text-pretty text-faint">{advice} {checked}</p>}
          {importable(id, info) && !first && (
            <label className="mt-1 flex w-fit items-center gap-2.5">
              <span>History</span>
              <select className="field w-auto" aria-label={`${name} history`} value={days} onChange={(e) => setDays(Number(e.target.value))}>
                <option value={0}>Start now</option>
                {Array.from({ length: Math.min(7, s.retentionDays) }, (_, i) => <option key={i} value={i + 1}>Import {i + 1} {i ? "days" : "day"}</option>)}
              </select>
            </label>
          )}
          {review && info.reviewLinkedFiles && (
            <div className="mt-2 grid gap-2.5">
              {preview && (
                <div>
                  <p id={at("review")} className="mb-1 text-text">{`Review ${preview.files.length} ${preview.files.length === 1 ? "file" : "files"} for ${name}`}</p>
                  <ul tabIndex={0} aria-labelledby={at("review")} className="selectable max-h-48 overflow-y-auto border-l border-outline-2 pl-3 text-text -outline-offset-2 wrap-anywhere">
                    {preview.files.map((path) => <li key={path} className="py-0.75">{path}</li>)}
                  </ul>
                </div>
              )}
              <div className="flex flex-wrap gap-2.5">
                {preview && <Button onClick={() => change({ type: "confirmNotes", source: id, token: preview.token }, at(`${id}-state`))}>Confirm listed files and reconnect</Button>}
                <Button id={at(`${id}-list`)} onClick={() => change({ type: "previewNotes", source: id })}>{preview ? "Refresh list" : "Review files"}</Button>
                {preview && <Button variant="ghost" onClick={() => change({ type: "cancelNotes" }, at(`${id}-list`))}>Cancel</Button>}
              </div>
            </div>
          )}
        </div>
        {again}
      </div>
    </SwitchSetting>
  );
}

// ---------------------------------------------------------------------------
// Folders, files and sites
// ---------------------------------------------------------------------------

/** What can be linked to a project, by the source that reads it. */
const LINKS: Record<string, { label: string; button: string; first: string; name: string; help: ReactNode; note: ReactNode }> = {
  foreground: {
    label: "Creative files",
    button: "Link creative file",
    first: "Link a creative file first",
    name: "Unlink file",
    help: "Checked every five seconds while the PC is unlocked.",
    note: "A file counts once the window has shown its full path for 30 seconds.",
  },
  meetings: {
    label: "Meeting folders",
    button: "Link meeting folder",
    first: "Link a meeting folder first",
    name: "Unlink folder",
    help: <>Markdown files directly in the folder. The front matter needs <code className="text-xs">type: meeting</code> and a date with time and time zone.</>,
    note: <>Under Action items, <code className="text-xs">- Me -&gt; check the cut</code> suggests a step.</>,
  },
  notes: {
    label: "Note folders",
    button: "Link note folder",
    first: "Link a note folder first",
    name: "Unlink folder",
    help: "Markdown files directly in the folder, with the same kind of date.",
    note: "Notes dated or saved while it was paused are skipped.",
  },
};

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

function Places({ state: s }: { state: Snapshot }) {
  const [choice, setChoice] = useState("");
  const project = s.roots.find((r) => r.id === choice) ?? s.roots[0];
  const projectOf = (id: string) => s.roots.find((r) => r.id === id)?.path;
  return (
    <Part wide title="Folders, files and sites">
      <Setting
        label="Project folders"
        help="File saves and Git look in these folders and everything below. Any local folder will do, with or without Git."
        note="Removing one also unlinks its files and sites. Its history stays until you forget it."
        below={<Added
          items={s.roots.map((r) => ({ id: r.id, text: r.path }))}
          action="Remove"
          name="Remove folder"
          onRemove={(id) => change({ type: "removeRoot", revision: s.policyRevision, id }, at("folder"))}
        />}
      >
        <Button id={at("folder")} onClick={() => change({ type: "chooseRoot", revision: s.policyRevision })}>Choose folder</Button>
      </Setting>
      <Setting id={project && at("project")} label="Project for new links" help="The files, folders and sites you link next belong to it.">
        {project ? (
          <select id={at("project")} aria-describedby={`${at("project")}-help`} className="field" value={project.id} onChange={(e) => setChoice(e.target.value)}>
            {s.roots.map((r) => <option key={r.id} value={r.id}>{r.path}</option>)}
          </select>
        ) : <Status>Choose a project folder first</Status>}
      </Setting>
      {Object.entries(LINKS).map(([source, { label, button, name, help, note }]) => (
        <Setting
          key={source}
          label={label}
          help={help}
          note={note}
          below={<Added
            items={(s.links ?? []).filter((l) => l.source === source).map((l) => ({ id: l.id, text: l.path, project: projectOf(l.project) }))}
            action="Unlink"
            name={name}
            onRemove={(id) => change({ type: "removeLink", id }, at(source))}
          />}
        >
          <Button id={at(source)} disabled={!project} onClick={() => project && change({ type: "chooseLink", project: project.id, source })}>{button}</Button>
        </Setting>
      ))}
      {s.sources.browser && <Chrome state={s} project={project?.id} projectOf={projectOf} />}
    </Part>
  );
}

function Chrome({ state: s, project, projectOf }: { state: Snapshot; project?: string; projectOf: (id: string) => string | undefined }) {
  const { actingMode } = useSettings();
  const [domain, setDomain] = useState("");
  const [result, setResult] = useState<{ tone: Tone; text: string } | null>(null);
  const configure = async (install: boolean) => {
    setResult(null);
    try {
      await dispatch({ type: "browserHost", install, actingMode });
      setResult({ tone: "ok", text: install ? "Host installed for this Windows user." : "Host removed for this Windows user." });
    } catch { setResult({ tone: "bad", text: "Couldn't change the host. Check the installed desktop app and try again." }); }
  };
  return (
    <>
      <Setting
        label="Chrome domains"
        help="The sites the extension may name. Unlinking one stops that from now on."
        note="To erase what was kept from it, exclude the domain below."
        form={{
          onSubmit: (e) => {
            e.preventDefault();
            if (project) void dispatch({ type: "domain", domain: domain.trim().toLowerCase(), project }).then(() => setDomain("")).catch(() => {});
          },
        }}
        side={<Button type="submit" disabled={!project}>Link domain</Button>}
        below={<Added
          items={Object.entries(s.domains ?? {}).map(([host, id]) => ({ id: host, text: host, project: projectOf(id) }))}
          action="Unlink"
          name="Unlink domain"
          onRemove={(host) => change({ type: "domain", domain: host, project: null }, at("browser"))}
        />}
      >
        <label className="block w-full">
          <span className="mb-1 block text-muted">Exact HTTPS domain</span>
          <input id={at("browser")} className="field" placeholder="edit.example" autoComplete="off" spellCheck={false} required disabled={!project} value={domain} onChange={(e) => setDomain(e.target.value)} />
        </label>
      </Setting>
      <Setting label="Chrome extension" help="Tells this app which approved site is in front.">
        <details className="min-w-0 basis-full text-base">
          <summary className="w-fit py-1.5 text-text">Set up Chrome domains</summary>
          <ol className="grid max-w-[60ch] list-decimal gap-3 pt-1 pl-5 text-pretty marker:text-muted">
            <li>
              Turn Chrome off above and Acting mode on, then install the local host for this Windows user. This changes Chrome's native messaging registration.
              <div className="mt-2 flex flex-wrap items-center gap-2.5">
                <Button disabled={!actingMode || s.sources.browser.enabled} onClick={() => void configure(true)}>Install Chrome host</Button>
                <Button disabled={!actingMode || s.sources.browser.enabled} onClick={() => void configure(false)}>Remove Chrome host</Button>
                <div role="status" className="flex empty:absolute">{result && <Status tone={result.tone}>{result.text}</Status>}</div>
              </div>
            </li>
            <li>
              In <code className="selectable text-xs">chrome://extensions</code>, turn on Developer mode, choose Load unpacked and select this folder:
              <code className="selectable mt-2 block cut-8 border border-outline-2 bg-bg px-3 py-1.5 text-xs wrap-anywhere">{s.extensionPath}</code>
            </li>
            <li>In the extension's options, approve the exact HTTPS sites. Removing the extension there takes back its permissions.</li>
            <li>Link the same domains here, then turn Chrome on above.</li>
          </ol>
        </details>
      </Setting>
    </>
  );
}

const FEW = 4;

/** What was added, a line each with the button that takes it out again. */
function Added({ items, action, name, onRemove }: { items: { id: string; text: string; project?: string }[]; action: string; name: string; onRemove: (id: string) => void }) {
  const [all, setAll] = useState(false);
  const key = useId();
  const folds = items.length > FEW + 1; // one more line takes no more room than the words that hide it
  if (!items.length) return null;
  return (
    <div className="min-w-0 basis-full">
      <ul>
        {(folds && !all ? items.slice(0, FEW) : items).map((item, i) => (
          <li key={item.id} className="flex items-start gap-2.5 border-t border-outline py-1">
            <div className="min-w-0 flex-1 py-[5.5px]">
              <span id={key + i} title={item.text} className="selectable block text-text"><PathLine path={item.text} /></span>
              {item.project && <span title={item.project} className="block truncate text-muted">for {folderName(item.project)}</span>}
            </div>
            <Button type="button" variant="ghost" size="sm" className="-mr-3 flex-none" aria-label={name} aria-describedby={key + i} onClick={() => onRemove(item.id)}>{action}</Button>
          </li>
        ))}
      </ul>
      {folds && <button type="button" className="link mt-1" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${items.length - FEW} more`}</button>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// What is kept, and erasing it
// ---------------------------------------------------------------------------

/**
 * A setting whose button erases something. It asks in its own place and says what goes: the focus waits on Cancel and
 * comes back afterwards. Without a `question` nothing is erased, and it acts at once. `run` returns the good news.
 */
function EraseSetting({ action, variant = "danger", disabled, question, confirm, run, children, ...setting }: Omit<Parameters<typeof Setting>[0], "side" | "form"> & { action: string; variant?: "danger" | "subtle"; disabled?: boolean; question: ReactNode; confirm: string; run: () => Promise<string> }) {
  const [step, setStep] = useState<"" | "ask" | "back" | "done">("");
  const [busy, setBusy] = useState(false);
  const [news, setNews] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const asking = step === "ask" && question;
  useEffect(() => {
    if (step && !asking && document.activeElement === document.body) form.current?.querySelector<HTMLElement>(step === "done" ? "input, select, [type=submit]" : "[type=submit]")?.focus();
  }, [step, asking]);
  async function go() {
    setBusy(true);
    try {
      setNews(await run());
      setStep("done");
    } catch { setStep("back"); /* the group's notice says why */ }
    finally { setBusy(false); }
  }
  const props: ComponentPropsWithRef<"form"> = {
    ref: form,
    onSubmit: (e) => { e.preventDefault(); question ? setStep("ask") : void go(); },
    onChange: () => setStep(""),
    onKeyDown: (e) => { if (e.key === "Escape" && asking && !busy) setStep("back"); },
  };
  return (
    <Setting
      {...setting}
      form={props}
      side={
        <>
          {/* The keys keep Cancel from turning into the submit button under the press, which would send the form. */}
          {asking ? (
            <div key="ask" className="flex flex-wrap gap-2.5">
              <Button type="button" autoFocus disabled={busy} onClick={() => setStep("back")}>Cancel</Button>
              <Button type="button" variant="danger" disabled={busy} onClick={() => void go()}>{busy ? "Erasing…" : confirm}</Button>
            </div>
          ) : <Button key="fields" type="submit" variant={variant} disabled={disabled || busy}>{action}</Button>}
          <div role="status" className="flex empty:absolute">{step === "done" && <Status tone="ok">{news}</Status>}</div>
        </>
      }
    >
      {asking ? <div role="alert"><p className="text-pretty text-text wrap-anywhere">{question}</p></div> : children}
    </Setting>
  );
}

function Retention({ days }: { days: number }) {
  const [text, setText] = useState(String(days));
  useEffect(() => setText(String(days)), [days]);
  const next = Number(text);
  return (
    <EraseSetting
      id={at("days")}
      label="Keep activity for"
      help="Older activity is erased. The ten newest versions of each handoff stay until you forget them."
      action="Save"
      variant="subtle"
      disabled={next === days}
      question={next < days && <>Keep activity for {next} instead of {days} days? Everything older is erased now, apart from the handoffs. This can't be undone.</>}
      confirm="Erase older activity"
      run={() => dispatch({ type: "retention", days: next }).then(() => "Saved")}
    >
      <input id={at("days")} aria-describedby={`${at("days")}-help`} className="field w-24" required type="number" min={1} max={65535} value={text} onChange={(e) => setText(e.target.value)} />
      <span className="text-base">days</span>
    </EraseSetting>
  );
}

function Excluded({ state: s }: { state: Snapshot }) {
  const [text, setText] = useState("");
  const origin = text.trim();
  return (
    <EraseSetting
      id={at("exclude")}
      label="Never kept"
      help="A folder with everything in it, a file, an app such as blender.exe, a domain, or one mission as missions/ID."
      action="Exclude and erase"
      disabled={!origin}
      question={origin && <>Never keep “{origin}”, and erase what was kept from it? Its activity goes, its part of every handoff, and the private knowledge and drafts that rest on it. This can't be undone.</>}
      confirm="Exclude and erase"
      run={() => dispatch({ type: "exclusion", origin, excluded: true }).then(() => { setText(""); return "Excluded and erased"; })}
      below={<Added
        items={s.exclusions.map((o) => ({ id: o, text: o }))}
        action="Allow from now"
        name="Allow from now"
        onRemove={(o) => change({ type: "exclusion", origin: o, excluded: false }, at("exclude"))}
      />}
    >
      <input id={at("exclude")} aria-describedby={`${at("exclude")}-help`} className="field" placeholder="Full folder path or missions/ID" value={text} onChange={(e) => setText(e.target.value)} />
    </EraseSetting>
  );
}

function Forget({ state: s }: { state: Snapshot }) {
  const [id, setId] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const projects = new Map<string, string>(s.roots.map((r) => [r.id, r.path]));
  // Without its folder a project is only known by its last handoff, or by its knowledge.
  for (const c of s.checkpoints) {
    if (c.projectId && !projects.has(c.projectId)) projects.set(c.projectId, `${(c.projectLabel || c.goal?.text || c.latest.text).slice(0, 100)} (${c.projectId.slice(0, 8)})`);
  }
  for (const project of s.knowledgeProjects ?? []) {
    if (!projects.has(project)) projects.set(project, "Saved project " + project.slice(0, 8));
  }
  const from = Date.parse(start), until = Date.parse(end);
  const forget = (scope: Extract<Control, { type: "forget" }>["scope"]) => dispatch({ type: "forget", scope });
  return (
    <Part wide title="Forget" about="Erases history on this PC for good. The original sessions, files and notes stay as they are, and so do your settings above.">
      <EraseSetting
        id={at("forget")}
        label="A project"
        help="Its activity, handoffs, private knowledge and drafts. What you do in it afterwards is kept again."
        action="Forget project"
        disabled={!projects.has(id)}
        question={projects.has(id) && <>Erase everything kept about “{projects.get(id)}”? Its activity, handoffs, private knowledge and drafts go, with its permissions for drafts and its links to other projects. This can't be undone.</>}
        confirm="Erase project history"
        run={() => forget({ type: "project", id }).then(() => { setId(""); return "Project history erased"; })}
      >
        <select id={at("forget")} aria-describedby={`${at("forget")}-help`} className="field" value={projects.has(id) ? id : ""} onChange={(e) => setId(e.target.value)}>
          <option value="">Choose a project</option>
          {[...projects].map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </EraseSetting>
      <EraseSetting
        label="A period"
        help="In every project, by your local time. The moment it ends is not included."
        action="Forget period"
        disabled={!(from < until)}
        question={from < until && (
          <>
            Erase what was kept from <When at={from} /> to <When at={until} />? The activity of that time goes, its part of every handoff, and the private
            knowledge and drafts of that time or resting on it. {until > Date.now() && "Activity until then is not kept either. "}This can't be undone.
          </>
        )}
        confirm="Erase period"
        run={() => forget({ type: "time", start: from, end: until }).then(() => { setStart(""); setEnd(""); return "Period erased"; })}
      >
        <label className="flex w-full items-center gap-2.5"><span className="w-11 flex-none text-muted">From</span><input className="field" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} /></label>
        <label className="flex w-full items-center gap-2.5"><span className="w-11 flex-none text-muted">Until</span><input className="field" type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
      </EraseSetting>
    </Part>
  );
}
