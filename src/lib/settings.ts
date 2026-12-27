// localStorage-backed settings with a subscribe hook for React, mirrored to
// the shared on-disk app state so desktop and web-server clients converge.

import { useSyncExternalStore } from "react";
import { api } from "../api";
import type { FacecamLayout } from "../types";
import { mirrorAppState } from "./appState";
import { isPatchrookDesktop } from "./patchrook";
import { notify } from "./toast";

export type ProviderId = "anthropic" | "openai" | "gemini" | "openai-compatible";
export type ScribeCheckLevel = "spelling" | "grammar" | "all";

export function scribeWord(value: unknown): string {
  const word = typeof value === "string" ? value.trim().toLowerCase() : "";
  return word.length <= 100 && !/\s/u.test(word) ? word : "";
}

export function scribeRule(value: unknown): string {
  const rule = typeof value === "string" ? value.trim() : "";
  return rule.length <= 200 && /^[A-Za-z0-9_:.-]+$/.test(rule) ? rule : "";
}

export function scribeExe(value: unknown): string {
  const exe = typeof value === "string" ? value.trim().toLowerCase() : "";
  return exe.length <= 260 ? exe : "";
}

export interface ScribeNibOffset { x: number; y: number }

export function isScribeNibOffset(value: unknown): value is ScribeNibOffset {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { x, y } = value as ScribeNibOffset;
  return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= 100000 && Math.abs(y) <= 100000;
}

