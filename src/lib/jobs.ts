// Client-side store for headless `claude -p` runs. Starts jobs via the backend
// and polls their status until they finish, so the Jobs panel updates live.

import { useSyncExternalStore } from "react";
import { api } from "../api";
import { notifyDesktop } from "./notify";
import { flushSettings, getSettings, settingsReady } from "./settings";
import { notify } from "./toast";
import type { AuditEntry, Job } from "../types";

/** A finished run distilled into a dismissible pop-up card (the Jarvis-style
 * result trail): what ran, a tail of its output, and any vault files it wrote. */
export interface ResultCard {
  id: string;
  label: string;
  skill: string;
  ok: boolean;
  finishedAt: string;
  excerpt: string;
  files: Array<{ name: string; path: string }>;
}

interface JobsState {
  jobs: Job[];
  history: AuditEntry[];
  cards: ResultCard[];
  open: boolean;
  selected: string | null;
  recovering: boolean;
  error: string | null;
}

let state: JobsState = { jobs: [], history: [], cards: [], open: false, selected: null, recovering: false, error: null };
let listeners: Array<() => void> = [];
let pollTimer: ReturnType<typeof setInterval> | null = null;
let polling = false;
let recovery: Promise<void> | null = null;
const jobReads = new Map<string, Promise<Job>>();

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

function readJob(id: string): Promise<Job> {
  const pending = jobReads.get(id);
  if (pending) return pending;
  const request = api.getJob(id).finally(() => jobReads.delete(id));
  jobReads.set(id, request);
  return request;
}

function recoveryFailure(job: Job, error: unknown): Job {
  // Both desktop null results and the web endpoint's 404 use this exact sentinel.
  const missing = errorText(error) === "Unknown job";
  return {
    ...job,
    status: missing ? "interrupted" : job.status,
    recoveryError: missing
      ? "This job is unavailable on the current backend. Check the original app or server before starting a follow-up."
      : `Couldn't refresh this job: ${errorText(error)}`,
  };
}

function set(patch: Partial<JobsState>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

function upsert(job: Job) {
  const rest = state.jobs.filter((j) => j.id !== job.id);
  set({ jobs: [job, ...rest] });
}

function ensurePolling() {
  if (pollTimer) return;
  pollTimer = setInterval(poll, 900);
}

/** Restore jobs owned by the current backend without dispatching any work. */
export function recoverJobs(): Promise<void> {
  if (recovery) return recovery;
  const before = new Map(state.jobs.map((job) => [job.id, job]));
  set({ recovering: true });
  recovery = (async () => {
    try {
      const recovered = await api.listJobs();
      const updates = new Map(recovered.map((job) => [job.id, job]));
      let recoveryError: string | null = null;
      for (const job of before.values()) {
        if (updates.has(job.id) || !["running", "interrupted"].includes(job.status)) continue;
        if (state.jobs.find((current) => current.id === job.id) !== job) continue;
        // listJobs is capped, so absence alone cannot establish a lost process.
        try {
          updates.set(job.id, await readJob(job.id));
        } catch (error) {
          const unavailable = recoveryFailure(job, error);
          updates.set(job.id, unavailable);
          recoveryError = unavailable.recoveryError ?? null;
        }
      }
      const merged = new Map(state.jobs.map((job) => [job.id, job]));
      for (const job of updates.values()) {
        // A launch or poll completed while listJobs was pending: keep it.
        if (!merged.has(job.id) || merged.get(job.id) === before.get(job.id)) merged.set(job.id, job);
      }
      set({ jobs: [...merged.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)), error: recoveryError });
      if (state.jobs.some((job) => job.status === "running")) ensurePolling();
      await loadHistory();
    } catch (error) {
      set({ error: `Couldn't recover jobs: ${errorText(error)}` });
    } finally {
      recovery = null;
      set({ recovering: false });
    }
  })();
  return recovery;
}

