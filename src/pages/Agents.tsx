import { ChevronLeft } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { Link, useSearchParams } from "react-router-dom";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { api, isTauri } from "../api";
import { Light } from "../components/City";
import { Page } from "../components/Layout";
import { TerminalInput } from "../components/TerminalInput";
import { Button, Choice, cn, EmptyState, ErrorState, Field, Loading, Modal, settleFocus, type Option } from "../components/ui";
import { projectOf } from "../lib/cityData";
import { useNow } from "../lib/day";
import { durLabel, minutesBetween } from "../lib/deck";
import { formatRelative } from "../lib/format";
import { cancelJob, openJobs, useJobs, type Engine } from "../lib/jobs";
import { getSettings, useSettings } from "../lib/settings";
import { TerminalDelivery } from "../lib/terminalDelivery";
import { withToast } from "../lib/toast";
import { storeResult, useCachedAsync } from "../lib/useAsync";
import type { AgentSessionInfo, ProjectSummary } from "../types";
import { FolderPath } from "./ProjectParts";

const ABOUT = "Live interactive Claude sessions, hosted by the local server.";
const LASTING = `${ABOUT} They keep running when you leave this page or close the app.`;

const ENGINES: Option<Engine>[] = [
  { value: "claude", label: "Claude" },
  { value: "codex", label: "Codex" },
  { value: "gemini", label: "Gemini" },
];

// btoa(str) breaks on non-Latin1, so go through UTF-8 bytes explicitly.
function utf8ToB64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)));
  }
  return btoa(bin);
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function sessionTitle(s: AgentSessionInfo): string {
  return s.title || s.cwd.split(/[\\/]/).filter(Boolean).pop() || s.cwd;
}

const started = (s: AgentSessionInfo) => `started ${formatRelative(new Date(s.startedMs).toISOString())}`;

type AttachedSession = AgentSessionInfo & { delivery: TerminalDelivery };

// Keep drafts only in this page's memory. A different process reusing the same
// session id must never inherit a previous terminal's input.
function attachSessions(previous: AttachedSession[] | null, list: AgentSessionInfo[]): AttachedSession[] {
  const known = new Map(previous?.map((s) => [s.id, s]));
  return list.map((session) => {
    const old = known.get(session.id);
    const delivery = old && old.startedMs === session.startedMs ? old.delivery :
      new TerminalDelivery(async (data, signal) => {
        if (!getSettings().actingMode) throw new Error("Acting mode is off");
        return api.agentWrite(session.id, utf8ToB64(data), signal);
      });
    return { ...session, delivery };
  });
}

/** A phone keeps the smaller letters, or its lines would hold too few. */
const letters = () => (innerWidth < 820 ? { fontSize: 13, lineHeight: 1.06 } : { fontSize: 14, lineHeight: 1.23 });

/** The terminal can't read CSS variables, so it gets the app's colours and code font by value. */
function terminalLook(): { fontFamily: string; theme: ITheme } {
  const css = getComputedStyle(document.documentElement);
  const color = (name: string) => css.getPropertyValue(`--color-${name}`).trim();
  const [wall, text, muted, cyan, good, warn, error, faint] = ["surface-1", "text", "muted", "cyan", "good", "warn", "error", "faint"].map(color);
  return {
    fontFamily: css.getPropertyValue("--font-mono").trim(),
    theme: {
      background: wall,
      foreground: muted, // what stands out is brighter: bold and bright words, commands
      cursor: cyan,
      cursorAccent: wall,
      selectionBackground: `${cyan}52`, // 32%, as in the rest of the app
      scrollbarSliderBackground: color("outline"),
      scrollbarSliderHoverBackground: color("outline-2"),
      scrollbarSliderActiveBackground: color("outline-2"),
      black: color("surface-2"),
      red: error,
      green: good,
      yellow: warn,
      blue: color("away"),
      magenta: color("outline-2"),
      cyan,
      white: muted,
      brightBlack: faint,
      brightRed: error,
      brightGreen: good,
      brightYellow: warn,
      brightBlue: color("away"),
      brightMagenta: muted,
      brightCyan: cyan,
      brightWhite: text,
    },
  };
}