export interface AppSettings {
  /** Which AI provider to use for daily summaries. */
  provider: ProviderId;
  /** API key per provider (stored locally only). */
  apiKeys: Record<ProviderId, string>;
  /** Model id per provider. */
  models: Record<ProviderId, string>;
  /** Base URL for the OpenAI-compatible provider (Ollama, LM Studio, …). */
  baseUrl: string;
  /** Show a desktop notification when a background AI task finishes. */
  notifications: boolean;
  /** Text-to-speech engine for read-aloud. */
  ttsEngine: "web" | "elevenlabs";
  elevenApiKey: string;
  elevenVoiceId: string;
  elevenModel: string;
  /** Deck (calendar + tasks) config. */
  deckName: string;
  icsUrls: string[];
  asanaToken: string;
  asanaProject: string;
  asanaWorkspace: string;
  /** Open Asana tasks in the desktop app (asanadesktop:// deep link) vs browser. */
  asanaOpenInApp: boolean;
  /** Open Zoom/Teams meetings in their desktop apps vs the browser. */
  meetingsOpenInApp: boolean;
  /** Desktop notification ~2 min before a meeting starts (while the app is open). */
  meetingReminders: boolean;
  /** Auto-start the meeting recorder when a calendar meeting begins (app open). */
  autoRecordMeetings: boolean;
  /** Offer window capture (screen recording + AI visual notes) when recording meetings. */
  meetingScreenRec: boolean;
  /** "HH:MM" for a once-a-day desktop digest of the day ahead; "" = off. */
  digestTime: string;
  /** "HH:MM" for a weekday end-of-day recap (still open + next meeting); "" = off. */
  recapTime: string;
  /** Your display name in Asana — enables the "Mine" task filter on the Deck. */
  asanaMe: string;
  /** Show only tasks assigned to you (matched against asanaMe). */
  deckMineOnly: boolean;
  /** Tasks carrying any of these tags are hidden from the Deck. */
  hiddenTags: string[];
  /** Custom-field names hidden from task cards on the Deck (still shown in the task detail). */
  hiddenFields: string[];
  /** Master switch for running skills (headless `claude -p`). Off by default. */
  actingMode: boolean;
  /** Let unattended harvest automations write vault notes directly, skipping the Memory Inbox. Off = everything goes through review. */
  memoryAutoPromote: boolean;
  /** Path/name of the Claude Code CLI binary. */
  claudeBin: string;
  /** Codex CLI path/name and extra args, for jobs run on the codex engine. */
  codexBin: string;
  codexArgs: string;
  /** Gemini CLI path/name and extra args, for jobs run on the gemini engine. */
  geminiBin: string;
  geminiArgs: string;
  /** Extra CLI args passed to `claude -p` (advanced). */
  claudeArgs: string;
  /** Working directory skills run in (defaults to ~/.claude). */
  workDir: string;
  /** Folder of markdown notes/reports to browse on the Documents page. */
  vaultDir: string;
  /** Wider folder recall searches (e.g. the whole Obsidian vault the vault folder sits in). Blank = vaultDir. Never written to. */
  notesDir: string;
  /** CipherCodex WebDAV state directory; empty disables reading-note sync. */
  ccxStateUrl: string;
  /** Where Highlights saves clips + downloaded VODs; "" = ~/.claude/cipher-manager/clips. */
  clipsDir: string;
  /** Where screenshots are saved; "" = ~/.claude/cipher-manager/screenshots. */
  screenshotDir: string;
  /** Global Ctrl+Alt+S region grab, usable while the app is in the tray. */
  shotHotkey: boolean;
  /** Global Ctrl+Alt+Space — raise the app and open the command palette. */
  paletteHotkey: boolean;
  /** CipherScribe: self-hosted LanguageTool + rewrite endpoint. */
  scribeEndpoint: string;
  /** Checking language, e.g. "en-US". */
  scribeLanguage: string;
  /** Live docking nib + automatic checking as you type. */
  scribeNib: boolean;
  /** Global Ctrl+Alt+G (check) and Ctrl+Alt+R (rewrite). */
  scribeHotkeys: boolean;
  /** Pause live checking while a fullscreen app or game is foreground. */
  scribeIgnoreFullscreen: boolean;
  /** Lowercased exe basenames ("notepad.exe") where live checking is off. */
  scribeDisabledApps: string[];
  /** Logical pixel offset from the focused field's bottom-right, per exe. */
  scribeNibOffsets: Record<string, ScribeNibOffset>;
  scribeDictionary: string[];
  scribeIgnoredRules: string[];
  scribeQuietMode: boolean;
  scribeAppLevels: Record<string, ScribeCheckLevel>;
  /** The style Ctrl+Alt+R and the tray entry use. The panel's picker overrides
   * it per invocation. These are wire values the rewrite proxy's `STYLES` map
   * accepts — an unknown one there falls back to `formal` silently, so the two lists must agree. */
  scribeRewriteStyle: "formal" | "casual" | "concise" | "expand" | "leet" | "prompt";
  /** Ollama base URL for Highlights AI scoring; "" = local (auto start/stop).
   * e.g. http://192.168.1.50:11434 for a remote GPU box. */
  sizzleOllamaUrl: string;
  /** Where the vision AI runs: local Ollama (auto start/stop), a remote
   * Ollama host, or a cloud API (see sizzleCloudModel). */
  sizzleAiMode: "local" | "remote" | "cloud";
  /** Curated cloud model id, or "custom" (then the three fields below). */
  sizzleCloudModel: string;
  sizzleCloudUrl: string;
  sizzleCloudModelId: string;
  sizzleCloudKey: ProviderId;
  /** Facecam/game crop boxes for vertical clips; null = center crop. */
  sizzleFacecam: FacecamLayout | null;
  /** Cut vertical clips with the facecam layout (vs blind center crop). */
  sizzleFacecamOn: boolean;
  /** Burned-caption style preset. */
  sizzleCaptionStyle: "bold" | "karaoke" | "minimal";
  /** Projects tab layout. */
  projectsLayout: "list" | "grid";
  /** Project folder id -> user-chosen group name. */
  projectGroups: Record<string, string>;
  /** Creator stats (dashboard card): YouTube Data API key + channel handle or UC… id. */
  youtubeApiKey: string;
  youtubeChannel: string;
  /** Twitch app credentials (client-credentials flow) + channel login name. */
  twitchClientId: string;
  twitchClientSecret: string;
  twitchLogin: string;
  /** Twitch user refresh token (OAuth) — enables follower + subscriber counts. */
  twitchRefreshToken: string;
  /** Listen for a !clip chat command while the app is open (broadcaster/mods). */
  clipChatCommand: boolean;
  /** Local WhisperX ASR service base URL (e.g. http://localhost:9000); ""=off.
   * When set, meeting transcription runs on the local GPU instead of the cloud. */
  whisperxUrl: string;
  /** Docker container to start/stop around transcriptions (GPU freed after). */
  whisperxContainer: string;
  /** OpenAI-compatible embeddings base URL for semantic recall; "" = keyword only.
   * e.g. http://localhost:11434/v1 (Ollama on the local GPU). */
  embeddingsUrl: string;
  embeddingsModel: string;
  /** Wake-word voice assistant ("Cipher, …"). Desktop only. */
  voiceEnabled: boolean;
  picovoiceKey: string;
  /** Custom .ppn keyword file; "" = built-in "Computer". */
  wakeKeywordPath: string;
  /** Global Ctrl+Alt+C push-to-talk (also what the Stream Deck key sends). */
  pttHotkey: boolean;
  haUrl: string;
  haToken: string;
  /** Entity ids shown on the Deck's Home card, in card order. */
  haEntities: string[];
  /** notify.* entity that speaks reminders + the digest on an Echo; "" = off. */
  haAnnounceEntity: string;
  /** input_boolean the app turns on while the Twitch channel is live; "" = off. */
  haStreamEntity: string;
  /** Hourly push of a read-only snapshot (deck, notes, sessions) to your server. */
  cloudSyncEnabled: boolean;
  /** SSH host or config alias; optionally user@host. Publishing is unconfigured by default. */
  sshHost: string;
  /** Absolute remote file paths, with parent directories created on upload. */
  scheduleRemotePath: string;
  snapshotRemotePath: string;
  /** Phone relay: keep an SSH tunnel to sshHost so relayUrl (an HTTPS site there) reaches this PC. */
  relayEnabled: boolean;
  relayUrl: string;
  /** ntfy push for finished jobs/automations; "" topic = off. */
  ntfyServer: string;
  ntfyTopic: string;
  /** Google OAuth client (Desktop app) for YouTube Analytics — separate from the
   * plain Data API key above. */
  googleClientId: string;
  googleClientSecret: string;
  /** YouTube (Google) refresh token — enables watch-time / views analytics. */
  youtubeRefreshToken: string;
}

