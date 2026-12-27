import { Eye, EyeOff, FolderOpen, Volume2, X } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";
import { useSearchParams } from "react-router-dom";
import { Page } from "../components/Layout";
import { ContinuityControls } from "../components/continuity/Controls";
import { isContinuityDesktop } from "../lib/continuity/client";
import { WindowPicker } from "../components/MeetingRecorder";
import { ServerControls } from "../components/ServerControls";
import { Lamp, Light, Part, saidOf, Setting, SwitchSetting } from "../components/SettingRows";
import { Button, Choice, cn, EmptyState, ErrorState, IconButton, Loading, Modal, Press, Section, Spinner, Status, TryAgain, type Tone } from "../components/ui";
import { api, isTauri } from "../api";
import { embeddingsKey, notesRoot } from "../lib/recall";
import { PROVIDERS, providerMeta } from "../lib/ai";
import { oauthLogin, TWITCH_OAUTH, GOOGLE_OAUTH } from "../lib/oauth";
import { REWRITE_STYLES, saveScribePreference } from "../lib/scribe";
import { messageOf, notify, withToast } from "../lib/toast";
import { ensureNotifyPermission } from "../lib/notify";
import { speak } from "../lib/speech";
import { savePatchrookUrl, scribeExe, scribeRule, scribeWord, setApiKey, setModel, setSettings, toggleHiddenField, toggleHiddenTag, toggleScribeDisabledApp, toggleScribeDictionary, toggleScribeIgnoredRule, usePatchrookUrl, useSettings, type AppSettings, type ProviderId, type ScribeCheckLevel } from "../lib/settings";
import { isPatchrookDesktop, openPatchrook, patchrookOrigin } from "../lib/patchrook";
import { providerKeyId, keyRef, keyConfigured, secretRef, setSecret as vaultSet, deleteSecret as vaultDelete, useSecretPresence } from "../lib/secrets";
import { codexOutDir, markCodexSynced } from "../lib/codexSync";
import { pushCloudSnapshotNow } from "../lib/cloudSync";
import { useAsync } from "../lib/useAsync";
import { setDarkMode, useDarkMode } from "../lib/theme";
import { formatCompact, formatCost, formatDateTime, prettyModel } from "../lib/format";
import { version } from "../../package.json";
import { tokenTotal, type AppInfo, type CaptureWindow, type G2Client, type G2Pending, type HaEntity } from "../types";

/** The tabs, in display order. `/settings?tab=<value>` opens one directly. */
const TABS = [
  { value: "general", label: "General" },
  { value: "ai", label: "AI & agents" },
  { value: "calendar", label: "Calendar & tasks" },
  { value: "knowledge", label: "Knowledge" },
  { value: "voice", label: "Voice & writing" },
  { value: "connections", label: "Connections" },
  { value: "remote", label: "Phone & remote" },
] as const;
type TabId = (typeof TABS)[number]["value"];

export default function SettingsPage() {
  const [filter, setFilter] = useState("");
  const [params, setParams] = useSearchParams();
  const tab: TabId = TABS.find((t) => t.value === params.get("tab"))?.value ?? "general";
  const filtering = filter.trim().length > 0;
  // The other tabs are hidden with CSS, not unmounted: the filter reads the text of all of them.
  const pane = (id: TabId, children: ReactNode) => (
    <GroupName.Provider value={TABS.find((t) => t.value === id)!.label}>
      <div className={filtering || tab === id ? undefined : "hidden"}>{children}</div>
    </GroupName.Provider>
  );
  const [matches, setMatches] = useState<Record<string, boolean>>({});
  // Every group reports after every render, so nothing may change when it says the same again.
  const report = useCallback((id: string, visible: boolean) => {
    setMatches((prev) => (prev[id] === visible ? prev : { ...prev, [id]: visible }));
  }, []);
  const filterCtx = useMemo(() => ({ query: filter, report }), [filter, report]);
  const seen = Object.values(matches);
  const noMatches = filtering && seen.length > 0 && !seen.some(Boolean);
  const info = useAsync(() => api.getAppInfo(), []);

  return (
    <Page
      title="Settings"
      actions={
        <input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter: token, voice, folder…"
          title="The filter searches every group"
          aria-label="Filter settings"
          className="field w-full sm:w-80"
        />
      }
    >
      <div className={cn("settings", filtering && "filtering")}>
        <Choice<TabId | null>
          label="Settings sections"
          options={TABS}
          value={filtering ? null : tab}
          onChange={(id) => {
            setFilter("");
            setParams({ tab: id! }, { replace: true });
          }}
        />

        <FilterQuery.Provider value={filterCtx}>
          <div className="min-w-0">
            {noMatches && (
              <EmptyState title={`No settings match “${filter.trim()}”.`}>
                <Button onClick={() => setFilter("")}>Clear filter</Button>
              </EmptyState>
            )}
            {pane("general", <General info={info} />)}
            {pane("ai", <Ai claudeRoot={info.data?.claudeRoot} />)}
            {pane("calendar", <CalendarAndTasks />)}
            {pane("knowledge", <Knowledge />)}
            {pane("voice", <VoiceAndWriting />)}
            {pane("connections", <Connections />)}
            {pane("remote", <PhoneAndRemote />)}
          </div>
        </FilterQuery.Provider>
      </div>
    </Page>
  );
}

// ---------------------------------------------------------------------------
// The parts every tab is made of
// ---------------------------------------------------------------------------

/** The filter's words, and a way for each group to say whether it is still shown, so the page knows
 *  when nothing is. A context, because the groups sit in many components. */
const FilterQuery = createContext<{
  query: string;
  report: (id: string, visible: boolean) => void;
}>({ query: "", report: () => {} });

/** The tab a group belongs to: a hit of the filter says it, because the hits of all tabs stand below each other. */
const GroupName = createContext("");

/** Hides a group when the filter doesn't match it. It matches the text that is rendered, every word of
 *  the query somewhere in it, so there is no list of keywords to keep up to date. */
function Filterable({ children }: { children: ReactNode }) {
  const { query: raw, report } = useContext(FilterQuery);
  const query = raw.trim().toLowerCase();
  const group = useContext(GroupName);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  const [hidden, setHidden] = useState(false);

  // After every render, because the text inside can change without the query changing.
  useEffect(() => {
    const text = (ref.current?.textContent ?? "").toLowerCase();
    const hit = !query || query.split(/\s+/).every((w) => text.includes(w));
    setHidden(!hit);
    report(id, hit);
  });

  // A group that goes away while hidden must not keep the page saying that nothing matches.
  useEffect(() => () => report(id, true), [id, report]);

  return (
    <div className={cn("hit", hidden && "hidden")} aria-hidden={hidden}>
      {query && <p className="of">{group}</p>}
      <div ref={ref} className="contents">{children}</div>
    </div>
  );
}

const Group = (props: ComponentProps<typeof Part>) => <Filterable><Part {...props} /></Filterable>;

/** A line of text, saved while you type. `mono` is for what a program reads, `className` can make the field shorter, `side` stands beside it. */
function TextSetting({ label, help, note, onChange, className, mono, side, ...input }: { label: ReactNode; help?: ReactNode; note?: ReactNode; value: string; onChange: (value: string) => void; mono?: boolean; side?: ReactNode } & Omit<InputHTMLAttributes<HTMLInputElement>, "onChange">) {
  const id = useId();
  return (
    <Setting id={id} label={label} help={help} note={note} side={side}>
      <input id={id} type="text" aria-describedby={saidOf(id, help, note)} className={cn("field", mono && "mono", className)} onChange={(e) => onChange(e.target.value)} {...input} />
    </Setting>
  );
}

/** A button that asks before it does something that can't be taken back. */
function AskFirst({ label, link = true, title, disabled, confirm, onConfirm, children }: { label: string; link?: boolean; title: string; disabled?: boolean; confirm: string; onConfirm: () => void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Press type="button" className={link ? "link ml-2" : "btn"} disabled={disabled} aria-label={title.slice(0, -1)} onClick={() => setOpen(true)}>{label}</Press>
      <Modal
        open={open}
        title={title}
        onClose={() => setOpen(false)}
        actions={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="danger" onClick={() => { setOpen(false); onConfirm(); }}>{confirm}</Button>
          </>
        }
      >
        <p>{children}</p>
      </Modal>
    </>
  );
}

/** A button, and apart from it the words on how its work went. `run` returns the good news, `failed` starts the bad. */
function useRun({ label, busy = label, failed, disabled, run }: { label: string; busy?: string; failed?: string; disabled?: boolean; run: () => Promise<string> }) {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ tone: Tone; text: string } | null>(null);
  async function start() {
    setRunning(true);
    setResult(null);
    try {
      setResult({ tone: "ok", text: await run() });
    } catch (e) {
      setResult({ tone: "bad", text: failed ? `${failed}: ${messageOf(e)}` : messageOf(e) });
    } finally {
      setRunning(false);
    }
  }
  return {
    button: <Button disabled={disabled || running} onClick={() => void start()}>{running ? busy : label}</Button>,
    result: <div role="status" className="flex empty:absolute">{result && <Status tone={result.tone} className="selectable">{result.text}</Status>}</div>,
  };
}