function AgentTerminal({
  session,
  onExited,
  onRemove,
}: {
  session: AttachedSession;
  onExited: () => void;
  onRemove: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const belowRef = useRef<HTMLDivElement>(null);
  const offsetRef = useRef(0);
  const [status, setStatus] = useState<AgentSessionInfo["status"]>(session.status);
  const [exitCode, setExitCode] = useState<number | undefined>(session.exitCode);
  const [lost, setLost] = useState(false);
  const { actingMode } = useSettings();
  const { id, delivery } = session;
  const input = useSyncExternalStore(delivery.subscribe, delivery.snapshot);
  const exited = status === "exited" || session.status === "exited";
  const blocked = exited ? "exited" : !actingMode ? "acting" : lost ? "offline" : null;
  const readOnly = !!blocked || input.pending || !!input.paused;
  const readOnlyRef = useRef(readOnly); // the terminal opens later than this is drawn
  const terminal = useRef<Terminal | null>(null);

  useLayoutEffect(() => {
    delivery.setEnabled(!blocked);
    return () => delivery.setEnabled(false);
  }, [delivery, blocked]);

  useLayoutEffect(() => {
    readOnlyRef.current = readOnly;
    if (terminal.current) terminal.current.options.disableStdin = readOnly;
  }, [readOnly]);

  // The field goes away when the session is over, and the focus must not go with it.
  const typing = !!belowRef.current?.contains(document.activeElement);
  useLayoutEffect(() => {
    if (exited && typing && !belowRef.current?.contains(document.activeElement)) belowRef.current?.querySelector("p")?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exited]);

  function attach(el: HTMLDivElement, look: ReturnType<typeof terminalLook>) {
    const term = new Terminal({
      ...look,
      disableStdin: readOnlyRef.current,
      ...letters(),
      scrollback: 5000,
      minimumContrastRatio: 4.5, // programs pick greys that were made for black
    });
    terminal.current = term;
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    // The program gets every key, so one has to lead out again: to the field below, or to the button once the session is over.
    term.attachCustomKeyEventHandler((e) => {
      if (e.key !== "F6") return true;
      e.preventDefault();
      if (e.type === "keydown") (belowRef.current?.querySelector("input") ?? belowRef.current?.querySelector("button"))?.focus();
      return false;
    });
    term.textarea?.setAttribute("aria-description", "F6 leaves the terminal");

    // Wire input BEFORE the first read: conhost sends ESC[6n on startup and
    // stalls until the terminal answers ESC[1;1R — xterm answers via onData.
    const dataSub = term.onData(delivery.keys);

    fit.fit();
    api.agentResize(id, term.cols, term.rows).catch(() => {});

    // Fresh mount ⇒ empty terminal, so the offset-0 history replay lands on a
    // clean screen (the per-session `key` remount is the reset).
    offsetRef.current = 0;

    // ponytail: polling attach loop, not websockets/SSE — serve is plain HTTP.
    // Upgrade path: an SSE endpoint in serve.rs if 400ms polling ever hurts.
    let stopped = false;
    let inFlight = false; // guards onVis: a read is mid-await, timer id is stale
    let done = false; // exited: final bytes delivered, never poll again
    let pokePending = false; // write landed during an in-flight read: re-read now
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      inFlight = true;
      try {
        const r = await api.agentRead(id, offsetRef.current);
        if (stopped) return;
        setLost(false);
        if (r.dataB64) term.write(b64ToBytes(r.dataB64));
        offsetRef.current = r.offset;
        if (r.status === "exited") {
          done = true;
          delivery.setEnabled(false);
          setStatus("exited");
          setExitCode(r.exitCode);
          term.options.disableStdin = true;
          onExited();
          return; // final read delivered the remaining bytes; stop polling
        }
      } catch {
        if (stopped) return;
        delivery.setEnabled(false);
        setLost(true); // removed elsewhere or serve down; keep retrying at 2s
        timer = setTimeout(tick, 2000);
        return;
      } finally {
        inFlight = false;
      }
      timer = setTimeout(
        tick,
        pokePending ? 0 : document.visibilityState === "visible" ? 400 : 2000
      );
      pokePending = false;
    };
    const onVis = () => {
      // Coming back to the tab: poll now instead of waiting out the 2s backoff.
      // Skip while a read is in flight — clearTimeout on its already-fired timer
      // id is a no-op and we'd fork a second, permanent poll chain.
      if (document.visibilityState === "visible" && !stopped && !done && !inFlight) {
        clearTimeout(timer);
        void tick();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    // Echo latency: read again the moment a write lands instead of waiting out
    // the poll interval, or every keystroke can sit up to 400ms before it appears.
    delivery.onDelivered = () => {
      if (stopped || done) return;
      if (inFlight) {
        pokePending = true; // the in-flight read may predate the write's echo
      } else {
        clearTimeout(timer);
        void tick();
      }
    };
    void tick();

    // Container resize → refit → tell the PTY, debounced (ConPTY resize storms).
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        Object.assign(term.options, letters());
        fit.fit();
        api.agentResize(id, term.cols, term.rows).catch(() => {});
      }, 250);
    });
    ro.observe(el);

    return () => {
      stopped = true;
      delivery.onDelivered = undefined;
      terminal.current = null;
      clearTimeout(timer);
      clearTimeout(resizeTimer);
      document.removeEventListener("visibilitychange", onVis);
      ro.disconnect();
      dataSub.dispose();
      term.dispose();
    };
  }

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let gone = false;
    let detach = () => {};
    // Letters are measured once, when the terminal opens, so its font has to be there first.
    const look = terminalLook();
    void document.fonts
      .load(`${letters().fontSize}px ${look.fontFamily}`)
      .catch(() => {})
      .then(() => {
        if (!gone) detach = attach(el, look);
      });
    return () => {
      gone = true;
      detach();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, delivery]);

  return (
    <div className="terminal">
      <div className="room">
        {/* The terminal draws its own scroll bar: made as thin as the app's. */}
        <div ref={containerRef} className="h-full overflow-hidden [&_.slider]:rounded-full [&_.slider]:border-4 [&_.slider]:border-transparent [&_.slider]:bg-clip-padding!" />
      </div>
      <div ref={belowRef} className="dock">
        {exited && (
          <>
            <p role="status" tabIndex={-1}>This session exited{exitCode != null && ` with code ${exitCode}`}. The terminal is read-only.</p>
            <Button onClick={onRemove}>Remove session</Button>
          </>
        )}
        {(!exited || input.line) && (
          <TerminalInput
            {...input}
            blocked={blocked}
            onLine={delivery.edit}
            onSubmit={delivery.submit}
            onRetry={delivery.retry}
            onResume={delivery.resume}
            onKey={delivery.keys}
          />
        )}
      </div>
    </div>
  );
}