const KEY = "cipher-manager.settings";

const DEFAULTS: AppSettings = {
  provider: "anthropic",
  apiKeys: { anthropic: "", openai: "", gemini: "", "openai-compatible": "" },
  models: {
    anthropic: "claude-haiku-4-5-20251001",
    openai: "gpt-4o-mini",
    gemini: "gemini-2.0-flash",
    "openai-compatible": "llama3.1",
  },
  baseUrl: "http://localhost:11434/v1",
  notifications: false,
  ttsEngine: "web",
  elevenApiKey: "",
  elevenVoiceId: "21m00Tcm4TlvDq8ikWAM",
  elevenModel: "eleven_turbo_v2_5",
  deckName: "",
  icsUrls: [],
  asanaToken: "",
  asanaProject: "",
  asanaWorkspace: "",
  asanaOpenInApp: true,
  meetingsOpenInApp: true,
  meetingReminders: true,
  autoRecordMeetings: false,
  meetingScreenRec: false,
  digestTime: "",
  recapTime: "",
  asanaMe: "",
  deckMineOnly: false,
  hiddenTags: [],
  hiddenFields: [],
  actingMode: false,
  memoryAutoPromote: false,
  claudeBin: "claude",
  codexBin: "codex",
  codexArgs: "",
  geminiBin: "gemini",
  geminiArgs: "",
  claudeArgs: "",
  workDir: "",
  vaultDir: "",
  notesDir: "",
  ccxStateUrl: "",
  clipsDir: "",
  screenshotDir: "",
  shotHotkey: true,
  paletteHotkey: true,
  scribeEndpoint: "",
  scribeLanguage: "en-US",
  scribeNib: false,
  scribeHotkeys: false,
  scribeIgnoreFullscreen: true,
  scribeDisabledApps: [],
  scribeNibOffsets: {},
  scribeDictionary: [],
  scribeIgnoredRules: [],
  scribeQuietMode: false,
  scribeAppLevels: {},
  scribeRewriteStyle: "formal",
  sizzleOllamaUrl: "",
  sizzleAiMode: "local",
  sizzleCloudModel: "gemini-flash-latest",
  sizzleCloudUrl: "",
  sizzleCloudModelId: "",
  sizzleCloudKey: "openai-compatible",
  sizzleFacecam: null,
  sizzleFacecamOn: false,
  sizzleCaptionStyle: "bold",
  projectsLayout: "list",
  projectGroups: {},
  youtubeApiKey: "",
  youtubeChannel: "",
  twitchClientId: "",
  twitchClientSecret: "",
  twitchLogin: "",
  twitchRefreshToken: "",
  clipChatCommand: false,
  whisperxUrl: "",
  whisperxContainer: "whisperx-whisperx-1",
  embeddingsUrl: "",
  embeddingsModel: "nomic-embed-text",
  voiceEnabled: false,
  picovoiceKey: "",
  wakeKeywordPath: "",
  pttHotkey: true,
  haUrl: "",
  haToken: "",
  haEntities: [],
  haAnnounceEntity: "",
  haStreamEntity: "",
  cloudSyncEnabled: false,
  sshHost: "",
  scheduleRemotePath: "",
  snapshotRemotePath: "",
  relayEnabled: false,
  relayUrl: "",
  ntfyServer: "https://ntfy.sh",
  ntfyTopic: "",
  googleClientId: "",
  googleClientSecret: "",
  youtubeRefreshToken: "",
};