async function poll() {
  if (polling) return;
  polling = true;
  try {
  const running = state.jobs.filter((j) => j.status === "running");
  if (running.length === 0) {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    return;
  }
  let pollError: string | null = null;
  for (const j of running) {
    try {
      const fresh = await readJob(j.id);
      upsert(fresh);
      if (fresh.status !== "running" && fresh.status !== "interrupted") {
        loadHistory();
        void addResultCard(fresh);
        // Phone push (ntfy) — so briefs/harvests land on the phone when the
        // user isn't at the PC. Configured via Settings → Remote access.
        {
          const ok = fresh.status === "done";
          import("./ntfy")
            .then((n) =>
              n.pushPhone(
                `${fresh.label} ${ok ? "finished" : "failed"}`,
                ok
                  ? (fresh.output ?? "").replace(/\s+/g, " ").trim().slice(-300) || "Done."
                  : "Check the Jobs panel output.",
                ok
              )
            )
            .catch(() => {});
        }
        if (getSettings().notifications) {
          const ok = fresh.status === "done";
          const view = () => viewJobResult(fresh);
          notify[ok ? "success" : "error"](
            `${fresh.label} ${ok ? "finished" : "failed"}, click to view`,
            view
          );
          // Tray case: the desktop notification informs (no click callback on
          // desktop — see notify.ts); the clickable toast covers the app itself.
          notifyDesktop(
            `${fresh.label} ${ok ? "finished" : "failed"}`,
            ok ? "The result is ready in Cipher Manager." : "Check the Jobs panel output.",
            view
          );
        }
      }
    } catch (error) {
      const unavailable = recoveryFailure(j, error);
      if (state.jobs.find((current) => current.id === j.id) === j) upsert(unavailable);
      pollError = unavailable.recoveryError ?? `Couldn't refresh jobs: ${errorText(error)}`;
    }
  }
  set({ error: pollError });
  } finally {
    polling = false;
  }
}

/** Whether a job for this skill is currently running (dedup guard for
 * assistant-initiated runs). */
export function hasRunningJob(skill: string): boolean {
  return state.jobs.some((j) => j.skill === skill && j.status === "running");
}

/** Distill a finished job into a result card, including vault files the run
 * wrote (anything modified after the job started). */
async function addResultCard(j: Job): Promise<void> {
  const out = j.output.trim();
  const excerpt = out.length > 280 ? `…${out.slice(-280)}` : out;
  let files: ResultCard["files"] = [];
  const vaultDir = getSettings().vaultDir.trim();
  // Auto-land: approve what the run just proposed, before listing files, so the
  // notes show on the card and ride the git sync below.
  if (vaultDir && getSettings().memoryAutoPromote) {
    try {
      const r = await api.inboxDecideAll(vaultDir);
      if (r.failed > 0) notify.error(`${r.failed} memory notes failed to land${r.firstError ? `: ${r.firstError}` : ""}`);
    } catch {
      /* web-only client or inbox unreadable — proposals stay pending */
    }
  }
  if (vaultDir && j.startedAt) {
    try {
      const started = new Date(j.startedAt).getTime();
      files = (await api.listVault(vaultDir))
        .filter((d) => d.modified && new Date(d.modified).getTime() >= started)
        .slice(0, 5)
        .map((d) => ({ name: d.name, path: d.path }));
    } catch {
      /* vault unreadable — card still useful without file links */
    }
  }
  const card: ResultCard = {
    id: j.id,
    label: j.label,
    skill: j.skill,
    ok: j.status === "done",
    finishedAt: j.finishedAt ?? new Date().toISOString(),
    excerpt,
    files,
  };
  set({ cards: [card, ...state.cards.filter((c) => c.id !== card.id)].slice(0, 6) });

  // The run wrote to the vault → push the GitHub backup. No-ops for non-repo
  // vaults; only failures surface.
  if (files.length > 0) {
    api
      .syncVaultGit(vaultDir)
      .catch((e) => notify.error(`Vault sync failed: ${e instanceof Error ? e.message : String(e)}`));
  }
}

/** CLIs that can run a headless job. */
export type Engine = "claude" | "codex" | "gemini";

export function dismissCard(id: string): void {
  set({ cards: state.cards.filter((c) => c.id !== id) });
}

export function clearCards(): void {
  set({ cards: [] });
}

/** Where "view result" goes: brief-ish runs open Documents on the newest brief
 * (ponytail: name heuristic; a per-skill "result target" if more skills need it),
 * everything else opens the Jobs panel on that job's output. */
function viewJobResult(j: Job): void {
  if (/brief/i.test(`${j.skill} ${j.label}`)) {
    window.location.hash = "#/documents?open=brief";
  } else {
    openJobs(j.id);
  }
}