/** A secret, kept in the OS credential store: says whether there is one, never what it is. */
function SecretSetting({ id, label, help, placeholder, legacy = "", onClearLegacy, encode }: {
  id: string;
  label: string;
  help?: ReactNode;
  placeholder?: string;
  legacy?: string;
  onClearLegacy?: () => void;
  /** Transform the typed value before storing (e.g. wrap into a Basic-auth blob). */
  encode?: (v: string) => string;
}) {
  const presence = useSecretPresence();
  const configured = presence[id] === true || legacy.trim().length > 0;
  const [editing, setEditing] = useState(false);
  const [shown, setShown] = useState(false);
  const [val, setVal] = useState("");
  const [left, setLeft] = useState(false); // the field: the focus goes on to Replace

  function close() {
    setVal("");
    setShown(false);
    setEditing(false);
    setLeft(true);
  }

  async function save() {
    const v = val.trim();
    if (!v) return;
    setLeft(true);
    try {
      await vaultSet(id, encode ? encode(v) : v);
      onClearLegacy?.(); // drop any lingering plaintext copy
      close();
      notify.success("Saved to the credential store.");
    } catch (e) {
      notify.error(`Couldn't save: ${messageOf(e)}`);
    }
  }

  async function remove() {
    try {
      await vaultDelete(id);
      onClearLegacy?.();
      notify.success("Removed.");
    } catch (e) {
      notify.error(`Couldn't remove: ${messageOf(e)}`);
    }
  }

  if (configured && !editing) {
    return (
      <Setting
        label={label}
        help={help}
        side={
          <>
            <Button autoFocus={left} aria-label={`Replace “${label}”`} onClick={() => setEditing(true)}>Replace</Button>
            <AskFirst label="Remove" title={`Remove “${label}”?`} confirm="Remove" onConfirm={() => void remove()}>
              It is deleted from the credential store. Whatever uses it stops working until you enter it again.
            </AskFirst>
          </>
        }
      >
        <Lamp on>Stored securely</Lamp>
      </Setting>
    );
  }

  return (
    <Setting
      id={id}
      label={label}
      help={help}
      side={
        <>
          <Button onClick={() => void save()} disabled={!val.trim()}>Save</Button>
          {editing && <Button variant="ghost" onClick={close}>Cancel</Button>}
        </>
      }
    >
      <div className="field-box min-w-0">
        <input
          id={id}
          type={shown ? "text" : "password"}
          aria-describedby={help ? `${id}-help` : undefined}
          value={val}
          onChange={(e) => setVal(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void save()}
          placeholder={placeholder}
          autoFocus={editing}
        />
        <button type="button" title={shown ? "Hide what you type" : "Show what you type"} aria-label={shown ? "Hide what you type" : "Show what you type"} onClick={() => setShown(!shown)}>
          {shown ? <EyeOff /> : <Eye />}
        </button>
      </div>
    </Setting>
  );
}

/** A list of words: type one to add it, click one to take it out. */
function WordListSetting({ label, help, items, onToggle, placeholder, prefix = "", actionLabel = "Hide", removeLabel = "Unhide", caseSensitive = false, isValid = (value: string) => !!value.trim() }: {
  label: string;
  help: ReactNode;
  items: string[];
  onToggle: (value: string) => void;
  placeholder: string;
  prefix?: string;
  actionLabel?: string;
  removeLabel?: string;
  caseSensitive?: boolean;
  isValid?: (value: string) => boolean;
}) {
  const id = useId();
  const [text, setText] = useState("");

  function add() {
    const t = text.trim();
    if (!isValid(t)) return;
    if (!items.some((x) => (caseSensitive ? x === t : x.toLowerCase() === t.toLowerCase()))) onToggle(t);
    setText("");
  }

  return (
    <Setting
      id={id}
      label={label}
      help={help}
      side={<Button onClick={add} disabled={!isValid(text)}>{actionLabel}</Button>}
      below={items.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {items.map((item) => (
            <Button key={item} size="sm" className="max-w-full" onClick={() => onToggle(item)} title={removeLabel} aria-label={`${removeLabel}: ${item}`}>
              <span className="truncate">{prefix}{item}</span>
              <X />
            </Button>
          ))}
        </div>
      )}
    >
      <input
        id={id}
        type="text"
        aria-describedby={`${id}-help`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && add()}
        placeholder={placeholder}
        className="field"
      />
    </Setting>
  );
}

// ---------------------------------------------------------------------------
// General
// ---------------------------------------------------------------------------

