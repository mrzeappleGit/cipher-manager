// Gathers what the Rust side can't know (deck needs tokens, vault dir is a
// setting) and pushes the baked snapshot to your server. Called hourly by
// CloudSyncRunner and by the Settings push-now button.
import { api } from "../api";
import { getSettings } from "./settings";
import { keyConfigured, keyRef } from "./secrets";
import { ntfyConfigured, pushPhone } from "./ntfy";
import { notify } from "./toast";
import { getTodos } from "./deckStore";
import { getMissions, type Mission } from "./missions";
import type { DeckDashboard, Job, SnapshotDoc, TaskDetail } from "../types";

const DOC_CAP = 20;
let failureToastShown = false; // one nag per app session, not one per hour
let failurePinged = false; // one phone ping per failure streak, reset on success
let vaultToastShown = false; // one vault-sync nag per app session for automatic runs
const VAULT_SYNC_TIMEOUT_MS = 90_000;
const TEXT_CAP = 4000;

/** Turns a vault sync outcome into a one-line problem, or null when it went fine. */
export function vaultSyncProblem(
  outcome: { ok: true; message: string } | { ok: false; error: unknown }
): string | null {
  if (!outcome.ok) return outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
  const at = outcome.message.indexOf("cloud mirror push failed");
  return at < 0 ? null : outcome.message.slice(at).trim();
}

// Keeps `keep` end of long text; the ellipsis marks the cut side.
const clip = (t: string, keep: "head" | "tail") =>
  t.length <= TEXT_CAP ? t : keep === "tail" ? `…${t.slice(-TEXT_CAP)}` : `${t.slice(0, TEXT_CAP)}…`;

/** Job output can be 512 KiB; the snapshot reader only needs the tail. */
export function slimJobs(jobs: Job[]): Job[] {
  return jobs.map((j) => ({
    ...j,
    output: clip(j.output, "tail"),
    ...(j.recoveryError === undefined ? {} : { recoveryError: clip(j.recoveryError, "tail") }),
  }));
}

/** Mission run prompts/outputs can be 64k characters each; source text is capped at 4000 in the store already. */
export function slimMissions(missions: Mission[]): Mission[] {
  return missions.map((m) => ({
    ...m,
    sources: m.sources.map((x) => ({ ...x, text: clip(x.text, "head") })),
    runs: m.runs.map((r) => ({
      ...r,
      prompt: clip(r.prompt, "head"),
      ...(r.output === undefined ? {} : { output: clip(r.output, "tail") }),
      ...(r.error === undefined ? {} : { error: clip(r.error, "tail") }),
    })),
  }));
}

// shortcut: only the 30 nearest-due tasks get detail (4 Asana requests each, free plans allow 150/min); upgrade by folding notes into the list fetch in asana.rs if more are needed.
const TASK_DETAIL_CAP = 30;
const COMMENT_CAP = 10; // readers open one task at a time, so per-task caps are enough

/** Attaches description, comments, subtasks and attachments to each task, so a reader of the snapshot sees the whole task. */
export async function withTaskDetail(
  deck: DeckDashboard,
  fetchDetail: (gid: string) => Promise<TaskDetail>
): Promise<DeckDashboard> {
  if (!deck.tasksLive) return deck; // sample tasks have no Asana id
  const details = new Map<string, TaskDetail>();
  const ids = deck.tasks.slice(0, TASK_DETAIL_CAP).map((t) => t.id);
  for (let i = 0; i < ids.length; i += 4) {
    await Promise.all(
      ids.slice(i, i + 4).map(async (id) => {
        try {
          const d = await fetchDetail(id);
          details.set(id, {
            ...d,
            notes: clip(d.notes, "head"),
            comments: d.comments.slice(-COMMENT_CAP).map((c) => ({ ...c, text: clip(c.text, "head") })),
          });
        } catch {
          /* this task goes out without detail */
        }
      })
    );
  }
  return { ...deck, tasks: deck.tasks.map((t) => (details.has(t.id) ? { ...t, detail: details.get(t.id) } : t)) };
}

export async function pushCloudSnapshotNow(manual: boolean): Promise<void> {
  const s = getSettings();
  if (!s.sshHost.trim() || !s.snapshotRemotePath.trim()) {
    if (!manual) return;
    const error = new Error("Configure an SSH host and snapshot file path in Settings first.");
    notify.error(error.message);
    throw error;
  }
  // Mirror the vault first so the cloud copy is never older than the snapshot.
  if (s.vaultDir) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      api.syncVaultGit(s.vaultDir).then(
        (message) => ({ ok: true as const, message }),
        (error: unknown) => ({ ok: false as const, error })
      ),
      new Promise<{ ok: false; error: Error }>((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, error: new Error("vault sync timed out") }), VAULT_SYNC_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
    const problem = vaultSyncProblem(outcome);
    if (problem) {
      if (manual || !vaultToastShown) {
        notify.error(`Vault sync: ${problem}`);
        vaultToastShown = true;
      }
      console.error("vault sync problem:", problem);
    }
  }
  let deck: DeckDashboard | undefined;
  try {
    if (s.icsUrls.length > 0 || keyConfigured("asana-token", s.asanaToken)) {
      deck = await api.getDeck({
        icsUrls: s.icsUrls,
        asanaToken: keyRef("asana-token", s.asanaToken),
        asanaProject: s.asanaProject,
        asanaWorkspace: s.asanaWorkspace,
      });
      deck = await withTaskDetail(deck, (gid) => api.getTaskDetail(keyRef("asana-token", s.asanaToken), gid));
    }
  } catch {
    /* deck unavailable — push the rest anyway */
  }
  let docs: SnapshotDoc[] | undefined;
  try {
    if (s.vaultDir) {
      const files = (await api.listVault(s.vaultDir))
        .sort((a, b) => (b.modified ?? "").localeCompare(a.modified ?? ""))
        .slice(0, DOC_CAP);
      docs = await Promise.all(
        files.map(async (f) => ({
          path: f.path,
          name: f.name,
          modified: Date.parse(f.modified ?? "") || 0,
          content: await api.readVaultFile(s.vaultDir, f.path).catch(() => ""),
        }))
      );
    }
  } catch {
    /* vault unavailable — push the rest anyway */
  }
  let jobs: Job[] | undefined;
  try {
    jobs = await api.listJobs();
  } catch {
    /* jobs unavailable — push the rest anyway */
  }
  try {
    await api.pushCloudSnapshot(
      { deck, docs, todos: getTodos().map(({ id, text, done, createdAt }) => ({ id, text, done, createdAt })),
        jobs: jobs && slimJobs(jobs), missions: slimMissions(getMissions()) },
      s.sshHost,
      s.snapshotRemotePath
    );
    failurePinged = false; // next failure streak pings again
    if (manual) notify.success("Snapshot pushed. The phone copy is up to date.");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (manual || !failureToastShown) {
      notify.error(`Cloud snapshot push failed: ${msg}`);
      failureToastShown = true;
    }
    if (!manual && !failurePinged && ntfyConfigured()) {
      failurePinged = true;
      void pushPhone("Cloud snapshot push failed", msg, false).catch(() => {});
    }
    console.error("cloud snapshot push failed:", msg);
    if (manual) throw e;
  }
}