/** What a headless run needs; shared by launchJob and startJob. */
export interface JobParams {
  skill: string;
  label: string;
  prompt: string;
  /** Stable identifier for one launch attempt; duplicates never execute twice. */
  requestId?: string;
  /** Working directory override; defaults to the settings workDir. */
  cwd?: string;
  /** Model override, passed to the CLI as `--model <x>` (default: CLI default). */
  model?: string;
  /** Open the Jobs panel on start (default true; automations pass false). */
  reveal?: boolean;
  /** Which CLI runs it (default "claude"). */
  engine?: Engine;
  /** Recheck queued work after settings writes, immediately before dispatch. */
  canLaunch?: () => boolean;
}

/** Use the same command configuration for approval and dispatch. */
export function jobCommand(params: Pick<JobParams, "engine" | "cwd" | "model">) {
  const s = getSettings();
  const cwd = params.cwd?.trim() || s.workDir;
  const model = params.model?.trim();
  const engine = params.engine ?? "claude";
  // Codex/Gemini take -m for the model; Claude takes --model (and its own args).
  const [bin, args] =
    engine === "codex"
      ? [s.codexBin, [s.codexArgs, model && `-m ${model}`]]
      : engine === "gemini"
        ? [s.geminiBin, [s.geminiArgs, model && `-m ${model}`]]
        : [s.claudeBin, [s.claudeArgs, model && `--model ${model}`]];
  return {
    bin,
    args: args.filter(Boolean).join(" "),
    cwd,
    // The backend turns this into --add-dir for Claude runs, so skills can
    // read the vault and file their reports there.
    vaultDir: s.vaultDir.trim() || undefined,
  };
}

/** Launch a headless run. Throws the launch error; returns null only when
 * `canLaunch` declines. Scheduled automations call this directly so a failed
 * launch can back off instead of toasting every tick. */
export async function launchJob(params: JobParams): Promise<string | null> {
  await settingsReady;
  if (!getSettings().actingMode) throw new Error("Enable Acting mode before running jobs.");
  await flushSettings();
  if (!getSettings().actingMode) throw new Error("Acting mode was turned off before launch.");
  if (params.canLaunch && !params.canLaunch()) return null;
  const command = jobCommand(params);
  const { cwd } = command;
  const id = await api.runSkill({
    skill: params.skill, label: params.label, prompt: params.prompt,
    requestId: params.requestId, ...command,
  });
  const now = new Date().toISOString();
  if (!state.jobs.some((job) => job.id === id)) upsert({
    id,
    skill: params.skill,
    label: params.label,
    status: "running",
    output: "",
    exitCode: null,
    cwd: cwd || null,
    startedAt: now,
    finishedAt: null,
  });
  if (params.reveal !== false) set({ open: true, selected: id });
  ensurePolling();
  return id;
}

/** Kick off a headless run and reveal the Jobs panel; launch errors toast. */
export async function startJob(params: JobParams): Promise<string | null> {
  try {
    return await launchJob(params);
  } catch (e) {
    notify.error(`Couldn't start: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/** Ask the backend to stop a running job; the poll picks up the new status. */
export async function cancelJob(id: string): Promise<void> {
  try {
    await api.stopJob(id);
  } catch (e) {
    notify.error(`Couldn't stop: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Load the persisted audit log (history that survives restarts). */
export async function loadHistory(): Promise<void> {
  try {
    const h = await api.getAudit(100);
    set({ history: h });
  } catch {
    /* ignore */
  }
}

export function openJobs(id?: string) {
  set({ open: true, selected: id ?? state.selected ?? state.jobs[0]?.id ?? null });
  loadHistory();
}
export function closeJobs() {
  set({ open: false });
}
export function selectJob(id: string) {
  set({ selected: id });
}

function subscribe(l: () => void): () => void {
  listeners.push(l);
  return () => {
    listeners = listeners.filter((x) => x !== l);
  };
}
const getSnapshot = () => state;

export function useJobs(): JobsState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Non-React access to the jobs store, for modules that react to job changes
 * (the AI shell reports finished runs into its thread). */
export const subscribeJobs = subscribe;
export const jobsSnapshot = getSnapshot;
