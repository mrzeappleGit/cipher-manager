import { useSyncExternalStore } from "react";
import { api, isSnapshot, isTauri } from "../../api";
import type { DeckDashboard } from "../../types";
import type { Mission, MissionSource } from "../missions";

export interface Fact {
  text: string;
  source: string;
  kind: string;
  localRef: string;
  at: number;
  provenance: "observed" | "userConfirmed" | "inferred";
  confidence: "high" | "low";
}
export interface Checkpoint {
  id: string;
  revision: number;
  projectId: string | null;
  projectLabel: string | null;
  relinked: boolean;
  goal: Fact | null;
  outcome: Fact | null;
  unfinished: Fact | null;
  blocker: Fact | null;
  action: Fact;
  latest: Fact;
  lastUserAt: number | null;
  pinned: boolean;
  dismissed: boolean;
  done: boolean;
  completedAt?: number | null;
  waiting: boolean;
  laterUntil: number | null;
  conflict: boolean;
}
export interface Choice {
  id: string;
  label: string;
  source: string;
  localRef: string;
  sourceAgeMs: number;
  dueAt?: number;
  fetchedAt?: number;
  lastKnown: boolean;
  blocker: string | null;
}
export interface Source {
  enabled: boolean;
  canInspect?: boolean;
  canImport: boolean;
  needsReview: boolean;
  reviewLinkedFiles?: boolean;
  status: "off" | "paused" | "fresh" | "gap" | "stale" | "disconnected" | "waiting";
  lastAt: number | null;
}
export interface GrantScope {
  projectId: string;
  sources: string[];
  folderId: "private-review";
  operation: "handoff" | "meetingBrief";
  trigger: { type: "daily"; minute: number } | { type: "meeting"; occurrence: string; at: number };
  runLimit: number;
  expiresAt: number;
}
export interface Grant {
  id: string;
  revision: number;
  createdAt: number;
  scope: GrantScope;
  remaining: number;
}
export interface ProjectMatch { a: string; b: string; excerpts: [string, string]; feedback?: "boosted" | "lowered" }
export interface GraphPoint {
  checkpoint: string;
  source: string;
  kind: string;
  text: string;
  at: number;
  fileKey?: string | null;
}
export interface GraphHistory {
  points: GraphPoint[];
  decisions: KnowledgeHit[];
  limited: boolean;
}
export interface Snapshot {
  away?: {
    id: string;
    grantId: string;
    at: number;
    outcome: "saved" | "missed" | "failed" | "uncertain" | "cancelled";
    reason: string;
  }[];
  grantSources?: Record<string, string[]>;
  grants?: Grant[];
  meetings?: { occurrence: string; at: number; title: string; who: string }[];
  generation: number;
  policyRevision: number;
  paused: boolean;
  retentionDays: number;
  exclusions: string[];
  roots: { path: string; id: string }[];
  projectLinks?: [string, string][];
  dependencies?: [string, string][];
  graphTasks?: { id: string; title: string; due: number; fetchedAt?: number }[];
  hiddenToday?: Record<string, number>;
  dismissedMemories?: string[];
  aiLinks?: boolean;
  matchKey?: string | null;
  hiddenMatches?: [string, string][];
  knowledgeProjects?: string[];
  hasGlobalKnowledge?: boolean;
  localSummaries?: boolean;
  links?: { path: string; id: string; source: string; project: string }[];
  domains?: Record<string, string>;
  extensionPath?: string;
  noteReview?: { source: string; token: string; files: string[] } | null;
  sources: Record<string, Source>;
  checkpoints: Checkpoint[];
  unassigned: Checkpoint[];
  recommendation: {
    current: Choice | null;
    suggested: Choice | null;
    alternatives: Choice[];
    reason: string;
    warnings: string[];
    deadlineWarning: boolean;
  };
  refreshedFor: "remember" | "idle" | "switch" | "change" | null;
}
export type Correction =
  | { type: "pin"; pinned: boolean }
  | { type: "done"; done: boolean }
  | { type: "dismiss"; dismissed: boolean }
  | { type: "later"; until: number | null }
  | { type: "waiting" | "replace"; text: string }
  | { type: "relink"; projectId: string }
  | { type: "split"; at: number };