function General({ info }: { info: { data: AppInfo | null; error: string | null; reload: () => void } }) {
  const dark = useDarkMode();
  const settings = useSettings();
  const usage = useAsync(() => api.getUsageStats(), []);
  const locations = info.data
    ? [
        { label: "Claude data root", path: info.data.claudeRoot, exists: info.data.rootExists },
        { label: "Projects folder", path: info.data.projectsDir, exists: info.data.rootExists },
        { label: "Archive folder", path: info.data.archiveDir, exists: true },
      ]
    : [];

  return (
    <>
      <Group
        title="Appearance"
        about="Dark mode"
        control={<Light label="Dark mode" checked={dark} onChange={setDarkMode} />}
        note="Choose light or dark pages on this device."
      />
      {isContinuityDesktop() && <Filterable><ContinuityControls /></Filterable>}

      {isTauri() && <Desktop />}

      <Group title="Notifications">
        <SwitchSetting
          label="Desktop notifications"
          help="When a background AI task (batch summaries, the rundown) finishes while this window is hidden."
          checked={settings.notifications}
          onChange={async (on) => {
            const ok = on && (await ensureNotifyPermission());
            setSettings({ notifications: ok });
            if (on && !ok) notify.error("Notification permission was denied");
          }}
        />
      </Group>

      <Group
        wide
        bare={!info.data}
        title="Data locations"
        right={!info.data
          ? info.error ? <ErrorState message={info.error} onRetry={info.reload} /> : <Loading label="Finding your data…" />
          : !info.data.rootExists && (
            <Status tone="warn">
              The ~/.claude folder wasn't found. If it lives somewhere else, point the <code className="text-xs">CIPHER_CLAUDE_DIR</code> environment variable at it.
            </Status>
          )}
      >
        {locations.map((l) => (
          <Setting
            key={l.label}
            label={l.label}
            side={
              <>
                {l.path && (
                  <IconButton title={`Open ${l.label} in file explorer`} onClick={() => withToast(api.openPath(l.path!), { error: "Couldn't open location" })}>
                    <FolderOpen />
                  </IconButton>
                )}
                {!l.exists && <Status tone="warn">Not found</Status>}
              </>
            }
          >
            <code className="selectable min-w-0 text-xs [overflow-wrap:anywhere]">{l.path ?? "—"}</code>
          </Setting>
        ))}
      </Group>

      <Group wide title="Estimated cost">
        <Setting label="For reference only" help="With a subscription you aren't billed per token. This is a rough signal of where tokens go." note="The rates are in src-tauri/src/pricing.rs.">
          {usage.data ? (
            <table className="tbl">
              <thead>
                <tr><th>Model</th><th className="num">Tokens</th><th className="num">If billed at API list prices</th></tr>
              </thead>
              <tbody>
                {usage.data.byModel.map((m) => (
                  <tr key={m.model}>
                    <td title={m.model}>{prettyModel(m.model)}</td>
                    <td className="num">{formatCompact(tokenTotal(m.tokens))}</td>
                    <td className="num">{formatCost(m.costUsd)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="font-semibold">
                <tr>
                  <td>All models</td>
                  <td className="num">{formatCompact(tokenTotal(usage.data.tokens))}</td>
                  <td className="num">{formatCost(usage.data.totalCost)}</td>
                </tr>
              </tfoot>
            </table>
          ) : usage.error ? (
            <Status tone="bad"><span className="selectable">Token use couldn't load: {usage.error}</span> <TryAgain onRetry={usage.reload} /></Status>
          ) : (
            <Status><Spinner className="mr-2 inline" />Counting tokens…</Status>
          )}
        </Setting>
      </Group>

      <Group wide title="About">
        <Setting
          label={`cipherManager v${version}`}
          help="A dashboard for all your Claude Code projects: usage analytics, transcript browsing, full-text search, daily recaps and disk cleanup. Runs as a desktop app or a local server. History is read locally from the folders of Claude Code, Codex and Antigravity."
        >
          <Button title="Read the data locations and the token use again" onClick={() => { info.reload(); usage.reload(); }}>Reload</Button>
        </Setting>
      </Group>
    </>
  );
}

function Desktop() {
  const { data, reload } = useAsync(() => api.getAutostart(), []);
  const settings = useSettings();
  return (
    <Group title="Desktop">
      <SwitchSetting
        label="Launch at login"
        help="Starts cipherManager when you sign in to Windows, so reminders and automations always run."
        note="Closing the window hides it in the system tray; to exit, use Quit in the tray menu."
        checked={!!data}
        onChange={(on) => void withToast(api.setAutostart(on).then(reload), { error: "Couldn't update autostart" })}
      />
      <SwitchSetting
        label="Global search hotkey (Ctrl+Alt+Space)"
        help="Opens universal search from any app: sessions, vault notes, projects, documents, local files and installed apps in one list."
        note="Turn it off if another launcher already owns the combination."
        checked={settings.paletteHotkey}
        onChange={(paletteHotkey) => setSettings({ paletteHotkey })}
      />
      <SwitchSetting
        label="Screenshot hotkey (Ctrl+Alt+S)"
        help="Drag a region from anywhere. The capture lands on your clipboard and in the Screenshots folder."
        checked={settings.shotHotkey}
        onChange={(shotHotkey) => setSettings({ shotHotkey })}
      />
    </Group>
  );
}

// ---------------------------------------------------------------------------
// AI & agents
// ---------------------------------------------------------------------------

function Ai({ claudeRoot }: { claudeRoot?: string | null }) {
  const settings = useSettings();
  const { provider } = settings;
  const meta = providerMeta(provider);
  return (
    <>
      <Group wide title="AI provider" about="Ask Cipher, daily recaps and the rundown all use it.">
        <Setting
          id="provider"
          label="Provider"
          help="Cipher can use app tools with Anthropic, OpenAI and Gemini."
        note="A compatible endpoint needs a model and a server that support native function calling; what it can't do appears as an error in the conversation."
        >
          <select id="provider" aria-describedby="provider-help provider-help-more" value={provider} onChange={(e) => setSettings({ provider: e.target.value as ProviderId })} className="field">
            {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </Setting>
        <SecretSetting
          key={provider}
          id={providerKeyId(provider)}
          label={meta.keyLabel}
          help="Kept in this PC's credential store and sent directly to the provider."
          placeholder={meta.keyPlaceholder}
          legacy={settings.apiKeys[provider]}
          onClearLegacy={() => setApiKey(provider, "")}
        />
        {meta.needsBaseUrl && (
          <TextSetting mono label="Base URL" value={settings.baseUrl} onChange={(baseUrl) => setSettings({ baseUrl })} placeholder="http://localhost:11434/v1" />
        )}
        <TextSetting label="Model" help={meta.modelHint} value={settings.models[provider]} onChange={(model) => setModel(provider, model)} mono />
      </Group>

      <Group
        wide
        title="Acting mode"
        about={<>Lets the Skills page run workflows by starting a real headless <code className="text-xs">claude -p</code> process. Off by default: nothing runs on this PC until you turn it on.<span className="sr-only"> Enable running skills</span></>}
        control={<Light label="Enable running skills" describedBy="acting-help" checked={settings.actingMode} onChange={(actingMode) => setSettings({ actingMode })} />}
        note="Each run shows the exact prompt and working folder before it starts, and streams its output into Jobs."
        noteId="acting-help"
      >
        {settings.actingMode && (
          <>
            <TextSetting label="Claude CLI binary" value={settings.claudeBin} onChange={(claudeBin) => setSettings({ claudeBin })} placeholder="claude" mono />
            <TextSetting
              mono
              label="Working folder"
              help="Point it at a vault or project for skills that read or write files."
              note="Your ~/.claude folder unless you set another."
              value={settings.workDir}
              onChange={(workDir) => setSettings({ workDir })}
              placeholder={claudeRoot ?? "~/.claude"}
            />
            <TextSetting
              mono
              label="Extra CLI arguments (advanced)"
              help={<>Passed on to <code className="text-xs">claude -p</code>.</>}
              note="Headless runs can't answer permission prompts, so set an allowed-tools or permission-mode flag if a skill needs tools."
              value={settings.claudeArgs}
              onChange={(claudeArgs) => setSettings({ claudeArgs })}
              placeholder="--permission-mode acceptEdits"
            />
            <SwitchSetting
              label="Auto-promote harvested memory"
              help="New notes the memory harvest proposes land in the vault as soon as the run finishes, with sources and redaction kept."
        note="Rewrites of an existing note still wait in the Memory inbox. Off (the default): every proposal waits there for your review."
              checked={settings.memoryAutoPromote}
              onChange={(memoryAutoPromote) => setSettings({ memoryAutoPromote })}
            />
          </>
        )}
      </Group>
    </>
  );
}

// ---------------------------------------------------------------------------
// Calendar & tasks
// ---------------------------------------------------------------------------

const feedList = (text: string) => text.split("\n").map((s) => s.trim()).filter(Boolean);

function CalendarAndTasks() {
  const settings = useSettings();
  // What you type stays as typed while it means the saved feeds. Without this, Enter could not start a new line.
  const [typed, setTyped] = useState("");
  const saved = settings.icsUrls.join("\n");
  return (
    <>
      <Group wide title="Calendar" about="For Calendar & tasks and Today. Until you add a calendar feed or an Asana token, they show sample data. Everything is stored on this PC.">
        <TextSetting label="Your name" help="For meeting notes: to find your own action items and to name the speakers." value={settings.deckName} onChange={(deckName) => setSettings({ deckName })} placeholder="e.g. Alex" />
        <Setting id="feeds" label="Calendar feeds" help="Published ICS addresses, one per line.">
          <textarea
            id="feeds"
            aria-describedby="feeds-help"
            rows={3}
            value={feedList(typed).join("\n") === saved ? typed : saved}
            onChange={(e) => {
              setTyped(e.target.value);
              setSettings({ icsUrls: feedList(e.target.value) });
            }}
            placeholder="https://outlook.office365.com/owa/calendar/…/calendar.ics"
            className="field mono resize-y"
          />
        </Setting>
        <TextSetting
          type="time"
          label="Daily digest"
          help="One desktop notification at this time with the shape of the day: meetings, due, overdue."
        note="Clear the field to turn it off."
          value={settings.digestTime}
          onChange={(digestTime) => {
            setSettings({ digestTime });
            if (digestTime) void ensureNotifyPermission();
          }}
          className="max-w-36"
        />
        <TextSetting
          type="time"
          label="End-of-day recap"
          help="On weekdays at this time: what's still due, and your next meeting."
        note="Clear the field to turn it off."
          value={settings.recapTime}
          onChange={(recapTime) => {
            setSettings({ recapTime });
            if (recapTime) void ensureNotifyPermission();
          }}
          className="max-w-36"
        />
      </Group>

      <Group wide title="Tasks (Asana)">
        <SecretSetting
          id="asana-token"
          label="Asana personal access token"
          help="The token alone gets you My Tasks, including overdue ones."
          placeholder="1/1234…"
          legacy={settings.asanaToken}
          onClearLegacy={() => setSettings({ asanaToken: "" })}
        />
        <TextSetting label="Project GID (optional)" help="Gets the tasks of this one project instead." value={settings.asanaProject} onChange={(v) => setSettings({ asanaProject: v.trim() })} placeholder="blank = My Tasks" />
        <TextSetting label="Workspace GID (optional)" value={settings.asanaWorkspace} onChange={(v) => setSettings({ asanaWorkspace: v.trim() })} placeholder="blank = automatic" />
        <TextSetting label="Your name in Asana (optional)" help="As it appears on tasks. Adds an “Only mine” switch to the task list." value={settings.asanaMe} onChange={(asanaMe) => setSettings({ asanaMe })} />
        <SwitchSetting
          label="Open tasks in the Asana desktop app"
          help="Uses an asanadesktop:// link, in the desktop app only."
        note="Turn it off to open tasks in your browser."
          checked={settings.asanaOpenInApp}
          onChange={(asanaOpenInApp) => setSettings({ asanaOpenInApp })}
        />
        <WordListSetting
          label="Hidden tags"
          help="Tasks with any of these tags are left out of Calendar & tasks. You can also hide a tag from a task's detail."
          items={settings.hiddenTags}
          onToggle={toggleHiddenTag}
          placeholder="Tag name, e.g. waiting"
          prefix="#"
        />
        <WordListSetting
          label="Hidden fields"
          help="Custom fields left out of the task list. A task's detail still shows them, with a switch for each."
          items={settings.hiddenFields}
          onToggle={toggleHiddenField}
          placeholder="Field name, e.g. Priority"
        />
      </Group>

      <Group title="Meetings">
        <SwitchSetting
          label="Open meetings in desktop apps"
          help="Join links open in Zoom (zoommtg://) or Teams (msteams:) when installed."
        note="Others, such as Google Meet, always open in the browser."
          checked={settings.meetingsOpenInApp}
          onChange={(meetingsOpenInApp) => setSettings({ meetingsOpenInApp })}
        />
        <SwitchSetting
          label="Meeting reminders"
          help="A desktop notification about 2 minutes before each meeting, while the app is open. Click it to join."
          checked={settings.meetingReminders}
          onChange={(meetingReminders) => {
            setSettings({ meetingReminders });
            if (meetingReminders) void ensureNotifyPermission();
          }}
        />
        <SwitchSetting
          label="Auto-record meetings"
          help="Starts the meeting recorder (microphone and system audio) when a calendar meeting begins, while the app is open."
        note="If the meeting runs long, it goes on until about 2 minutes of silence, at most 30 minutes past the scheduled end. The transcript note is filed in your vault."
          checked={settings.autoRecordMeetings}
          onChange={(autoRecordMeetings) => setSettings({ autoRecordMeetings })}
        />
        <SwitchSetting
          label="Record screen during meetings"
          help="Pick a window; AI notes what's shown."
          checked={settings.meetingScreenRec}
          onChange={(meetingScreenRec) => setSettings({ meetingScreenRec })}
        />
        {isTauri() && <TestCapture />}
      </Group>
    </>
  );
}

/** 5-second sample recording of a chosen window, then opens the mp4 — proves
 * capture works (e.g. GPU-composited Teams) before a real meeting depends on it. */
function TestCapture() {
  const [windows, setWindows] = useState<CaptureWindow[] | null>(null);
  const [phase, setPhase] = useState<"idle" | "listing" | "recording" | "assembling">("idle");
  const [left, setLeft] = useState(0);

  async function begin() {
    setPhase("listing");
    try {
      const ws = await api.listCaptureWindows();
      if (!ws.length) {
        notify.error("No capturable windows found.");
        return;
      }
      setWindows(ws);
    } catch (e) {
      notify.error(`Couldn't list windows: ${messageOf(e)}`);
    } finally {
      setPhase("idle");
    }
  }

  async function pick(title: string | null) {
    setWindows(null);
    if (!title) return;
    try {
      setPhase("recording");
      await api.startScreenRecord(title);
      for (let i = 5; i > 0; i--) {
        setLeft(i);
        await new Promise((r) => setTimeout(r, 1000));
      }
      setPhase("assembling");
      const path = await api.stopScreenRecord();
      if (!path) throw new Error("capture produced no frames");
      notify.success(`Test clip saved. Opening ${path}`);
      await api.openPath(path);
    } catch (e) {
      notify.error(`Test capture failed: ${messageOf(e)}`);
    } finally {
      setPhase("idle");
      setLeft(0);
    }
  }

  return (
    <Setting
      label="Test video capture"
      help="Records the window you pick for 5 seconds, then opens the clip."
      side={
        <Button onClick={() => void begin()} disabled={phase !== "idle"}>
          {phase === "recording" ? `Recording… ${left}` : phase === "assembling" ? "Assembling…" : phase === "listing" ? "Listing windows…" : "Choose a window…"}
        </Button>
      }
    >
      {windows && <WindowPicker title="Which window should be recorded?" windows={windows} cancelLabel="Cancel" onPick={(t) => void pick(t)} onClose={() => void pick(null)} />}
    </Setting>
  );
}

// ---------------------------------------------------------------------------
// Knowledge
// ---------------------------------------------------------------------------

function Knowledge() {
  const settings = useSettings();
  const present = useSecretPresence();
  const [indexing, setIndexing] = useState(false);
  const vault = settings.vaultDir.trim();
  const stateUrl = settings.ccxStateUrl.trim();
  const missing = !isTauri()
    ? "Available in the desktop app only."
    : !vault
      ? "Set the vault folder above to enable sync."
      : !stateUrl
        ? "Set the WebDAV state URL above to enable sync."
        : !present["ccx-webdav-basic"] && "Enter the user and password above to enable sync.";

  const sync = useRun({
    label: "Sync now",
    busy: "Syncing…",
    disabled: !!missing,
    run: async () => {
      const r = await api.codexSync(codexOutDir(vault), stateUrl);
      markCodexSynced();
      return (
        `${r.books} book(s), ${r.notebooks} notebook(s): ` +
        (r.written.length ? `${r.written.length} file(s) updated` : "all up to date") +
        (r.skipped ? ` (${r.skipped} without annotations skipped)` : "")
      );
    },
  });

  async function buildIndex() {
    setIndexing(true);
    try {
      await api.semanticSearch(
        notesRoot(),
        settings.embeddingsUrl.trim(),
        embeddingsKey(),
        settings.embeddingsModel.trim() || "nomic-embed-text",
        "", // empty query = just (re)build the index
        1
      );
      notify.success("Vault indexed. Recall history now searches by meaning.");
    } catch (e) {
      notify.error(e);
    } finally {
      setIndexing(false);
    }
  }

  return (
    <>
      <Group wide title="Folders">
        <TextSetting
          mono
          label="Vault folder"
          help="Markdown notes and reports, such as an Obsidian vault. Browse it on the Knowledge page."
        note="Skill runs, meeting notes, semantic recall, CipherCodex sync and the cloud snapshot all read or write here. If the folder is in a Git repository, the app commits and pushes that whole repository."
          value={settings.vaultDir}
          onChange={(vaultDir) => setSettings({ vaultDir })}
          placeholder="e.g. D:\notes"
        />
        <TextSetting
          mono
          label="Your notes folder"
          help="For example the whole Obsidian vault that the folder above sits in. Ask, voice recall, search and meeting prep read every note in it, including ones you wrote by hand."
        note="Nothing is ever written to it; reports still go to the vault folder. Index again below after changing it."
          value={settings.notesDir}
          onChange={(notesDir) => setSettings({ notesDir })}
          placeholder="blank = same as the vault folder"
        />
      </Group>

      <Group
        wide
        title="Semantic recall (embeddings)"
        about="Concept search over your notes for the Recall history page: “how did we decide X?” finds notes that never use those words."
      >
        <TextSetting
          mono
          label="Embeddings base URL"
          help={<>An OpenAI-compatible endpoint. Ollama on your GPU works well (<code className="text-xs">ollama pull nomic-embed-text</code>).</>}
          note="Blank means keyword search only. It gets your AI provider's key only if it is that provider's own server."
          value={settings.embeddingsUrl}
          onChange={(embeddingsUrl) => setSettings({ embeddingsUrl })}
          placeholder="http://localhost:11434/v1"
        />
        <TextSetting label="Model" value={settings.embeddingsModel} onChange={(embeddingsModel) => setSettings({ embeddingsModel })} placeholder="nomic-embed-text" mono />
        {settings.embeddingsUrl.trim() !== "" && notesRoot() !== "" && (
          <Setting label="Index">
            <Button onClick={() => void buildIndex()} disabled={indexing}>{indexing ? "Indexing vault…" : "Index vault now"}</Button>
          </Setting>
        )}
      </Group>

      <Group wide title="CipherCodex reading notes" about="Syncs book highlights, notes and recognized handwriting into the vault.">
        <TextSetting mono type="url" label="WebDAV state URL" help="Your CipherCodex state folder, over HTTPS." value={settings.ccxStateUrl} onChange={(ccxStateUrl) => setSettings({ ccxStateUrl })} placeholder="https://sync.example.com/ccx/state/" />
        <SecretSetting id="ccx-webdav-basic" label="WebDAV user and password" help="Written as user:password. Kept in the OS credential store." placeholder="user:password" encode={btoa} />
        <Setting label="Sync" help="Writes reading notes into the vault's output/codex/ folder. Also runs once a day." note={missing} side={sync.result}>{sync.button}</Setting>
      </Group>
    </>
  );
}

// ---------------------------------------------------------------------------
// Voice & writing
// ---------------------------------------------------------------------------

function VoiceAndWriting() {
  const settings = useSettings();
  return (
    <>
      <Group wide title="Read-aloud voice" about="Used for read-aloud and the rundown.">
        <Setting
          id="engine"
          label="Engine"
          help="ElevenLabs is reached through the app, and its key is stored on this PC."
          side={<Button onClick={() => speak("tts-test", "This is your cipher Manager voice, reading aloud.")}><Volume2 /> Test voice</Button>}
        >
          <select id="engine" aria-describedby="engine-help" value={settings.ttsEngine} onChange={(e) => setSettings({ ttsEngine: e.target.value as AppSettings["ttsEngine"] })} className="field">
            <option value="web">Web Speech (local, built in)</option>
            <option value="elevenlabs">ElevenLabs</option>
          </select>
        </Setting>
        {settings.ttsEngine === "elevenlabs" && (
          <>
            <SecretSetting id="eleven-api-key" label="ElevenLabs API key" placeholder="sk_…" legacy={settings.elevenApiKey} onClearLegacy={() => setSettings({ elevenApiKey: "" })} />
            <TextSetting label="Voice ID" help="From your ElevenLabs dashboard." value={settings.elevenVoiceId} onChange={(v) => setSettings({ elevenVoiceId: v.trim() })} placeholder="21m00Tcm4TlvDq8ikWAM" mono />
            <TextSetting label="Model" help="eleven_turbo_v2_5 (fast) or eleven_multilingual_v2 (quality)." value={settings.elevenModel} onChange={(v) => setSettings({ elevenModel: v.trim() })} placeholder="eleven_turbo_v2_5" mono />
          </>
        )}
      </Group>

      <Group
        wide
        title="Voice assistant (wake word)"
        about="Say the wake word, then a command: start recordings, run scripts, add to-dos, read the agenda, control Home Assistant. Anything else becomes a Claude job."
        note="It runs in the desktop app only, needs an ElevenLabs or OpenAI key to transcribe commands, and pauses itself during meeting recordings."
      >
        <SwitchSetting label="Always listen while the app runs" checked={settings.voiceEnabled} onChange={(voiceEnabled) => setSettings({ voiceEnabled })} />
        <SwitchSetting label="Push-to-talk hotkey (Ctrl+Alt+C)" help="The Stream Deck key works either way." checked={settings.pttHotkey} onChange={(pttHotkey) => setSettings({ pttHotkey })} />
        <SecretSetting id="picovoice-key" label="Picovoice AccessKey" help="Free, from console.picovoice.ai." legacy={settings.picovoiceKey} onClearLegacy={() => setSettings({ picovoiceKey: "" })} />
        <TextSetting
          mono
          label="Wake keyword file (.ppn)"
          help="Train a custom “Cipher” keyword on the Picovoice console and point at the downloaded file."
          value={settings.wakeKeywordPath}
          onChange={(wakeKeywordPath) => setSettings({ wakeKeywordPath })}
          placeholder="blank = built-in “Computer”"
        />
      </Group>

      <Whisperx />

      {isTauri() && <Scribe />}
    </>
  );
}

const CONTAINER = {
  running: { tone: undefined, text: "Running" },
  stopped: { tone: undefined, text: "Stopped" },
  missing: { tone: "bad", text: "Container missing" },
  "docker off": { tone: "warn", text: "Docker is off" },
  unknown: { tone: undefined, text: "State unknown" },
} as const;

/** Local WhisperX (GPU) — meeting transcription on this machine's card.
 * The container starts for a transcription and stops after, so the GPU is
 * free for games the rest of the time; buttons here control it manually. */
function Whisperx() {
  const settings = useSettings();
  const [status, setStatus] = useState<keyof typeof CONTAINER>("unknown");
  const [busy, setBusy] = useState(false);
  const name = settings.whisperxContainer.trim();
  const configured = settings.whisperxUrl.trim() !== "";

  async function refresh() {
    if (!name) return;
    try {
      const s = await api.dockerContainer(name, "status");
      setStatus(!s.daemonUp ? "docker off" : !s.exists ? "missing" : s.running ? "running" : "stopped");
    } catch {
      setStatus("unknown");
    }
  }
  useEffect(() => {
    if (configured) void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, configured]);

  async function act(action: "start" | "stop") {
    setBusy(true);
    try {
      const s = await api.dockerContainer(name, action);
      setStatus(!s.daemonUp ? "docker off" : !s.exists ? "missing" : s.running ? "running" : "stopped");
      notify.success(action === "start" ? "WhisperX is starting. The model loads in about a minute." : "WhisperX stopped, GPU freed.");
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Group
      wide
      title="Local WhisperX (GPU)"
      about="Meeting transcription and diarization (who said what) on your own GPU, free and private. When a URL is set, it takes priority over cloud transcription."
      note="The docker container starts by itself for each transcription and stops afterwards, so the GPU stays free for games."
    >
      <TextSetting mono label="Service URL" help="Blank means off." value={settings.whisperxUrl} onChange={(whisperxUrl) => setSettings({ whisperxUrl })} placeholder="http://localhost:9000" />
      <TextSetting label="Docker container" value={settings.whisperxContainer} onChange={(whisperxContainer) => setSettings({ whisperxContainer })} placeholder="whisperx-whisperx-1" mono />
      {configured && (
        <Setting
          label="State"
          side={
            <>
              {status === "running" ? (
                <Button onClick={() => void act("stop")} disabled={busy}>Stop</Button>
              ) : (
                <Button onClick={() => void act("start")} disabled={busy}>Start</Button>
              )}
              <Button variant="ghost" onClick={() => void refresh()} disabled={busy}>Refresh</Button>
            </>
          }
        >
          {CONTAINER[status].tone ? <Status tone={CONTAINER[status].tone}>{CONTAINER[status].text}</Status> : <Lamp on={status === "running"}>{CONTAINER[status].text}</Lamp>}
        </Setting>
      )}
    </Group>
  );
}

function LevelSelect({ label, value, onChange }: { label: string; value: ScribeCheckLevel; onChange: (level: ScribeCheckLevel) => void }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as ScribeCheckLevel)} className="field">
      <option value="spelling">Spelling only</option>
      <option value="grammar">Spelling and grammar</option>
      <option value="all">Spelling, grammar and style</option>
    </select>
  );
}

/** System-wide grammar checking + AI rewrite (CipherScribe fold-in): live
 * docking nib, Ctrl+Alt+G/R global hotkeys, and the tray's Check/Rewrite
 * text entries all read this config. Rust never reads settings, so
 * `ScribeRunner` (App.tsx) is what actually pushes this to the backend —
 * these groups only edit the settings it watches. */
function Scribe() {
  const settings = useSettings();
  const [levelExe, setLevelExe] = useState("");
  const [level, setLevel] = useState<ScribeCheckLevel>("grammar");
  const ping = useRun({ label: "Test", busy: "Testing…", failed: "Test failed", run: () => api.scribePing(settings.scribeEndpoint, secretRef("scribe-token"), settings.scribeLanguage) });

  return (
    <>
      <Group wide title="Scribe" about="Grammar checking and AI rewriting in every app, taken over from the CipherScribe tray app. It runs against your own LanguageTool and rewrite endpoint.">
        <TextSetting mono label="Endpoint" value={settings.scribeEndpoint} onChange={(scribeEndpoint) => setSettings({ scribeEndpoint })} placeholder="https://scribe.example.com" />
        <SecretSetting id="scribe-token" label="Scribe token" placeholder="Bearer token" />
        <TextSetting label="Language" value={settings.scribeLanguage} onChange={(scribeLanguage) => setSettings({ scribeLanguage })} placeholder="en-US" className="max-w-36" />
        <Setting id="rewrite-style" label="Rewrite style (Ctrl+Alt+R)">
          <select id="rewrite-style" value={settings.scribeRewriteStyle} onChange={(e) => setSettings({ scribeRewriteStyle: e.target.value as AppSettings["scribeRewriteStyle"] })} className="field">
            {REWRITE_STYLES.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
          </select>
        </Setting>
        <Setting label="Connection" help="Sends a fixed sentence through the check endpoint and back." side={ping.result}>{ping.button}</Setting>
      </Group>

      <Group title="Scribe while you type">
        <SwitchSetting
          label="Live docking nib"
          help="Checks as you type and sits beside the focused field when there's room."
        note="Alt-drag the indicator to move it; positions are saved per app. Right-click hides it for 15 minutes while checking continues."
          checked={settings.scribeNib}
          onChange={(scribeNib) => setSettings({ scribeNib })}
        />
        <SwitchSetting
          label="Quiet indicator"
          help="Shows the indicator only for suggestions or errors. Checking continues while it is hidden."
          checked={settings.scribeQuietMode}
          onChange={(scribeQuietMode) => setSettings({ scribeQuietMode })}
        />
        <SwitchSetting
          label="Global hotkeys"
          help="Ctrl+Alt+G checks and Ctrl+Alt+R rewrites whatever is focused, from any app."
        note="Check text and Rewrite text in the tray menu work either way."
          checked={settings.scribeHotkeys}
          onChange={(scribeHotkeys) => setSettings({ scribeHotkeys })}
        />
        <SwitchSetting
          label="Pause during fullscreen apps"
          help="Skips live checking while a fullscreen app or game is in front."
          checked={settings.scribeIgnoreFullscreen}
          onChange={(scribeIgnoreFullscreen) => setSettings({ scribeIgnoreFullscreen })}
        />
      </Group>

      <Group wide title="Scribe exceptions">
        <WordListSetting
          label="Disabled apps"
          help="Live checking is off in these apps, named by their exe file. “Turn off for…” in the suggestions panel adds here too."
          items={settings.scribeDisabledApps}
          onToggle={toggleScribeDisabledApp}
          placeholder="e.g. notepad.exe"
          actionLabel="Turn off"
          removeLabel="Turn on again"
        />
        <WordListSetting
          label="Personal dictionary"
          help="Names and technical words that are spelled right. Click a saved word to remove it."
          items={settings.scribeDictionary}
          onToggle={toggleScribeDictionary}
          placeholder="One word, e.g. CipherScribe"
          actionLabel="Add"
          removeLabel="Remove word"
          isValid={(value) => !!scribeWord(value)}
        />
        <WordListSetting
          label="Remembered rule ignores"
          help="Ignore rule in the suggestions panel adds here. Click a rule to restore its suggestions."
          items={settings.scribeIgnoredRules}
          onToggle={toggleScribeIgnoredRule}
          placeholder="LanguageTool rule ID"
          actionLabel="Ignore"
          removeLabel="Restore rule"
          caseSensitive
          isValid={(value) => !!scribeRule(value)}
        />
        <Setting
          id="level-exe"
          label="Checking levels by app"
          help="Apps normally get spelling, grammar and style suggestions. Override an app here or in its suggestions panel."
          side={<Button disabled={!scribeExe(levelExe)} onClick={() => { saveScribePreference({ kind: "level", exe: levelExe, level }); setLevelExe(""); }}>Save</Button>}
          below={Object.entries(settings.scribeAppLevels).map(([exe, saved]) => (
            <div key={exe} className="flex basis-full flex-wrap items-center gap-x-2.5 gap-y-1">
              <span className="basis-full truncate" title={exe}>{exe}</span>
              <div className="min-w-0 flex-1"><LevelSelect label={`Checking level for ${exe}`} value={saved} onChange={(next) => saveScribePreference({ kind: "level", exe, level: next })} /></div>
              <Button variant="ghost" aria-label={`Reset checking level for ${exe}`} onClick={() => saveScribePreference({ kind: "level", exe, level: null })}>Reset</Button>
            </div>
          ))}
        >
          <input id="level-exe" type="text" aria-label="App for checking level" aria-describedby="level-exe-help" value={levelExe} onChange={(e) => setLevelExe(e.target.value)} placeholder="notepad.exe" className="field" />
          <LevelSelect label="Checking level" value={level} onChange={setLevel} />
        </Setting>
      </Group>
    </>
  );
}

// ---------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------

function PatchrookConnection() {
  const id = useId();
  const saved = usePatchrookUrl();
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const value = draft ?? saved ?? "";
  const invalid = value !== "" && !patchrookOrigin(value);
  const changed = value !== saved;
  const help = "Use the HTTPS root address ending in .ts.net:8443/. Leave it blank to disconnect this desktop.";
  const note = invalid && <span role="alert" className="text-error">Enter a Tailscale HTTPS address on port 8443 without credentials, a subpath, a query or a fragment.</span>;

  async function save() {
    if (busy || invalid || !changed || saved === null) return;
    setBusy(true);
    try {
      await savePatchrookUrl(value);
      setDraft(null);
      notify.success(value ? "Patchrook dashboard saved on this desktop." : "Patchrook dashboard removed from this desktop.");
    } catch {
      notify.error("Couldn’t save the Patchrook dashboard URL on this desktop.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Group wide title="Patchrook"
      about="Sign in to Tailscale on this desktop as the Patchrook owner. Tailscale Serve authenticates the connection. Manage reviews in the external dashboard."
      right={saved && !changed && <Button type="button" onClick={() => openPatchrook(saved)}>Open Patchrook dashboard</Button>}
    >
      <Setting id={id} label="Patchrook dashboard URL" help={help} note={note}
        form={{ noValidate: true, onSubmit: event => { event.preventDefault(); void save(); } }}
        side={<Button type="submit" disabled={saved === null || busy || invalid || !changed}>{busy ? "Saving…" : "Save"}</Button>}
      >
        <input id={id} className="field" value={value} onChange={event => setDraft(event.target.value)}
          disabled={saved === null} readOnly={busy} spellCheck={false} autoComplete="off" inputMode="url"
          aria-invalid={invalid} aria-describedby={saidOf(id, help, note)} />
      </Setting>
    </Group>
  );
}

function Connections() {
  const settings = useSettings();
  const [connecting, setConnecting] = useState<"twitch" | "youtube" | null>(null);

  async function connectOAuth(which: "twitch" | "youtube") {
    try {
      setConnecting(which);
      if (which === "twitch") {
        if (!settings.twitchClientId || !keyConfigured("twitch-client-secret", settings.twitchClientSecret)) {
          throw new Error("Enter your Twitch client ID and secret first.");
        }
        const t = await oauthLogin(
          TWITCH_OAUTH,
          settings.twitchClientId,
          keyRef("twitch-client-secret", settings.twitchClientSecret)
        );
        await vaultSet("twitch-refresh-token", t.refresh_token); // vault, not settings
      } else {
        if (!settings.googleClientId || !keyConfigured("google-client-secret", settings.googleClientSecret)) {
          throw new Error("Enter your Google OAuth client ID and secret first.");
        }
        const t = await oauthLogin(
          GOOGLE_OAUTH,
          settings.googleClientId,
          keyRef("google-client-secret", settings.googleClientSecret)
        );
        if (!t.refresh_token) {
          throw new Error(
            "Google returned no refresh token. Remove cipherManager at myaccount.google.com/permissions, then reconnect."
          );
        }
        await vaultSet("youtube-refresh-token", t.refresh_token);
      }
      notify.success("Connected. Your stats will show on the Usage page.");
    } catch (e) {
      notify.error(e);
    } finally {
      setConnecting(null);
    }
  }

  return (
    <>
      {isPatchrookDesktop() && <PatchrookConnection />}
      <Group wide title="Creator stats: YouTube" about="Optional. Shows your channel's stats on the Usage page. Keys are stored on this PC and sent only to YouTube.">
        <SecretSetting id="youtube-api-key" label="YouTube API key" help="A Data API v3 key from the Google Cloud console, no OAuth." placeholder="AIza…" legacy={settings.youtubeApiKey} onClearLegacy={() => setSettings({ youtubeApiKey: "" })} />
        <TextSetting label="YouTube channel" help="@handle or UC… id" value={settings.youtubeChannel} onChange={(v) => setSettings({ youtubeChannel: v.trim() })} placeholder="@yourhandle" />
        <TextSetting mono label="Google OAuth client ID (Desktop)" value={settings.googleClientId} onChange={(v) => setSettings({ googleClientId: v.trim() })} placeholder="…apps.googleusercontent.com" />
        <SecretSetting id="google-client-secret" label="Google OAuth client secret" legacy={settings.googleClientSecret} onClearLegacy={() => setSettings({ googleClientSecret: "" })} />
        <Account
          name="YouTube"
          help="Connect it for watch time. This opens a browser sign-in once; the sign-in is stored on this PC."
          leaving="Watch time stops showing on the Usage page until you connect again."
          tokenId="youtube-refresh-token"
          legacy={settings.youtubeRefreshToken}
          onClearLegacy={() => setSettings({ youtubeRefreshToken: "" })}
          busy={connecting !== null}
          waiting={connecting === "youtube"}
          onConnect={() => void connectOAuth("youtube")}
        />
      </Group>

      <Group wide title="Creator stats: Twitch" about="Optional. Shows your channel's stats on the Usage page. Needs an application's client ID and secret from dev.twitch.tv/console, which are stored on this PC and sent only to Twitch.">
        <TextSetting label="Twitch client ID" value={settings.twitchClientId} onChange={(v) => setSettings({ twitchClientId: v.trim() })} mono />
        <SecretSetting id="twitch-client-secret" label="Twitch client secret" legacy={settings.twitchClientSecret} onClearLegacy={() => setSettings({ twitchClientSecret: "" })} />
        <TextSetting label="Twitch channel login" value={settings.twitchLogin} onChange={(v) => setSettings({ twitchLogin: v.trim() })} placeholder="your-channel" />
        <Account
          name="Twitch"
          help="Connect it for follower and subscriber counts. This opens a browser sign-in once; the sign-in is stored on this PC."
          leaving="Follower and subscriber counts, and clipping your live stream, stop until you connect again."
          tokenId="twitch-refresh-token"
          legacy={settings.twitchRefreshToken}
          onClearLegacy={() => setSettings({ twitchRefreshToken: "" })}
          busy={connecting !== null}
          waiting={connecting === "twitch"}
          onConnect={() => void connectOAuth("twitch")}
        />
      </Group>

      <HomeAssistant />

      <G2Pairing />
    </>
  );
}

/** Whether a platform's sign-in is stored, and the buttons for it. The token lives in the credential store. */
function Account({ name, help, leaving, tokenId, legacy, onClearLegacy, busy, waiting, onConnect }: {
  name: string;
  help: string;
  leaving: string;
  tokenId: string;
  legacy: string;
  onClearLegacy: () => void;
  busy: boolean;
  waiting: boolean;
  onConnect: () => void;
}) {
  const known = tokenId in useSecretPresence();
  const connected = keyConfigured(tokenId, legacy);

  async function disconnect() {
    try {
      await vaultDelete(tokenId);
      onClearLegacy();
    } catch (e) {
      notify.error(`Couldn't disconnect: ${messageOf(e)}`);
    }
  }

  return (
    <Setting
      label={`Your ${name} account`}
      help={help}
      side={
        <>
          <Button onClick={onConnect} disabled={!isTauri() || busy}>{waiting ? "Waiting for browser…" : connected ? <>Reconnect<span className="sr-only"> {name}</span></> : `Connect ${name}`}</Button>
          {connected && (
            <AskFirst label="Disconnect" title={`Disconnect ${name}?`} confirm="Disconnect" disabled={!isTauri() || busy} onConfirm={() => void disconnect()}>
              {leaving}
            </AskFirst>
          )}
        </>
      }
      note={!isTauri() && "Available in the desktop app only."}
    >
      {(known || connected) && <Lamp on={connected}>{connected ? "Connected" : "Not connected"}</Lamp>}
    </Setting>
  );
}

/** Home Assistant: the voice assistant controls it, and the entities picked here
 * show on the Calendar & tasks page. */
function HomeAssistant() {
  const settings = useSettings();
  const url = settings.haUrl.trim();
  // All entities, fetched on first focus so the Echo fields can suggest ids.
  const [notifiers, setNotifiers] = useState<HaEntity[] | null>(null);
  const loadNotifiers = () => {
    if (notifiers || !url) return;
    api
      .haStates(url, keyRef("ha-token", settings.haToken), [])
      .then(setNotifiers)
      .catch(() => {}); // suggestions only — typing the id still works
  };
  const echo = useRun({
    label: "Test",
    busy: "Testing…",
    failed: "Announcement failed",
    disabled: !url || !settings.haAnnounceEntity.trim(),
    run: async () => {
      await (await import("../lib/echo")).announceEcho("Cipher Manager announcements are working.");
      return "Sent. Listen for the Echo.";
    },
  });
  const suggest = (...domains: string[]) =>
    notifiers?.filter((e) => domains.includes(e.domain)).map((e) => <option key={e.id} value={e.id}>{e.name}</option>);

  return (
    <Group wide title="Home Assistant" about="Lets the voice assistant control your home, and puts the entities you choose on the Calendar & tasks page.">
      <TextSetting mono label="Home Assistant URL" value={settings.haUrl} onChange={(haUrl) => setSettings({ haUrl })} placeholder="http://homeassistant.local:8123" />
      <SecretSetting id="ha-token" label="Home Assistant token" help="A long-lived access token." legacy={settings.haToken} onClearLegacy={() => setSettings({ haToken: "" })} />
      <HaEntityPicker />
      <TextSetting
        mono
        label="Echo announce entity"
        help={<>Meeting reminders and the daily digest are spoken here. Blank means off. Use a script that takes a <code className="text-xs">message</code> to let Home Assistant apply quiet hours.</>}
        value={settings.haAnnounceEntity}
        onChange={(haAnnounceEntity) => setSettings({ haAnnounceEntity })}
        onFocus={loadNotifiers}
        list="ha-notifiers"
        placeholder="notify.echo_announce"
        side={<>{echo.button}{echo.result}<datalist id="ha-notifiers">{suggest("notify", "script")}</datalist></>}
      />
      <TextSetting
        mono
        label="On-stream toggle"
        help="Turned on while your Twitch channel is live, off when it ends. Blank means off."
        value={settings.haStreamEntity}
        onChange={(haStreamEntity) => setSettings({ haStreamEntity })}
        onFocus={loadNotifiers}
        list="ha-toggles"
        placeholder="input_boolean.streaming"
        side={<datalist id="ha-toggles">{suggest("input_boolean")}</datalist>}
      />
    </Group>
  );
}

const HA_GROUPS: Array<[string, string[]]> = [
  ["Lights & switches", ["light", "switch"]],
  ["Scenes & scripts", ["scene", "script"]],
  ["Sensors", ["sensor", "binary_sensor"]],
];

/** Fetches all HA states and lets you tick what the Calendar & tasks page shows. */
function HaEntityPicker() {
  const settings = useSettings();
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState<HaEntity[] | null>(null);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [unsaved, setUnsaved] = useState<string[] | null>(null);
  const picked = unsaved ?? settings.haEntities;
  const url = settings.haUrl.trim();

  async function load() {
    setOpen(true);
    setErr("");
    setAll(null);
    try {
      setAll(await api.haStates(url, keyRef("ha-token", settings.haToken), []));
    } catch (e) {
      setErr(messageOf(e));
    }
  }

  const ql = q.trim().toLowerCase();
  const groups = HA_GROUPS.map(([label, domains]) => ({
    label,
    rows: (all ?? []).filter((e) => domains.includes(e.domain) && (!ql || e.name.toLowerCase().includes(ql) || e.id.toLowerCase().includes(ql))),
  })).filter((g) => g.rows.length > 0);
  const toggle = (id: string) => setUnsaved(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
  const done = () => {
    setUnsaved(null);
    setOpen(false);
  };

  return (
    <Setting label="Home entities" help={settings.haEntities.length ? `${settings.haEntities.length} chosen` : "None chosen"}>
      <Button onClick={() => void load()} disabled={!url}>Choose entities…</Button>
      <Modal
        open={open}
        title="Home entities"
        unsaved={picked.length !== settings.haEntities.length || picked.some((id) => !settings.haEntities.includes(id))}
        onClose={done}
        actions={
          <>
            <Button onClick={done}>Cancel</Button>
            <Button variant="primary" onClick={() => { setSettings({ haEntities: picked }); done(); }}>Save</Button>
          </>
        }
      >
        <input type="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search entities" placeholder="Search by name or id" className="field" />
        {/* A fixed height, or the search field would move while you type and the list gets shorter. */}
        <div className="-mx-2 mt-3 -mb-5 h-[50vh] overflow-y-auto px-2">
          {err && <ErrorState message={err} onRetry={() => void load()} />}
          {!all && !err && <Loading label="Reading your entities…" />}
          {all && groups.length === 0 && <p className="py-2 text-muted">{ql ? "Nothing matches." : "Home Assistant has nothing to choose from."}</p>}
          {groups.map((g) => (
            <Section key={g.label} small title={g.label} className="mb-5">
              {g.rows.map((e) => (
                <label key={e.id} className="row">
                  <input type="checkbox" checked={picked.includes(e.id)} onChange={() => toggle(e.id)} />
                  <span className="min-w-0 flex-1 md:flex md:justify-between md:gap-4">
                    <span className="block truncate">{e.name}</span>
                    <span className="block truncate text-muted">{e.id}</span>
                  </span>
                </label>
              ))}
            </Section>
          ))}
        </div>
      </Modal>
    </Setting>
  );
}

/** Even G2 glasses pairing: approve codes shown on the glasses, list/revoke
 * paired clients. Desktop-only — approval must stay on this machine. */
function G2Pairing() {
  const [pending, setPending] = useState<G2Pending[] | null>(null);
  const [clients, setClients] = useState<G2Client[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function refresh() {
    try {
      const [p, c] = await Promise.all([api.g2PairPending(), api.g2Clients()]);
      setPending(p);
      setClients(c);
      setErr("");
    } catch (e) {
      setErr(messageOf(e));
    }
  }
  useEffect(() => {
    void refresh();
    const t = window.setInterval(refresh, 5000); // codes expire in 5 min
    return () => window.clearInterval(t);
  }, []);

  async function approve(code: string) {
    setBusy(true);
    try {
      await api.g2PairApprove(code);
      notify.success("Paired. The glasses connect on their next poll.");
      await refresh();
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setBusy(true);
    try {
      await api.g2Revoke(id);
      await refresh();
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Group
      wide
      bare={!pending?.length && !clients.length}
      title="Even G2 glasses"
      about="The G2 plugin gets a read-only display of your agenda, tasks, usage and projects (HUD). Start pairing on the glasses, then approve the 6-digit code here."
      right={err ? <Status tone="bad" className="selectable">Couldn't read the paired glasses: {err}</Status>
        : pending?.length === 0 && clients.length === 0 && <p>No pairing requests or paired glasses yet.</p>}
      note={`Tokens work for the G2 API only.${isTauri() ? "" : " Approval works in the desktop app only."}`}
    >
      {pending?.map((p) => (
        <Setting key={p.code} label={p.device} side={<Button variant="primary" onClick={() => void approve(p.code)} disabled={busy || !isTauri()}>Approve</Button>}>
          <b className="text-h">{p.code}</b>
        </Setting>
      ))}
      {clients.map((c) => (
        <Setting
          key={c.id}
          label={c.device}
          help={`${c.id}, last used ${c.lastUsedMs > 0 ? formatDateTime(new Date(c.lastUsedMs).toISOString()) : "never"}`}
          side={
            <AskFirst label="Revoke" link={false} title={`Revoke “${c.device}”?`} confirm="Revoke" disabled={busy || !isTauri()} onConfirm={() => void revoke(c.id)}>
              They can't read anything from this app until you pair them again.
            </AskFirst>
          }
        >
          <Lamp on>Paired</Lamp>
        </Setting>
      ))}
    </Group>
  );
}

// ---------------------------------------------------------------------------
// Phone & remote
// ---------------------------------------------------------------------------

function PhoneAndRemote() {
  const settings = useSettings();
  const push = useRun({
    label: "Send test push",
    busy: "Sending…",
    failed: "Push failed",
    disabled: !settings.ntfyTopic.trim(),
    run: async () => {
      await (await import("../lib/ntfy")).pushPhone("cipherManager", "Phone push is working.");
      return "Sent. Check your phone.";
    },
  });
  return (
    <>
      {isTauri() && <Filterable><ServerControls /></Filterable>}

      {isTauri() && <RemoteAccess />}

      <Group wide title="Phone push (ntfy)" about="Finished jobs and automations ping your phone. Install the ntfy app and subscribe to a topic nobody can guess: the topic is the secret.">
        <TextSetting label="Server" value={settings.ntfyServer} onChange={(ntfyServer) => setSettings({ ntfyServer })} placeholder="https://ntfy.sh" mono />
        <TextSetting label="Topic" help="Blank means off." value={settings.ntfyTopic} onChange={(ntfyTopic) => setSettings({ ntfyTopic })} placeholder="cipher-<something-random>" mono side={<>{push.button}{push.result}</>} />
      </Group>

      <Publishing />
    </>
  );
}

function RemoteAccess() {
  const [showQr, setShowQr] = useState(false);
  const [showLink, setShowLink] = useState(false);
  const settings = useSettings();
  const relayUrl = settings.relayEnabled ? settings.relayUrl.trim() : "";
  const relayReady =
    isTauri() && !!settings.sshHost.trim() && /^https:\/\/[^\s/]+\/?$/.test(settings.relayUrl.trim());
  const info = useAsync(() => api.remoteInfo(relayUrl), [relayUrl]);
  // Ask the serve PROCESS whether it can reach the internet — its outbound
  // is what a firewall can block, silently degrading the phone's deck.
  const net = useAsync(() => api.netCheck(), []);
  const checking = info.loading || net.loading;
  const none = (loading: boolean) => <Status>{loading ? <><Spinner className="mr-2 inline" />Checking…</> : "Unknown"}</Status>;
  const link = info.data?.url ?? "";

  return (
    <Group
      wide
      title="Remote access"
      right={
        <>
          <Press type="button" className="link" disabled={checking} onClick={() => { info.reload(); net.reload(); }}>{checking ? "Checking…" : "Refresh"}</Press>
          {info.error && <div role="alert" className="basis-full"><Status tone="bad" className="selectable">{info.error}</Status></div>}
        </>
      }
    >
      <Setting label="Internet from the local server">
        {net.data ? (
          <Status tone={net.data.ok ? "ok" : "bad"}>
            {net.data.ok ? "Reachable, so the phone has the live calendar and Asana" : "Blocked, probably by a firewall or antivirus on this PC. The phone falls back to the calendar and tasks this app saved."}
          </Status>
        ) : none(net.loading)}
      </Setting>
      <Setting label="Tailscale">
        {info.data ? <Status tone={info.data.tailscaleIp ? "ok" : "warn"}>{info.data.tailscaleIp ?? "Not detected"}</Status> : none(info.loading)}
      </Setting>
      {relayUrl && (
        <Setting label="Server relay">
          {info.data ? (
            <Status tone={info.data.relayUp ? "ok" : "warn"}>
              {info.data.relayUp ? "Connected: the phone works anywhere, without Tailscale" : "The relay address can't reach this PC yet. Give it a few seconds, then choose Refresh."}
            </Status>
          ) : none(info.loading)}
        </Setting>
      )}
      <Setting
        label="Pairing link"
        help="Open it on the phone, or scan it as a QR code. It is the key to this app, so keep it private."
        side={
          <>
            <Button onClick={() => setShowQr((v) => !v)} disabled={!link}>{showQr ? "Hide QR code" : "Pair phone (QR code)"}</Button>
            <Button disabled={!link} onClick={() => void navigator.clipboard.writeText(link).then(() => notify.success("Pairing link copied"), () => notify.error("Couldn't copy to the clipboard"))}>Copy link</Button>
            <Button disabled={!link} onClick={() => setShowLink((v) => !v)}>{showLink ? "Hide link" : "Show link"}</Button>
          </>
        }
        below={showQr && info.data && <img alt="Pairing QR" width={200} height={200} src={`data:image/svg+xml;utf8,${encodeURIComponent(info.data.qrSvg)}`} />}
      >
        {link && <code className="selectable min-w-0 text-xs [overflow-wrap:anywhere]">{showLink ? link : link.replace(/(token=).+/, "$1••••••••")}</code>}
      </Setting>
      <Setting label="Android app" help="Not every release has it. You can also build it from the mobile folder of the source.">
        <Button onClick={() => withToast(api.openUrl("https://github.com/mrzeappleGit/cipher-manager/releases/latest"), { error: "Couldn't open the page" })}>Latest Android app</Button>
      </Setting>
      <TextSetting
        mono
        label="Relay address"
        help="An HTTPS site on your server that forwards to this PC."
        note="It is on the public internet: anyone who gets the pairing link above can use this app in full. That includes turning on Acting mode and running things on this PC."
        value={settings.relayUrl}
        onChange={(v) => setSettings({ relayUrl: v })}
        disabled={settings.relayEnabled}
        placeholder="https://relay.example.com"
        side={settings.relayEnabled && <span>Turn off the connection below to change it.</span>}
      />
      <SwitchSetting
        label="Connect from anywhere without Tailscale"
        help="Keeps a private SSH link open to the server under Publishing (SSH host) while this app runs, so the phone reaches this PC through the relay address."
        note={`Turning it off closes the link.${relayReady || settings.relayEnabled ? "" : " Needs that SSH host and an https:// relay address first."}`}
        checked={settings.relayEnabled}
        disabled={!settings.relayEnabled && !relayReady}
        onChange={(relayEnabled) => setSettings({ relayEnabled })}
      />
    </Group>
  );
}

/** SSH destination for the stream schedule and the hourly cloud snapshot. */
function Publishing() {
  const settings = useSettings();
  const ready = !!settings.sshHost.trim() && !!settings.snapshotRemotePath.trim();
  const locked = !settings.cloudSyncEnabled && (!isTauri() || !ready);
  return (
    <Group
      wide
      title="Publishing & cloud snapshot"
      about="Uploads go over SSH, so set up key authentication in your SSH config first. An upload overwrites the file."
      note="Paths must be absolute and use letters, numbers, /, ., _ or -, without dot segments."
    >
      <TextSetting label="SSH host or alias" value={settings.sshHost} onChange={(sshHost) => setSettings({ sshHost })} placeholder="user@server.example.com" mono />
      <TextSetting mono label="Schedule destination file" value={settings.scheduleRemotePath} onChange={(scheduleRemotePath) => setSettings({ scheduleRemotePath })} placeholder="/srv/site/schedule.json" />
      <TextSetting
        mono
        label="Snapshot destination file"
        help="It includes private project history, calendar and tasks, and recent vault notes."
        note="Protect its URL with authentication on your server before you turn the snapshot on; the app does not add access control."
        value={settings.snapshotRemotePath}
        onChange={(snapshotRemotePath) => setSettings({ snapshotRemotePath })}
        placeholder="/srv/private/index.html"
        side={isTauri() && settings.cloudSyncEnabled && <Button disabled={!ready} onClick={() => void pushCloudSnapshotNow(true).catch(() => {})}>Push now</Button>}
      />
      <SwitchSetting
        label="Cloud snapshot"
        help="Uploads a read-only cache every hour and on quit, so your phone can read it while this PC is off."
        note={locked && (isTauri() ? "Needs the SSH host and the snapshot file first." : "Can be turned on in the desktop app only.")}
        checked={settings.cloudSyncEnabled}
        disabled={locked}
        onChange={(cloudSyncEnabled) => setSettings({ cloudSyncEnabled })}
      />
    </Group>
  );
}
