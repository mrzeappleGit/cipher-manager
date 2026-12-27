import { lazy, Suspense, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { api, isTauri } from "./api";
import Layout from "./components/Layout";
import { Loading } from "./components/ui";
import { captureShot } from "./lib/shots";
import { notify } from "./lib/toast";
import { setClipChatEnabled } from "./lib/clipChat";
import { clipsConfigured } from "./lib/clips";
import { settingsReady, useSettings } from "./lib/settings";
import { DISABLE_APP_EVENT, disableAppInSettings, NIB_OFFSET_EVENT, saveNibOffsetInSettings, SCRIBE_PREFERENCE_EVENT, saveScribePreference, type NibOffsetChange, type ScribePreference } from "./lib/scribe";
import { loadSecretPresence, secretRef } from "./lib/secrets";
import { migrateProviderKeys } from "./lib/secretsMigrate";
import { FieldDialog } from "./components/FieldDialog";
import { ResultTrail } from "./components/ResultTrail";
import { DeckReminders } from "./components/DeckReminders";
import { ContinuityRunner, ContinuityStatus } from "./components/continuity/Controls";
import { isContinuityDesktop } from "./lib/continuity/client";
import { isPatchrookDesktop } from "./lib/patchrook";
import { AutomationRunner } from "./components/AutomationRunner";
import CloudSyncRunner from "./components/CloudSyncRunner";
import Dashboard from "./pages/Dashboard";
import Home from "./pages/Home";
import Chat from "./pages/Chat";
import { MissionRunner, ConversationRouter } from "./components/MissionRunner";
import { missionsReady } from "./lib/missions";
import Projects from "./pages/Projects";
import ProjectDetail from "./pages/ProjectDetail";
import ProjectMap from "./pages/ProjectMap";
import SessionView from "./pages/SessionView";
import SearchPage from "./pages/Search";
import Cleanup from "./pages/Cleanup";
import Daily from "./pages/Daily";
import DocumentsPage from "./pages/Documents";
import RoadmapPage from "./pages/Roadmap";
import BookmarksPage from "./pages/Bookmarks";
import AskPage from "./pages/Ask";
import SchedulePage from "./pages/Schedule";
import ScreenshotsPage from "./pages/Screenshots";

// The four largest routes load on demand — keeps the initial chunk small.
const MissionsPage = lazy(() => import("./pages/Missions"));
const GoalsPage = lazy(() => import("./pages/Goals"));
const MyWorkPage = lazy(() => import("./pages/MyWork"));
const AutomationsPage = lazy(() => import("./pages/Automations"));
const DeckPage = lazy(() => import("./pages/Deck"));
const MonitorPage = lazy(() => import("./pages/Monitor"));
const PatchrookPage = lazy(() => import("./pages/Patchrook"));
const SettingsPage = lazy(() => import("./pages/Settings"));
const SkillsPage = lazy(() => import("./pages/Skills"));
const HighlightsPage = lazy(() => import("./pages/Highlights"));
// Lazy too: xterm.js only loads when the Agents page is opened.
const AgentsPage = lazy(() => import("./pages/Agents"));
// None of these three ever render inside the main window, so they stay out
// of its chunk.
const FinderSearch = lazy(() => import("./pages/FinderSearch"));
const ScribeNib = lazy(() => import("./pages/ScribeNib"));
const ScribePanel = lazy(() => import("./pages/ScribePanel"));

type WindowRole = "main" | "search" | "nib" | "panel";

/** Which window is this? Extra windows are separate Tauri windows identified
 *  by label; in a plain browser the #/<role> route stands in so each surface
 *  can be developed without building the desktop app. */
function windowRole(): WindowRole {
  if (isTauri()) {
    try {
      const { label } = getCurrentWindow();
      if (label === "search" || label === "nib" || label === "panel") return label;
    } catch {
      /* not a Tauri window */
    }
    return "main";
  }
  // A browser has no such windows, and there "#/search" is the Search page. The other two can be looked at by address.
  const { hash } = window.location;
  return hash.startsWith("#/nib") ? "nib" : hash.startsWith("#/panel") ? "panel" : "main";
}

/** Main window only: the search panel hands routes over by event, because its
 *  results live in this window's router, not its own. */
function NavigateBridge() {
  const navigate = useNavigate();
  useEffect(() => {
    if (!isTauri()) return;
    let un: (() => void) | undefined;
    void listen<string>("cm-navigate", (e) => navigate(e.payload)).then((u) => (un = u));
    return () => un?.();
  }, [navigate]);
  return null;
}

/** Keeps the !clip chat listener in sync with its setting, app-wide. */
function ClipChatRunner() {
  const s = useSettings();
  useEffect(() => {
    setClipChatEnabled(s.clipChatCommand && clipsConfigured());
  }, [s.clipChatCommand]);
  return null;
}

/** The global hotkeys that need the frontend: Ctrl+Alt+S runs the region grab
 *  here (the target folder is a frontend setting Rust never reads), and
 *  Ctrl+Alt+Space opens the palette after Rust has raised the window. */
function HotkeyRunner() {
  const { shotHotkey, paletteHotkey, scribeHotkeys } = useSettings();

  // Surfaced, not swallowed: if another app already owns the combination the
  // toggle would otherwise read "on" while nothing ever happens.
  const claim = (key: string, p: Promise<void>) =>
    p.catch((e) => notify.error(`Couldn't claim ${key}: ${e instanceof Error ? e.message : e}`));

  useEffect(() => {
    void claim("Ctrl+Alt+S", api.setShotHotkey(shotHotkey));
  }, [shotHotkey]);

  useEffect(() => {
    void claim("Ctrl+Alt+Space", api.setPaletteHotkey(paletteHotkey));
  }, [paletteHotkey]);

  // Important here specifically: the standalone cipherScribe tray app may
  // still be running and holding these exact shortcuts, so a claim failure is
  // the expected way a user finds out they need to quit it (Task 11).
  useEffect(() => {
    void claim("Ctrl+Alt+G / Ctrl+Alt+R", api.setScribeHotkeys(scribeHotkeys));
  }, [scribeHotkeys]);

  useEffect(() => {
    if (!isTauri()) return;
    let un: (() => void) | undefined;
    void listen("shot-hotkey", () => void captureShot("region")).then((u) => (un = u));
    return () => un?.();
  }, []);
  return null;
}

/** Keeps CipherScribe's live watcher in sync with its settings, and owns the
 *  settings the overlay windows can't write for themselves.
 *
 *  Rust never reads settings, so this is the only thing that starts or stops
 *  the watcher — and the watcher is what installs the system-wide keyboard
 *  hook, so leaving `scribeNib` off means neither ever exists. */
function ScribeRunner() {
  const {
    scribeNib,
    scribeEndpoint,
    scribeLanguage,
    scribeRewriteStyle,
    scribeIgnoreFullscreen,
    scribeDisabledApps,
    scribeNibOffsets,
    scribeDictionary,
    scribeIgnoredRules,
    scribeQuietMode,
    scribeAppLevels,
  } = useSettings();

  // scribeDisabledApps is a fresh array on every settings write; join it so the
  // effect follows its contents rather than its identity.
  const disabledKey = scribeDisabledApps.join("\n");
  const offsetsKey = JSON.stringify(scribeNibOffsets);
  const preferencesKey = JSON.stringify([scribeDictionary, scribeIgnoredRules, scribeAppLevels]);
  useEffect(() => {
    void api
      .scribeSetLive({
        enabled: scribeNib,
        endpoint: scribeEndpoint,
        token: secretRef("scribe-token"),
        language: scribeLanguage,
        style: scribeRewriteStyle,
        ignoreFullscreen: scribeIgnoreFullscreen,
        disabledApps: scribeDisabledApps,
        nibOffsets: scribeNibOffsets,
        dictionary: scribeDictionary,
        ignoredRules: scribeIgnoredRules,
        quietMode: scribeQuietMode,
        appLevels: scribeAppLevels,
      })
      .catch((e) => notify.error(`Couldn't start live checking: ${e instanceof Error ? e.message : e}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scribeNib, scribeEndpoint, scribeLanguage, scribeRewriteStyle, scribeIgnoreFullscreen, disabledKey, offsetsKey, preferencesKey, scribeQuietMode]);

  // The panel's "Turn off for <exe>" runs in ITS webview, where a settings
  // write is invisible to this one (and would be clobbered by it). It emits
  // instead; the write happens here, which also re-runs the effect above.
  useEffect(() => {
    if (!isTauri()) return;
    let un: (() => void) | undefined;
    void listen<string>(DISABLE_APP_EVENT, (e) => disableAppInSettings(e.payload)).then(
      (u) => (un = u)
    );
    return () => un?.();
  }, []);
  useEffect(() => {
    if (!isTauri()) return;
    let un: (() => void) | undefined;
    let disposed = false;
    void listen<NibOffsetChange>(NIB_OFFSET_EVENT, (e) => saveNibOffsetInSettings(e.payload)).then((u) => {
      if (disposed) u();
      else un = u;
    });
    return () => { disposed = true; un?.(); };
  }, []);
  useEffect(() => {
    if (!isTauri()) return;
    let un: (() => void) | undefined;
    let disposed = false;
    void listen<ScribePreference>(SCRIBE_PREFERENCE_EVENT, (e) => saveScribePreference(e.payload)).then((u) => {
      if (disposed) u();
      else un = u;
    });
    return () => { disposed = true; un?.(); };
  }, []);
  return null;
}

let mainBoot: Promise<boolean> | null = null;

export default function App() {
  // Extra windows are bare: no sidebar, no status bar, no router, and — this
  // is the part that matters — none of the global side-effect components
  // mounted below (DeckReminders' meeting reminders/digest/refresh,
  // AutomationRunner's ticker, …). This branch must return before any of
  // those mount, not merely render a different tree below them, or three
  // windows each end up running the same background jobs.
  const role = windowRole();
  if (role !== "main") {
    const View = { search: FinderSearch, nib: ScribeNib, panel: ScribePanel }[role];
    return (
      <Suspense fallback={<Loading label="Loading…" />}>
        <View />
      </Suspense>
    );
  }

  return <MainApp />;
}

function MainApp() {
  const [ready, setReady] = useState(false);
  const [automationsSafe, setAutomationsSafe] = useState(false);
  useEffect(() => {
    let alive = true;
    mainBoot ??= settingsReady.then(async () => {
      await missionsReady;
      await loadSecretPresence();
      await migrateProviderKeys().catch((error) => notify.error(error));
      if (isTauri()) {
        try {
          const disabled = await invoke<string[]>("migrate_legacy_system_tasks");
          if (disabled.length) notify.info("Legacy system automations were disabled for safety. Recreate them in Skills.");
        } catch {
          notify.error("Couldn't disable legacy system tasks. In-app automation timers are paused; disable the old tasks in Windows Task Scheduler and restart.");
          return false;
        }
      }
      return true;
    }).catch((error) => {
      notify.error(`Startup checks failed; automation timers are paused: ${String(error)}`);
      return false;
    });
    void mainBoot.then((safe) => { if (alive) { setAutomationsSafe(safe); setReady(true); } });
    return () => { alive = false; };
  }, []);
  if (!ready) return <div className="px-6 py-1"><Loading label="Loading settings…" /></div>;
  return (
    <Layout status={isContinuityDesktop() && <ContinuityStatus />}>
      <ConversationRouter>
      <MissionRunner />
      <NavigateBridge />
      <DeckReminders />
      {isContinuityDesktop() && <ContinuityRunner />}
      {automationsSafe && <AutomationRunner />}
      <CloudSyncRunner />
      <ClipChatRunner />
      <HotkeyRunner />
      <ScribeRunner />
      <div className="corner"><ResultTrail /></div>
      <FieldDialog />
      <Suspense fallback={<Loading label="Loading…" />}>
      <Routes>
        <Route path="/" element={<Home />} />
        {isContinuityDesktop() && <Route path="/map" element={<ProjectMap />} />}
        {isContinuityDesktop() && <Route path="/goals/:stageId?" element={<GoalsPage />} />}
        <Route path="/chat" element={<Chat />} />
        {isContinuityDesktop() && <Route path="/chat/work" element={<MyWorkPage />} />}
        <Route path="/missions" element={<MissionsPage />} />
        <Route path="/missions/:missionId" element={<MissionsPage />} />
        <Route path="/automations" element={<AutomationsPage />} />
        <Route path="/usage" element={<Dashboard />} />
        <Route path="/deck" element={<DeckPage />} />
        <Route path="/projects" element={<Projects />} />
        {isPatchrookDesktop() && <Route path="/patchrook" element={<PatchrookPage />} />}
        <Route path="/monitor" element={<MonitorPage />} />
        <Route path="/projects/:projectId" element={<ProjectDetail />} />
        <Route
          path="/projects/:projectId/sessions/:sessionId"
          element={<SessionView />}
        />
        <Route path="/daily" element={<Daily />} />
        <Route path="/documents" element={<DocumentsPage />} />
        <Route path="/skills" element={<SkillsPage />} />
        <Route path="/agents" element={<AgentsPage />} />
        <Route path="/roadmap" element={<RoadmapPage />} />
        <Route path="/bookmarks" element={<BookmarksPage />} />
        <Route path="/ask" element={<AskPage />} />
        <Route path="/search" element={<SearchPage />} />
        <Route path="/schedule" element={<SchedulePage />} />
        <Route path="/screenshots" element={<ScreenshotsPage />} />
        <Route path="/highlights" element={<HighlightsPage />} />
        <Route path="/cleanup" element={<Cleanup />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
      </ConversationRouter>
    </Layout>
  );
}