export type MemoryGoal = { checkpoint: string; source: string; text: string; goal: { at: number; proof: string } };
type Citation = Pick<Checkpoint, "id" | "revision"> & { goal?: MemoryGoal["goal"] };
export interface KnowledgeEntry {
  id: string;
  kind: "decision" | "preference" | "solution";
  projectId: string | null;
  text: string;
  evidence: string;
  sources: Citation[];
}
export interface KnowledgeHit extends KnowledgeEntry {
  sources: (Citation & { projectId: string; source: string; at: number })[];
  at: number;
  replaces: string | null;
  lastKnown: boolean;
}
export interface KnowledgeScope {
  projectId: string | null;
  crossProject: boolean;
  history: boolean;
}
export interface AskScope {
  projectId: string | null;
  crossProject: boolean;
  policyRevision: number;
  approval?: string;
}
export interface Answer {
  exportKey?: string | null;
  generation: number;
  sourceIds: string[];
  evidence: (Pick<KnowledgeHit, "sources" | "projectId" | "text" | "evidence" | "at" | "lastKnown"> &
    { sourceId: string; kind: string })[];
  preview?: string | null;
  allowed: { sourceId: string; text: string }[];
  summary?: { highlights: { sourceId: string; provenance: "inferred" }[] } | null;
}
export const askLocal = (question: string, scope: AskScope): Promise<Answer> => api.askLocal(question, scope);

export type ExportSelection =
  | { kind: "agentMemory"; projectId: string | null; entries: { id: string; at: number }[]; policyRevision: number }
  | { kind: "knowledge"; id: string; at: number; policyRevision: number }
  | { kind: "draft"; id: string; policyRevision: number }
  | { kind: "checkpoint"; id: string; revision: number; policyRevision: number }
  | { kind: "answer"; question: string; scope: AskScope; key: string };
export type MemoryAgent = "Claude" | "Codex" | "Antigravity";
export type ExportTarget =
  | { kind: "agent"; agent: MemoryAgent }
  | { kind: "private" | "chat" }
  | { kind: "mission"; id: string; updatedAt: string }
  | { kind: "brief"; projectId: string; privateProjectId: string; version: number; before: string }
  | { kind: "inbox"; dir: string };
export type ExportPayload =
  | { kind: "agent"; agent: MemoryAgent; text: string }
  | { kind: "private" | "chat" | "brief"; text: string }
  | { kind: "mission"; source: MissionSource }
  | { kind: "inbox"; proposal: { body: string; [field: string]: unknown } };
export interface ExportPreview { token: string; expiresAt: number; payload: ExportPayload }

// Never put an unsent draft into router history, synced state or a URL.
let chatDraft = "";
export function stageChatDraft(text: string) {
  chatDraft = text;
  setTimeout(() => { if (chatDraft === text) chatDraft = ""; }, 5000);
}
export const readChatDraft = () => chatDraft;
export function clearChatDraft() { chatDraft = ""; }

type Scope =
  | { type: "project"; id: string }
  | { type: "time"; start: number; end: number }
  | { type: "origin"; origin: string };
export type Control =
  | { type: "dismissMemory"; key: string }
  | { type: "restoreMemories" }
  | { type: "hideToday"; key: string; until: number }
  | { type: "restoreToday" }
  | { type: "projectDependency"; project: string; requires: string; linked: boolean }
  | { type: "aiLinks"; enabled: boolean }
  | { type: "hideMatch"; a: string; b: string; hidden: boolean }
  | { type: "projectLink"; a: string; b: string; linked: boolean }
  | { type: "deferDeck"; id: string; until: number | null }
  | { type: "dismissReceipt"; id: string }
  | { type: "enableGrant"; scope: GrantScope }
  | { type: "revokeGrant"; id: string }
  | { type: "localSummaries"; enabled: boolean }
  | { type: "confirmKnowledge"; entry: KnowledgeEntry & { confirmed: true }; replaces: string | null }
  | { type: "forgetKnowledge"; id: string }
  | { type: "domain"; domain: string; project: string | null }
  | { type: "browserHost"; install: boolean; actingMode: boolean }
  | { type: "correct"; id: string; edit: Correction }
  | { type: "source"; source: string; enabled: boolean; importDays?: number }
  | { type: "pause"; paused: boolean }
  | { type: "exclusion"; origin: string; excluded: boolean }
  | { type: "forget"; scope: Scope }
  | { type: "retention"; days: number }
  | { type: "reconnect"; source: string }
  | { type: "previewNotes"; source: string }
  | { type: "confirmNotes"; source: string; token: string }
  | { type: "cancelNotes" }
  | { type: "chooseRoot"; revision: number }
  | { type: "chooseLink"; source: string; project: string }
  | { type: "removeLink"; id: string }
  | { type: "removeRoot"; id: string; revision: number };

