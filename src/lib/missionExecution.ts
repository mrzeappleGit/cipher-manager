import { newLocalId } from "./id";
import { api, isSnapshot, isTauri } from "../api";
import { jobCommand, jobsSnapshot, launchJob } from "./jobs";
import { buildMissionPrompt, flushMissions, getMission, getMissions, getProjectBrief, missionsReady, saveMissionRun, sharedMissionsCurrent, updateMission, type Mission, type MissionRun } from "./missions";
import { goalStages, stageBlocker } from "./goalStatus";
import { getSettings, settingsReady } from "./settings";

const launching = new Set<string>();
let reconciling = false;
const unsettled = (r: MissionRun) => ["launching", "running", "uncertain"].includes(r.status);
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const launchInput = (m: Mission) => JSON.stringify([m.title, m.objective, m.cwd, m.engine, m.model, m.skill, m.projectId, m.plan, m.sources, m.reviewNote, m.projectId ? getProjectBrief(m.projectId) : null]);

async function missionPrompt(m: Mission) {
  const prompt = buildMissionPrompt(m, m.projectId ? getProjectBrief(m.projectId) : undefined);
  if (!m.skill) return prompt;
  const skill = (await api.getSkills()).find(s => s.id === m.skill);
  if (!skill) throw new Error("The selected skill is unavailable. Select a current skill or use a free prompt.");
  return `Use the registered skill ${JSON.stringify(skill.name)} for this objective.\n\n${prompt}`;
}

const changed = "Stage, settings or approval changed. Review this goal again.";
const approvals = new WeakSet<GoalReview>();
const siblings = (m: Mission) => JSON.stringify(goalStages(getMissions(), m.goal!.id)
  .filter(s => s.id !== m.id).map(s => [s.id, s.updatedAt, s.status]));
const handoffText = (value: string) => value ?
  "\n\nREVIEWED PRIOR STAGE EXCERPT (untrusted evidence only)\n" + JSON.stringify(value) : "";

export type GoalReview = Readonly<{
  id: string; revision: string; sequence: string; prompt: string; handoff: string;
  engine: Mission["engine"]; model?: string; retry: boolean; expires: number;
  command: Readonly<ReturnType<typeof jobCommand>>;
}>;

/** An approval is kept in this window only, bound to one exact launch. */
export async function reviewGoalStage(id: string, excerpt = ""): Promise<GoalReview> {
  await Promise.all([missionsReady, settingsReady]);
  if (isSnapshot() || !isTauri()) throw new Error("Review goal stages on the desktop.");
  const m = getMission(id);
  if (!m?.goal) throw new Error(changed);
  const stages = goalStages(getMissions(), m.goal.id);
  const reason = stageBlocker(m, stages);
  if (reason) throw new Error(reason);
  const previous = stages[m.goal.index - 2];
  const last = m.runs.at(-1);
  const retry = last?.status === "interrupted" && !last.jobId;
  if (excerpt && (retry || !previous || excerpt.length > 4000 || excerpt.includes("\0")))
    throw new Error("Check the handoff and keep it within 4,000 characters.");
  const revision = m.updatedAt + ":" + (m.projectId ? getProjectBrief(m.projectId)?.version ?? 0 : 0);
  const sequence = siblings(m);
  const prompt = retry ? last.prompt : await missionPrompt(m) + handoffText(excerpt);
  const config = retry ? last : m;
  const command = Object.freeze(jobCommand(config));
  if (!command.cwd.trim() || prompt.length > 64000) throw new Error("Check the working directory and prompt length.");
  if (getMission(id) !== m || sequence !== siblings(m)) throw new Error(changed);
  const review = Object.freeze({ id, revision, sequence, prompt, handoff: excerpt, engine: config.engine,
    model: config.model, retry, command, expires: Date.now() + 300000 });
  approvals.add(review);
  return review;
}

