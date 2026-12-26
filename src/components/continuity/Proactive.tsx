import { useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import { dispatch, isContinuityDesktop, type KnowledgeHit, type Snapshot } from "../../lib/continuity/client";
import { nextLocalMidnight, planToday } from "../../lib/continuity/today";
import { Notice } from "../ui";
import { useProjectScopes } from "./Resume";
import { TodayPanel } from "./TodayPanel";

export function Proactive({ s, now }: { s: Snapshot; now: number }) {
  if (s.paused || !isContinuityDesktop() ||
      !Object.values(s.sources).some(src => src.enabled && !src.needsReview)) return null;
  const lookup = !!(s.hasGlobalKnowledge || s.knowledgeProjects?.length) && s.checkpoints.length > 0;
  // Drop all in-memory solutions synchronously on a policy, knowledge or scope change.
  return <DailyPlan key={s.policyRevision + "-" + lookup} s={s} now={now} lookup={lookup} />;
}

function DailyPlan({ s, now, lookup }: { s: Snapshot; now: number; lookup: boolean }) {
  const { links } = useProjectScopes({ s });
  const [solutions, setSolutions] = useState<KnowledgeHit[]>([]);
  const [pending, setPending] = useState(lookup);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!lookup) return;
    let cancelled = false;
    setPending(true);
    setNotice("");
    api.continuityLookup("", { projectId: null, crossProject: true, history: false }, s.policyRevision)
      .then(hits => { if (!cancelled) setSolutions(hits.filter(h => h.kind === "solution")); })
      .catch(() => { if (!cancelled) setNotice("Couldn't check your saved solutions."); })
      .finally(() => { if (!cancelled) setPending(false); });
    return () => { cancelled = true; };
  }, [lookup, s.policyRevision, attempt]);

  // A new source snapshot can arrive between Overview's half-minute clock ticks.
  const plan = useMemo(() => planToday(s, solutions, Math.max(now, Date.now()), links), [s, solutions, now, links]);
  async function save(key?: string) {
    setError("");
    try {
      await dispatch(key ? { type: "hideToday", key, until: nextLocalMidnight(Date.now()) } : { type: "restoreToday" });
    } catch { setError("Couldn't update hidden items. Try again."); }
  }
  return (
    <div>
      {/* Stays in sight: the button that failed can be further down. */}
      {error && <div className="sticky top-0 z-10 flow-root bg-bg pt-2"><Notice tone="bad">{error}</Notice></div>}
      <TodayPanel {...plan} pending={pending} notice={notice} onRetry={() => retry(n => n + 1)}
        onHide={save} onRestore={() => save()} />
    </div>
  );
}