/** The two panes of a window in the city: lit while it runs. No two blinds in a row are alike. */
const Pane = ({ lit, blind = 0 }: { lit: boolean; blind?: number }) => (
  <svg className="city lamp" width="14" height="18" viewBox="0 0 14 18" aria-hidden="true">
    {lit ? <Light d="M0 0h14v18H0z" /> : <><path className="off" d="M0 0h14v18H0z" /><path className="frame" d="M-2.75-2.75h19.5v23.5h-19.5z" /></>}
    {lit && blind > 0 && <path className="blinds" d={`M0 0h14v${blind}H0z`} />}
    <path className="bar" d="M0 7.5h14" />
  </svg>
);

const SessionState = ({ s }: { s: AgentSessionInfo }) => (
  <>
    {s.status === "running" ? "running" : <span className={cn("whitespace-nowrap", s.exitCode && "text-error")}>exited{s.exitCode != null && ` with code ${s.exitCode}`}</span>}
    , <span className="whitespace-nowrap">{started(s)}</span>
  </>
);

/** What runs in the background, with the last line it wrote. */
function RunningJobs({ projects }: { projects: ProjectSummary[] }) {
  const now = useNow();
  const { jobs } = useJobs();
  // The store puts the one it asked about last first; here each keeps its place.
  const running = jobs.filter((j) => j.status === "running").sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  if (!running.length) return null;
  return (
    <section className="runs" aria-label="Running jobs">
      <ul>
        {running.slice(0, 2).map((j) => {
          const mins = minutesBetween(new Date(j.startedAt), now);
          const project = projectOf(projects, j.cwd)?.name;
          const last = j.output.split("\n").filter((l) => l.trim()).pop();
          return (
            <li key={j.id} className="session">
              <Pane lit blind={7} />
              <div className="flex items-baseline justify-between gap-3">
                <button type="button" className="name" title="Show it in Jobs" onClick={() => openJobs(j.id)}><span className="line-clamp-2">{j.label}</span></button>
                <button type="button" className="link flex-none text-error" aria-label={`Stop run: ${j.label}`} onClick={() => void cancelJob(j.id)}>Stop run</button>
              </div>
              <p className="flex"><span className="truncate">job{project && ` in ${project}`}</span><span className="flex-none">, {mins < 1 ? "just started" : `${durLabel(mins)} so far`}</span></p>
              {last && <p className="truncate font-mono text-text" title={last}>{last.trim()}</p>}
            </li>
          );
        })}
      </ul>
      {running.length > 2 && <button type="button" className="link more" onClick={() => openJobs()}>{running.length - 2} more running</button>}
    </section>
  );
}