interface Feed<T> { live: true; fetchedAt: number; items: T[] }
interface Appointment { id: string; title: string; at: number; endAt?: number; who?: string }
interface MissionChange {
  id: string;
  projectId: string;
  cwd?: string;
  at: number;
  kind: "goal" | "plan" | "accepted" | "review" | "exit" | "failed";
  text: string;
  runId?: string;
}
export interface ContextInput {
  foregroundOnly?: boolean;
  tasks?: Feed<Appointment>;
  calendar?: Feed<Appointment>;
  missions?: Feed<MissionChange>;
}

// Only an observed change dates a field that has no revision timestamp of
// its own. Never restamp old plan text or acceptance after unrelated edits.
export class MissionProjection {
  private previous = new Map<string, {
    status: Mission["status"]; goal: string; step?: string; updated: number;
    changes: MissionChange[];
  }>();

  update(missions: Mission[]): MissionChange[] {
    const next: typeof this.previous = new Map();
    const items: MissionChange[] = [];
    for (const m of missions) {
      if (!m.projectId || m.status === "draft" || m.status === "archived") continue;
      const link = { id: m.id, projectId: m.projectId, cwd: m.cwd || undefined };
      const key = JSON.stringify([m.id, m.projectId, m.cwd]);
      const prev = this.previous.get(key);
      const updated = Date.parse(m.updatedAt);
      const created = Date.parse(m.createdAt);
      const goal = m.objective.slice(0, 512);
      const step = m.plan.find(p => !p.done)?.text;
      const changes: MissionChange[] = [];
      function add(kind: MissionChange["kind"], text: string, changed: boolean, initial?: number) {
        const at = prev && changed && updated > prev.updated
          ? updated : prev?.changes.find(c => c.kind === kind && c.text === text)?.at ?? initial;
        if (at) changes.push({ ...link, kind, text, at });
      }
      add("goal", goal, prev?.goal !== goal, created);
      if (m.status === "complete") {
        add("accepted", "Mission result accepted", prev?.status === "review");
      } else if (m.status === "review") {
        const finished = m.runs.at(-1)?.finishedAt;
        add("review", "Review the mission result", prev?.status !== "review",
          finished ? Date.parse(finished) : undefined);
      } else if (step) {
        add("plan", step, prev?.step !== step, created === updated ? created : undefined);
      }
      next.set(key, { status: m.status, goal, step, updated, changes });
      items.push(...changes);
      for (const run of m.runs) {
        if (!run.finishedAt || !["done", "failed"].includes(run.status) || (run.cwd && run.cwd !== m.cwd)) continue;
        const failed = run.status === "failed";
        items.push({ ...link, runId: run.requestId, at: Date.parse(run.finishedAt),
          kind: failed ? "failed" : "exit", text: failed ? "Mission run failed" : "Mission run finished" });
      }
    }
    this.previous = next;
    return items;
  }
}

// Deck has no occurrence ID. Distinguish simultaneous titles without
// exposing the title in an origin or relying on the order of the feed.
function occurrence(title: string, start: number, end: number): string {
  let hash = 2166136261;
  for (let i = 0; i < title.length; i++) hash = Math.imul(hash ^ title.charCodeAt(i), 16777619);
  return [start, end, hash >>> 0].join("-");
}

export function projectContext(
  state: Snapshot, deck: DeckDashboard | null, fetchedAt: number | undefined,
  missions: MissionChange[] | null, now: number, hiddenTags: readonly string[] = [],
): ContextInput {
  const input: ContextInput = {};
  if (state.paused) return input;
  if (state.sources.missions?.enabled && missions) {
    input.missions = { live: true, fetchedAt: now, items: missions };
  }
  if (!deck?.live || !fetchedAt) return input;
  const fresh = now >= fetchedAt && now - fetchedAt <= 600_000;
  if (state.sources.tasks?.enabled && deck.tasksLive) {
    const hidden = new Set(hiddenTags.map(tag => tag.toLowerCase()));
    input.tasks = { live: true, fetchedAt, items: fresh ? deck.tasks
      .filter(t => !t.tags?.some(tag => hidden.has(tag.toLowerCase())))
      .map(t => ({ id: t.id, title: t.name, at: Date.parse(t.due) }))
      .filter(t => Number.isFinite(t.at)) : [] };
  }
  if (state.sources.calendar?.enabled && deck.eventsLive) {
    input.calendar = { live: true, fetchedAt, items: fresh ? deck.events.map(e => {
      const at = Date.parse(e.start), endAt = Date.parse(e.end);
      return { id: occurrence(e.title, at, endAt), title: e.title, at, endAt, who: e.who };
    }).filter(e => Number.isFinite(e.at) && Number.isFinite(e.endAt)) : [] };
  }
  return input;
}

type Bridge = Pick<typeof api, "continuityRead" | "continuityControl" | "continuityRefresh">;
export const isContinuityDesktop = () => isTauri() && !isSnapshot();
export const collecting = (s: Snapshot) => !s.paused && Object.values(s.sources).some(x => x.enabled);

