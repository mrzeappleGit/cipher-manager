import type { Mission } from "./missions";

export function goalStages(missions: Mission[], id: string) {
  return missions.filter(m => m.goal?.id === id).sort((a, b) => a.goal!.index - b.goal!.index);
}

const pending = (m: Mission) => m.runs.some(r => ["running", "launching", "uncertain"].includes(r.status));
export const accepted = (m: Mission) => m.status === "complete" && m.runs.at(-1)?.status === "done";

// Used by both the board and the launch boundary. A finished process
// doesn't count as acceptance, and an absent predecessor can't unlock work.
export function stageBlocker(m: Mission, stages: Mission[]): string {
  const goal = m.goal;
  if (!goal || stages.length !== goal.count || stages.some((s, i) => !s.goal ||
      s.goal.index !== i + 1 || s.goal.count !== goal.count || s.goal.id !== goal.id ||
      s.goal.title !== goal.title || s.goal.due !== goal.due || s.goal.archived !== goal.archived) ||
      stages[goal.index - 1]?.id !== m.id) return "Stage sequence changed. Check the saved missions.";
  if (goal.archived) return "Restore the goal to continue.";
  if (accepted(m)) return "Result accepted.";
  if (pending(m)) return "Open the mission to check the run.";
  if (stages.some(pending)) return "Another stage is running, or its run has to be checked first.";
  const before = stages.find(s => s.goal!.index < goal.index && !accepted(s));
  if (before) return "Waiting for acceptance of stage " + before.goal!.index + ".";
  if (m.status === "paused") return "Resume planning in the mission.";
  if (m.status === "archived") return "Restore this mission first.";
  if (m.status === "complete") return "Reopen this mission to verify its result.";
  if (m.runs.at(-1)?.status === "interrupted" && m.runs.at(-1)?.jobId)
    return "Check the accepted job on the original host before continuing.";
  return "";
}

export function goalViews(missions: Mission[], now: number) {
  const ids = new Set(missions.flatMap(m => m.goal ? [m.goal.id] : []));
  return [...ids].map(id => {
    const group = goalStages(missions, id);
    const { title, due, archived, count } = group[0].goal!;
    const progress = Math.min(100, Math.round(group.filter(accepted).length * 100 / count));
    const overdue = !!due && progress < 100 && !archived && new Date(due + "T23:59:59.999").getTime() < now;
    return { id, title, due, archived, progress, overdue, stages: group.map(m => {
      const reason = stageBlocker(m, group);
      return { id: m.id, title: m.title, objective: m.objective, engine: m.engine, status: m.status,
        ready: !reason, reason: reason || (m.status === "review" ? "Review the result or request another pass." :
          m.runs.length ? "Review before trying again." : "Ready for approval."), complete: accepted(m), running: pending(m), run: m.runs.at(-1)?.status };
    }) };
  });
}