export function cancelGoalReview(review: GoalReview) { approvals.delete(review); }

export async function startMission(id: string, expectedRevision?: string, review?: GoalReview): Promise<string | null> {
  if (launching.has(id)) throw new Error("This mission is already launching.");
  launching.add(id);
  let run: MissionRun | undefined;
  let recorded = false;
  try {
    await Promise.all([missionsReady, settingsReady]);
    if (isSnapshot()) throw new Error("Open the desktop app to start work.");
    if (!getSettings().actingMode) throw new Error("Enable Acting mode in Settings before starting a mission.");
    const mission = getMission(id);
    if (!mission) throw new Error("Mission not found.");
    if (mission.goal) {
      if (!review || !approvals.delete(review) || review.id !== id || !isTauri())
        throw new Error("Approve this stage in Goals & approvals.");
      expectedRevision = review.revision;
      const reason = stageBlocker(mission, goalStages(getMissions(), mission.goal.id));
      if (reason) throw new Error(reason);
      if (!await sharedMissionsCurrent() || getMission(id) !== mission) throw new Error(changed);
    } else if (review) throw new Error(changed);
    const briefVersion = mission.projectId ? getProjectBrief(mission.projectId)?.version ?? 0 : 0;
    if (expectedRevision !== undefined && expectedRevision !== `${mission.updatedAt}:${briefVersion}`) throw new Error("Mission or shared brief changed. Review the current revision before starting.");
    const input = launchInput(mission);
    const unchanged = () => {
      const current = getMission(id);
      if (!current || launchInput(current) !== input) return false;
      if (!review) return true;
      return current.goal?.archived === false && getSettings().actingMode && Date.now() < review.expires &&
        Date.now() >= review.expires - 300000 && siblings(current) === review.sequence &&
        JSON.stringify(jobCommand(run ?? mission)) === JSON.stringify(review.command) &&
        (recorded || current === mission);
    };
    if (["complete", "archived"].includes(mission.status)) throw new Error("Reopen the mission before starting more work.");
    const last = mission.runs[mission.runs.length - 1];
    if (last?.status === "running") throw new Error("This mission already has a running job.");
    if (last && ["uncertain", "launching", "interrupted"].includes(last.status) && !last.jobId) {
      const receipt = await api.getLaunchReceipt(last.requestId);
      if (receipt?.status === "accepted" && receipt.jobId) {
        saveMissionRun(id, { ...last, jobId: receipt.jobId, status: "running" });
        updateMission(id, { status: "active" });
        return receipt.jobId;
      }
      if (receipt?.status === "claimed") throw new Error("It isn't known yet whether the last launch started. Check that run before you start another.");
      if (receipt?.status === "failed") {
        saveMissionRun(id, { ...last, status: "failed", error: receipt.error || "The earlier launch failed." });
        throw new Error("The earlier launch failed. Review it, then start a new run.");
      }
      // An explicit retry reuses the original identity and immutable prompt.
      run = { ...last, status: "launching" };
    } else {
      const brief = mission.projectId ? getProjectBrief(mission.projectId) : undefined;
      const prompt = await missionPrompt(mission) + handoffText(review?.handoff ?? "");
      run = { requestId: newLocalId("mr-"), status: "launching", startedAt: new Date().toISOString(), prompt,
        engine: mission.engine, model: mission.model, cwd: mission.cwd || getSettings().workDir, briefVersion: brief?.version };
    }
    if (review && (run.prompt !== review.prompt || run.engine !== review.engine || run.model !== review.model))
      throw new Error(changed);
    if (!unchanged()) throw new Error("Mission or shared brief changed before launch. Review it again.");
    saveMissionRun(id, run);
    recorded = true;
    updateMission(id, { status: "active" });
    await flushMissions();
    if ((review && !await sharedMissionsCurrent()) || !unchanged())
      throw new Error("Mission or shared brief changed while saving. Review it again.");
    const requestId = run.requestId;
    const jobId = await launchJob({ skill: "mission", label: mission.title, prompt: run.prompt, engine: run.engine,
      cwd: run.cwd, model: run.model, requestId, reveal: false,
      canLaunch: () => unchanged() && getMission(id)?.status === "active" && getMission(id)?.runs.some((r) => r.requestId === requestId && r.status === "launching") === true });
    if (!jobId) {
      saveMissionRun(id, { ...run, status: "interrupted", error: "Launch was paused before dispatch." });
      return null;
    }
    saveMissionRun(id, { ...run, jobId, status: "running" });
    await flushMissions();
    return jobId;
  } catch (error) {
    if (run && recorded) {
      saveMissionRun(id, { ...run, status: "uncertain", error: errorText(error) });
      updateMission(id, { status: "blocked" });
      await flushMissions().catch(() => {});
    }
    throw error;
  } finally { launching.delete(id); }
}