export class ContinuityClient {
  private value: Snapshot | null = null;
  private notice = "";
  private epoch = 0;
  private writes = 0;
  private reading = false;
  private scanning: Promise<void> | null = null;
  private requested = 0;
  private rememberEpoch: number | null = null;
  private listeners = new Set<() => void>();

  constructor(private desktop: () => boolean, private bridge: Bridge) {}
  get = () => this.value;
  getNotice = () => this.notice;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(value: Snapshot | null, notice = "") {
    this.value = value;
    this.notice = notice;
    for (const listener of this.listeners) listener();
  }

  async read(notice = "") {
    if (!this.desktop() || this.reading || this.writes) return;
    const epoch = ++this.epoch;
    this.reading = true;
    try {
      const next = await this.bridge.continuityRead();
      if (epoch === this.epoch) this.publish(next, notice);
    } catch {
      if (epoch === this.epoch) this.publish(null, "Couldn't open your private history. Trying again…");
    } finally { this.reading = false; }
  }

  async dispatch(change: Control): Promise<Snapshot> {
    // Stopping work must reach the native writer even during another dialog.
    const stop = change.type === "revokeGrant" || (change.type === "pause" && change.paused);
    if (!this.desktop() || !this.value || (!stop && (this.writes || this.reading))) {
      if (this.value) this.publish(this.value, "Private history is busy. Wait for the current change and try again.");
      throw new Error("Private history unavailable or busy.");
    }
    if (change.type === "confirmNotes" && (this.value.paused || this.value.noteReview?.source !== change.source ||
        this.value.noteReview.token !== change.token)) throw new Error("Review the latest file list.");
    const epoch = ++this.epoch;
    ++this.writes;
    let failure = "";
    try {
      const result = await this.bridge.continuityControl({ ...change, generation: this.value.generation });
      // Native commits can finish in a different order from IPC requests.
      if (result.generation > this.value.generation ||
          (result.generation === this.value.generation && epoch === this.epoch)) {
        this.publish(result);
      }
      return result;
    } catch (error) {
      failure = error === "conflict" ? "History changed. Review the latest state and try again." : "Couldn't apply this change.";
      throw new Error(failure);
    } finally {
      --this.writes;
      if (failure && epoch === this.epoch) {
        if (this.reading || this.writes) this.publish(this.value, failure);
        else await this.read(failure);
      }
    }
  }

  async refresh(build: (s: Snapshot) => ContextInput, remember = false, foregroundOnly = false): Promise<void> {
    if (!this.desktop() || this.writes || this.reading || !this.value || !collecting(this.value)) return;
    // A lightweight poll must never displace a queued full refresh or save.
    if (foregroundOnly && (this.scanning || !(this.value.sources.foreground?.enabled || this.value.sources.browser?.enabled))) return;
    const epoch = this.epoch;
    const request = ++this.requested;
    // Coalesce to the newest projection while keeping an explicit save.
    // A control or reload changes epoch and invalidates any queued intent.
    if (remember) this.rememberEpoch = epoch;
    if (this.scanning) {
      await this.scanning;
      if (epoch !== this.epoch || request !== this.requested) return;
    }
    remember = this.rememberEpoch === epoch;
    this.rememberEpoch = null;
    const { generation } = this.value;
    const scan = async () => {
      try {
        const next = await this.bridge.continuityRefresh({ generation, remember, input: foregroundOnly ? { foregroundOnly } : build(this.value!) });
        if (epoch === this.epoch) this.publish(next);
      } catch (error) {
        if (epoch !== this.epoch) return;
        if (error === "conflict") return this.read();
        // Suppress old agenda items immediately. Preserve saved checkpoints.
        const old = this.value!;
        this.publish({ ...old, recommendation: { current: null, suggested: null, alternatives: [],
          reason: "Waiting for a fresh check", warnings: [], deadlineWarning: false },
          sources: Object.fromEntries(Object.entries(old.sources).map(([name, s]) =>
            [name, { ...s, status: s.enabled ? "stale" : s.status }])) }, "Couldn't check the sources. Trying again…");
      }
    };
    this.scanning = scan();
    try { await this.scanning; } finally { this.scanning = null; }
  }
}

export const continuity = new ContinuityClient(isContinuityDesktop, api);
export const dispatch = (change: Control) => continuity.dispatch(change);
export const useContinuity = () => useSyncExternalStore(continuity.subscribe, continuity.get);
export const useContinuityNotice = () => useSyncExternalStore(continuity.subscribe, continuity.getNotice);