export default function AgentsPage() {
  const settings = useSettings();
  const [sessions, setSessions] = useState<AttachedSession[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const projects = useCachedAsync("projects", () => api.listProjects());

  // New session (only with actingMode on).
  const [adding, setAdding] = useState(false);
  const [newCwd, setNewCwd] = useState("");
  const [engine, setEngine] = useState<Engine>("claude");
  const [spawning, setSpawning] = useState(false);
  const [killing, setKilling] = useState<AgentSessionInfo | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);

  async function refreshList() {
    try {
      const list = await api.agentList();
      storeResult("agents", list);
      // Drawn at once: a new session is opened right after this, and one the page doesn't know yet counts as vanished.
      flushSync(() => { setSessions((previous) => attachSessions(previous, list)); setListError(null); });
    } catch (e) {
      const why = String((e as Error)?.message ?? e);
      // fetch throws a TypeError when nobody answers.
      setListError(e instanceof TypeError || why.includes("serve.exe") ? "The local server isn't running, so there are no sessions to show." : why);
    }
  }

  useEffect(() => {
    void refreshList();
    const t = setInterval(refreshList, 3000);
    return () => clearInterval(t);
  }, []);

  // ?attach=<id>: select that session once the list arrives, then drop the param.
  useEffect(() => {
    const attach = searchParams.get("attach");
    if (!attach || !sessions) return;
    if (sessions.some((s) => s.id === attach)) setSelectedId(attach);
    setSearchParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions === null]);

  // If the selected session vanished (removed from another client, serve restart),
  // drop the selection so the terminal unmounts instead of polling a dead id.
  useEffect(() => {
    if (selectedId && sessions && !sessions.some((s) => s.id === selectedId)) {
      setSelectedId(null);
    }
  }, [sessions, selectedId]);

  const selected = sessions?.find((s) => s.id === selectedId) ?? null;

  // A session opened from elsewhere can stand below the fold of a long list.
  useEffect(() => {
    listRef.current?.querySelector("[aria-current]")?.parentElement?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId]);

  /** Too narrow for both, the list and the terminal take turns: the focus goes along. Side by side it stays where it is. */
  function show(id: string | null) {
    const row = listRef.current?.querySelector<HTMLElement>("[aria-current]");
    flushSync(() => setSelectedId(id));
    (id ? backRef.current : row)?.focus();
  }

  async function spawn(cwd: string) {
    // Interactive TUIs all launch bare; job-style extra args (codexArgs etc.)
    // are exec-mode flags and don't apply here.
    const bin =
      engine === "codex"
        ? settings.codexBin || "codex"
        : engine === "gemini"
          ? settings.geminiBin || "gemini"
          : settings.claudeBin || "claude";
    setSpawning(true);
    try {
      const r = await withToast(api.agentSpawn({ bin, cwd }), { error: "Spawn failed" });
      if (r) {
        await refreshList();
        flushSync(() => setAdding(false)); // the dialog gives the focus back before the session takes it
        show(r.id);
      }
    } finally {
      setSpawning(false);
    }
  }

  function remove(id: string) {
    const from = document.activeElement;
    void withToast(api.agentRemove(id).then(() => true), { error: "Remove failed" }).then(async (gone) => {
      if (gone) setSelectedId((now) => (now === id ? null : now));
      await refreshList();
      if (!gone) return; // it is still there, and so is its button
      settleFocus(page.current, from); // its row, or the button below its terminal, is gone
    });
  }

  const newSession = settings.actingMode && <Button size="sm" onClick={() => setAdding(true)}>New session</Button>;

  const some = !!sessions?.length;
  // Where you worked last is where the next session most likely belongs.
  const recent = (projects.data ?? []).filter((p) => p.pathExists && p.lastActivity).sort((a, b) => b.lastActivity!.localeCompare(a.lastActivity!)).slice(0, 8);
  // Too narrow for both (under xl), an open terminal takes the place of the list, and its name that of the page names.
  return (
    <Page
      fixed
      title="Agents"
      subtitle={some && ABOUT}
      actions={some && <><span className="mr-1 text-sm text-muted">Lit means running</span>{newSession}</>}
    >
      <div ref={page} tabIndex={-1} className={cn("agents", selected ? "attached" : some && "listed")}>
        {selected && (
          <header>
            <button ref={backRef} type="button" className="btn" aria-label="All sessions" onClick={() => show(null)}><ChevronLeft />Sessions</button>
            <Pane lit={selected.status === "running"} />
            <div className="min-w-0">
              <h2 className="truncate" title={sessionTitle(selected)}>{sessionTitle(selected)}</h2>
              <p className="truncate"><SessionState s={selected} /></p>
            </div>
          </header>
        )}
        <div className="side">
          {some && (
            <ul ref={listRef} aria-label="Sessions">
              {sessions.map((s, i) => {
                const title = sessionTitle(s);
                const running = s.status === "running";
                return (
                  <li key={s.id} className={cn("session", s.id === selectedId && "on")}>
                    <Pane lit={running} blind={i % 3 === 1 ? 5 : 0} />
                    <button type="button" aria-current={s.id === selectedId || undefined} aria-describedby={`about-${s.id}`} className="name" onClick={() => show(s.id)}>
                      <span className="line-clamp-2" title={title}>{title}</span>
                    </button>
                    <p><FolderPath path={s.cwd} /></p>
                    <div className="flex items-end justify-between gap-3">
                      <p id={`about-${s.id}`}><SessionState s={s} /></p>
                      {/* One button, so the focus is still on it once the session has ended. */}
                      <button type="button" className={cn("link flex-none", running && "text-error")} aria-label={`${running ? "Kill" : "Remove"} ${title}`} onClick={() => (running ? setKilling(s) : remove(s.id))}>
                        {running ? "Kill" : "Remove"}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <RunningJobs projects={projects.data ?? []} />
        </div>
        {selected ? (
          <AgentTerminal key={JSON.stringify([selected.id, selected.startedMs])} session={selected} onExited={() => void refreshList()} onRemove={() => remove(selected.id)} />
        ) : (
          <div className="terminal">
            <div className="room">
              {some ? (
                <EmptyState title={settings.actingMode ? "No session attached. Pick one on the right, or start a new one." : "No session attached. Pick one on the right."} hint={LASTING} />
              ) : sessions ? (
                <EmptyState title="No agent sessions yet." hint={settings.actingMode ? LASTING : `${LASTING} Acting mode is off, so none can be started here.`}>
                  {newSession || <Link to="/settings?tab=ai" className="btn">Turn it on in Settings</Link>}
                </EmptyState>
              ) : listError ? (
                <ErrorState message={listError} onRetry={() => void refreshList()}>
                  {isTauri() && <Link to="/settings?tab=remote" className="btn">Server settings</Link>}
                </ErrorState>
              ) : (
                <Loading label="Finding sessions…" />
              )}
              {sessions && settings.actingMode && recent.length > 0 && (
                <section className="start-in">
                  <h2>Start one in</h2>
                  <ul>
                    {recent.map((p) => (
                      <li key={p.id}>
                        <button type="button" className="row" title={p.path} onClick={() => { setNewCwd(p.path); setAdding(true); }}>
                          <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
                          <span className="flex-none text-sm text-muted">{formatRelative(p.lastActivity)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          </div>
        )}
      </div>

      <Modal
        open={!!killing}
        title={`Kill “${killing && sessionTitle(killing)}”?`}
        onClose={() => setKilling(null)}
        actions={
          <>
            <Button onClick={() => setKilling(null)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                setKilling(null);
                void withToast(api.agentKill(killing!.id), { error: "Kill failed" }).then(refreshList);
              }}
            >
              Kill session
            </Button>
          </>
        }
      >
        <p>What runs in it stops at once, and work it hasn't finished is lost. Its output stays here until you remove the session.</p>
        {killing && <p className="mt-3 text-muted"><FolderPath path={killing.cwd} /></p>}
      </Modal>
      <Modal
        open={adding && settings.actingMode}
        title="New session"
        onClose={() => setAdding(false)}
        actions={
          <>
            <Button onClick={() => setAdding(false)}>Cancel</Button>
            <Button variant="primary" type="submit" form="new-session" disabled={spawning || !newCwd.trim()}>
              {spawning ? "Starting…" : `Start ${ENGINES.find((e) => e.value === engine)?.label} here`}
            </Button>
          </>
        }
      >
        <form
          id="new-session"
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void spawn(newCwd.trim());
          }}
        >
          <Field label="Project">
            <select
              className="field"
              value={projects.data?.find((p) => p.pathExists && p.path === newCwd)?.id ?? ""}
              onChange={(e) => {
                const p = projects.data?.find((x) => x.id === e.target.value);
                if (p) setNewCwd(p.path);
              }}
            >
              <option value="">Pick a project…</option>
              {(projects.data ?? []).filter((p) => p.pathExists).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <Field label="Folder">
            <input className="field" placeholder="…or an absolute path" value={newCwd} onChange={(e) => setNewCwd(e.target.value)} />
          </Field>
          <div>
            <span className="text-muted">Engine</span>
            <Choice label="Engine" options={ENGINES} value={engine} onChange={setEngine} />
          </div>
        </form>
      </Modal>
    </Page>
  );
}