function clone(s: AppSettings): AppSettings {
  return JSON.parse(JSON.stringify(s));
}

let cache: AppSettings = load();
let listeners: Array<() => void> = [];

function normalize(raw: string): AppSettings {
    const p = JSON.parse(raw);
    if (!p || typeof p !== "object" || Array.isArray(p)
        || ("actingMode" in p && typeof p.actingMode !== "boolean")) {
      throw new Error("Invalid persisted settings");
    }
    const merged: AppSettings = {
      ...DEFAULTS,
      ...p,
      apiKeys: { ...DEFAULTS.apiKeys, ...(p.apiKeys || {}) },
      models: { ...DEFAULTS.models, ...(p.models || {}) },
      projectGroups: Object.fromEntries(Object.entries(p.projectGroups && typeof p.projectGroups === "object" && !Array.isArray(p.projectGroups) ? p.projectGroups : {})
        .filter((entry): entry is [string, string] => typeof entry[1] === "string" && !!entry[1].trim())
        .map(([id, name]) => [id, name.trim()])),
      scribeNibOffsets: Object.fromEntries(Object.entries(p.scribeNibOffsets && typeof p.scribeNibOffsets === "object" && !Array.isArray(p.scribeNibOffsets) ? p.scribeNibOffsets : {})
        .filter((entry): entry is [string, ScribeNibOffset] => !!entry[0].trim() && isScribeNibOffset(entry[1]))
        .map(([exe, { x, y }]) => [exe.trim().toLowerCase(), { x, y }])),
      scribeDictionary: [...new Set((Array.isArray(p.scribeDictionary) ? p.scribeDictionary : []).map(scribeWord).filter(Boolean))].slice(0, 2000) as string[],
      scribeIgnoredRules: [...new Set((Array.isArray(p.scribeIgnoredRules) ? p.scribeIgnoredRules : []).map(scribeRule).filter(Boolean))].slice(0, 2000) as string[],
      scribeQuietMode: typeof p.scribeQuietMode === "boolean" ? p.scribeQuietMode : false,
      scribeAppLevels: Object.entries(p.scribeAppLevels && typeof p.scribeAppLevels === "object" && !Array.isArray(p.scribeAppLevels) ? p.scribeAppLevels : {})
        .reduce<Record<string, ScribeCheckLevel>>((levels, [key, level]) => {
          const exe = scribeExe(key);
          if (exe && level === "all") delete levels[exe];
          else if (exe && (level === "grammar" || level === "spelling")) levels[exe] = level;
          return levels;
        }, {}),
    };
    // Migrate the old single-provider shape.
    if (p.anthropicApiKey && !merged.apiKeys.anthropic) {
      merged.apiKeys.anthropic = p.anthropicApiKey;
    }
    delete (merged as unknown as Record<string, unknown>).anthropicApiKey;
    if (p.summaryModel && !p.models?.anthropic) {
      merged.models.anthropic = p.summaryModel;
    }
    // Migrate the pre-cloud remote toggle.
    if (p.sizzleOllamaRemote && !p.sizzleAiMode) merged.sizzleAiMode = "remote";
    delete (merged as unknown as Record<string, unknown>).sizzleOllamaRemote;
    // Package tracking was removed; drop its fields so nothing mail-related lingers in settings.json.
    for (const k of ["gmailRefreshToken", "protonHost", "protonPort", "protonUser", "protonMailbox", "protonBridgePassword"]) delete (merged as unknown as Record<string, unknown>)[k];
    return merged;
}

function load(): AppSettings {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? normalize(raw) : clone(DEFAULTS);
  } catch {
    return clone(DEFAULTS);
  }
}

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    /* ignore */
  }
  disk.onPersist();
  for (const l of listeners) l();
}

// Shared on-disk copy (~/.claude/cipher-manager/settings.json): lets the web
// server (phone) inherit the desktop config. Disk wins at boot, then mirrors.
const disk = mirrorAppState(
  "settings",
  (raw) => {
      cache = normalize(raw);
      try {
        localStorage.setItem(KEY, JSON.stringify(cache));
      } catch {
        /* ignore */
      }
      for (const l of listeners) l();
  },
  () => JSON.stringify(cache),
  {
    validate: normalize,
    onError: () => {
      cache = { ...cache, actingMode: false };
      try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch { /* disk flush can retry */ }
      for (const l of listeners) l();
      notify.error("Couldn't read shared settings. Acting mode was turned off; review Settings before running jobs.");
    },
  }
);

export const settingsReady = disk.ready;

