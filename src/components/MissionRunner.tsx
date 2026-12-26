import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { isSnapshot } from "../api";
import { ConversationReady } from "../lib/conversationStatus";
import { loadHistory, recoverJobs } from "../lib/jobs";
import { reconcileMissions } from "../lib/missionExecution";
import { buildMissionPrompt, getMissionChangeOrigin, getProjectBrief, retryMissionHydration, useMissionConnection, useMissions } from "../lib/missions";
import { Notice, TryAgain } from "./ui";
import { activateConversation, setConversationContext, useShell } from "../lib/shell";

/** Main window only. Reconciliation reads existing work; it never launches it. */
export function MissionRunner() {
  useEffect(() => {
    if (isSnapshot()) return;
    let alive = true;
    const refresh = async () => { await Promise.all([recoverJobs(), loadHistory()]); if (alive) await reconcileMissions(); };
    void refresh();
    const timer = setInterval(() => { void reconcileMissions(); }, 3000);
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    return () => { alive = false; clearInterval(timer); window.removeEventListener("focus", onFocus); };
  }, []);
  return null;
}

export function ConversationRouter({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const missions = useMissions();
  const { busy } = useShell();
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const connectionError = useMissionConnection();
  const current = useRef<string | null>(null);
  const switching = useRef(false);
  const blocked = useRef<string | null>(null);
  const mounted = useRef(true);
  const missionId = /^\/missions\/([^/]+)$/.exec(pathname)?.[1];
  const mission = missions.find((m) => m.id === missionId);
  const id = mission?.id;
  const key = id ?? "general";
  const desired = useRef(key);
  desired.current = key;
  const context = mission ? buildMissionPrompt(mission, mission.projectId ? getProjectBrief(mission.projectId) : undefined) : "";
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (isSnapshot()) { setReady(false); return; }
    if (current.current === key) { setConversationContext(context, id ? getMissionChangeOrigin(id) : "user"); blocked.current = null; setReady(true); setError(""); return; }
    setReady(false);
    if (busy || switching.current || blocked.current === key) return;
    switching.current = true;
    setError("");
    void activateConversation(id, context).then(() => {
      current.current = key;
      blocked.current = null;
      if (mounted.current && desired.current === key) { setReady(true); setError(""); }
    }).catch((e) => {
      blocked.current = key;
      if (mounted.current && desired.current === key) setError(String(e));
    }).finally(() => { switching.current = false; if (mounted.current) setAttempt((n) => n + 1); });
  }, [key, id, context, busy, attempt]);
  return <ConversationReady.Provider value={ready && current.current === key}>
    {connectionError && (
      <Notice tone="bad" className="page-notice">
        {connectionError}{" "}
        <TryAgain onRetry={() => { void retryMissionHydration().catch(() => {}); }} />
      </Notice>
    )}
    {error && (
      <Notice tone="bad" className="page-notice">
        Conversation unavailable: {error}{" "}
        <TryAgain onRetry={() => { blocked.current = null; setAttempt((n) => n + 1); }} />
      </Notice>
    )}
    {children}
  </ConversationReady.Provider>;
}