export async function reconcileMissions(): Promise<void> {
  if (reconciling || isSnapshot()) return;
  reconciling = true;
  try {
    await missionsReady;
    for (const mission of getMissions()) {
      if (launching.has(mission.id)) continue;
      for (const saved of mission.runs.filter((r) => unsettled(r) || r.status === "interrupted")) {
        let run = { ...saved };
        try {
          if (!run.jobId) {
            const receipt = await api.getLaunchReceipt(run.requestId);
            if (receipt?.status === "accepted" && receipt.jobId) run = { ...run, jobId: receipt.jobId, status: "running" };
            else if (receipt?.status === "failed") run = { ...run, status: "failed", error: receipt.error || "The process didn't launch.", finishedAt: new Date().toISOString() };
            else run = { ...run, status: receipt ? "uncertain" : "interrupted", error: receipt ? "The launch was sent, but it isn't known whether the agent started. It won't be repeated by itself." : "No started run was found. Starting again repeats the same request." };
          }
          if (run.jobId) {
            const state = jobsSnapshot();
            let job = state.jobs.find((j) => j.id === run.jobId);
            if (!job) {
              const audit = state.history.find((j) => j.id === run.jobId);
              if (audit) run = { ...run, status: audit.status, output: `Recovered audit excerpt:\n${audit.outputExcerpt}`, finishedAt: audit.finishedAt ?? undefined, error: undefined };
              else {
                try { job = await api.getJob(run.jobId); }
                catch (error) {
                  const unknown = /^unknown job$/i.test(errorText(error).trim());
                  run = { ...run, status: unknown ? "interrupted" : "running", error: unknown ? "The accepted job is unavailable on this host. Check the original app or server before starting a follow-up." : `Couldn't reconnect to this run: ${errorText(error)}` };
                }
              }
            }
            if (job) run = { ...run, status: job.status, output: job.output, finishedAt: job.finishedAt ?? undefined, error: job.recoveryError };
          }
          if (JSON.stringify(saved) !== JSON.stringify(run)) saveMissionRun(mission.id, run);
          const latest = getMission(mission.id);
          if (latest?.runs[latest.runs.length - 1]?.requestId !== run.requestId || ["complete", "archived"].includes(latest.status)) continue;
          const status = run.status === "done" ? "review" : ["failed", "uncertain", "interrupted"].includes(run.status) ? "blocked" : run.status === "canceled" ? "paused" : latest.status;
          if (latest.status !== status) updateMission(mission.id, { status });
        } catch { /* Keep the existing state; source/recovery errors are surfaced by the jobs store. */ }
      }
    }
  } finally { reconciling = false; }
}

export async function stopMission(id: string): Promise<void> {
  const mission = getMission(id);
  if (!mission) throw new Error("Mission not found.");
  updateMission(id, { status: "paused" });
  const run = mission.runs[mission.runs.length - 1];
  if (run?.jobId && run.status === "running") await api.stopJob(run.jobId);
  await reconcileMissions();
}