/** Persist the current permission/settings before an execution command. */
export async function flushSettings(): Promise<void> {
  await settingsReady;
  localStorage.setItem(KEY, JSON.stringify(cache));
  disk.onPersist();
  await disk.flush();
}

export function getSettings(): AppSettings {
  return cache;
}

export function setSettings(patch: Partial<AppSettings>): void {
  cache = { ...cache, ...patch };
  persist();
}

export function setApiKey(provider: ProviderId, value: string): void {
  cache = { ...cache, apiKeys: { ...cache.apiKeys, [provider]: value } };
  persist();
}

export function setModel(provider: ProviderId, value: string): void {
  cache = { ...cache, models: { ...cache.models, [provider]: value } };
  persist();
}

/** Add or remove a value from a hidden list (case-insensitive). */
function toggleHidden(key: "hiddenTags" | "hiddenFields" | "scribeDisabledApps", value: string): void {
  const t = value.trim();
  if (!t) return;
  const lower = t.toLowerCase();
  const list = cache[key];
  const has = list.some((x) => x.toLowerCase() === lower);
  cache = {
    ...cache,
    [key]: has ? list.filter((x) => x.toLowerCase() !== lower) : [...list, t],
  };
  persist();
}

/** Add or remove a tag from the hidden set (case-insensitive). */
export function toggleHiddenTag(tag: string): void {
  toggleHidden("hiddenTags", tag);
}

/** Add or remove a custom-field name from the hidden set (case-insensitive). */
export function toggleHiddenField(name: string): void {
  toggleHidden("hiddenFields", name);
}

/** Add or remove an exe from Scribe's per-app kill list (case-insensitive).
 * Used by the Scribe settings card's `HiddenListEditor`; the panel's own
 * "Turn off for <exe>" footer goes through `disableAppInSettings` instead
 * (add-only, see src/lib/scribe.ts). */
export function toggleScribeDisabledApp(exe: string): void {
  toggleHidden("scribeDisabledApps", exe);
}

export function toggleScribeDictionary(value: string): void {
  const word = scribeWord(value);
  if (!word) return;
  const list = cache.scribeDictionary;
  setSettings({ scribeDictionary: list.includes(word) ? list.filter((x) => x !== word) : [...list, word].slice(0, 2000) });
}

export function toggleScribeIgnoredRule(value: string): void {
  const rule = scribeRule(value);
  if (!rule) return;
  const list = cache.scribeIgnoredRules;
  setSettings({ scribeIgnoredRules: list.includes(rule) ? list.filter((x) => x !== rule) : [...list, rule].slice(0, 2000) });
}

function subscribe(l: () => void): () => void {
  listeners.push(l);
  return () => {
    listeners = listeners.filter((x) => x !== l);
  };
}

export function useSettings(): AppSettings {
  return useSyncExternalStore(subscribe, getSettings, getSettings);
}

// A desktop-only preference. AppSettings is mirrored to the phone and passed
// to assistant tools, so neither it nor localStorage ever holds this address.
let patchrookUrl = "";
let patchrookReady: Promise<void> | undefined;
let patchrookLoaded = false;
const patchrookListeners = new Set<() => void>();

function applyPatchrookUrl(url: string) {
  patchrookUrl = url;
  patchrookLoaded = true;
  for (const listener of patchrookListeners) listener();
}

function subscribePatchrook(listener: () => void) {
  if (!isPatchrookDesktop()) return () => {};
  patchrookListeners.add(listener);
  patchrookReady ??= api.patchrookDashboardUrl().then(applyPatchrookUrl, () => {
    applyPatchrookUrl("");
    notify.error("Couldn’t read the Patchrook dashboard URL. Check Settings → Connections.");
  });
  return () => patchrookListeners.delete(listener);
}

/** Null only while reading the desktop preference. An empty string is unconfigured. */
export function usePatchrookUrl(): string | null {
  return useSyncExternalStore(subscribePatchrook, () =>
    !isPatchrookDesktop() ? "" : patchrookLoaded ? patchrookUrl : null);
}

export async function savePatchrookUrl(url: string): Promise<void> {
  await patchrookReady;
  applyPatchrookUrl(await api.patchrookDashboardUrl(url));
}

// Cache summaries per day so we don't re-call the API needlessly.
const SUMMARY_PREFIX = "cipher-manager.summary.";

export function getCachedSummary(day: string): string | null {
  try {
    return localStorage.getItem(SUMMARY_PREFIX + day);
  } catch {
    return null;
  }
}

export function setCachedSummary(day: string, text: string): void {
  try {
    localStorage.setItem(SUMMARY_PREFIX + day, text);
  } catch {
    /* ignore */
  }
}
