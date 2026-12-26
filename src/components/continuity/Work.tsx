// Questions about my own work, answered from the private history on this PC: on their page (pages/MyWork.tsx) and in the dialog of the one field (components/FieldDialog.tsx).

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "../../api";
import { askLocal, continuity, useContinuity, useContinuityNotice, type Answer, type MemoryGoal, type Snapshot } from "../../lib/continuity/client";
import { workContext, answerWork, needsEarlierGoal } from "../../lib/continuity/workAnswers";
import { workIntent } from "../../lib/continuity/workIntent";
import { EmptyState, ErrorState, Loading, Notice } from "../ui";
import { useProjectScopes } from "./Resume";

export const canAnswer = (s: Snapshot | null) => !!s && !s.paused && Object.values(s.sources).some(src => src.enabled);

/** Says why nothing can be answered: the history is still loading, unreadable, paused or has no source. */
export function WorkHistory({ children }: { children: (s: Snapshot) => ReactNode }) {
  const s = useContinuity();
  const notice = useContinuityNotice();
  if (!s) return notice ? <ErrorState message={notice} onRetry={() => void continuity.read()} /> :
    <Loading label="Loading your private history…" />;
  return <>
    <div role="status">{notice && <Notice tone="warn">{notice}</Notice>}</div>
    {canAnswer(s) ? children(s) :
      <EmptyState title={s.paused ? "Private history is paused." : "No work sources are turned on."}
        hint="Questions about your work are answered from the private history on this PC.">
        <Link className="btn" to="/settings?tab=general">Review workspace sources</Link>
      </EmptyState>}
  </>;
}

type Request = { question: string; intent: ReturnType<typeof workIntent>; earlier: boolean };
type Search = { request: Request; answer?: Answer; goals?: MemoryGoal[]; error?: string };

/** While there is no history to ask, the dialog's hooks still have to run. */
const NONE: Snapshot = { generation: -1, policyRevision: -1, paused: true, retentionDays: 0, exclusions: [], roots: [], sources: {}, checkpoints: [], unassigned: [],
  recommendation: { current: null, suggested: null, alternatives: [], reason: "", warnings: [], deadlineWarning: false }, refreshedFor: null };

// Questions stay out of chat history, router state, settings and provider calls.
export function useWork(snapshot: Snapshot | null) {
  const s = snapshot ?? NONE;
  const { policyRevision } = s;
  const { links } = useProjectScopes({ s });
  const [project, select] = useState("");
  const [request, setRequest] = useState<Request>();
  const [search, setSearch] = useState<Search>();
  // Other rules for the history: what was asked and answered under the old ones goes.
  const [rules, setRules] = useState(policyRevision);
  if (rules !== policyRevision) {
    setRules(policyRevision);
    select("");
    setRequest(undefined);
  }
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick(n => n + 1), 30_000);
    return () => clearInterval(timer);
  }, []);
  const ctx = useMemo(() => workContext(s, Date.now(), links), [s, links, tick, request]);
  const question = request?.question ?? "";
  const intent = request?.intent;
  const lookup = intent && !intent.issue && !intent.topics.length ? intent.terms.join(" ") : "";

  useEffect(() => {
    if (!request || (!lookup && !request.earlier)) return;
    let active = true;
    const scope = request.intent.project;
    // The private reader returns evidence only. No local-model approval or chat fallback.
    const read = lookup ? askLocal(lookup, { projectId: scope || null, crossProject: !scope, policyRevision })
      .then(answer => ({ answer })) : api.memoryGoals(scope || null, policyRevision).then(goals => ({ goals }));
    void read.then(result => { if (active) setSearch({ request, ...result }); })
      .catch(() => { if (active) setSearch({ request, error: "Couldn't check saved memories and notes, so this answer comes from your handoffs only." }); });
    return () => { active = false; };
  }, [request, lookup, policyRevision]);

  const current = search?.request === request ? search : undefined;
  const pending = !!(lookup || request?.earlier) && !current;
  const stale = current?.answer && current.answer.generation !== s.generation;
  const answer = useMemo(() => intent && !pending ? answerWork(ctx, intent, current?.answer, current?.goals) : null,
    [ctx, pending, intent, current]);
  function onAsk(text: string) {
    setSearch(undefined);
    if (!text) return setRequest(undefined);
    // Bind a named project once. If it disappears, never retry across all projects.
    const parsed = text === request?.question ? request.intent : workIntent(text, ctx.projects, project);
    const earlier = !parsed.issue && parsed.topics.includes("current") &&
      ctx.work.some(c => (!parsed.project || c.projectId === parsed.project) && needsEarlierGoal(c));
    setRequest({ question: text, intent: parsed, earlier });
  }
  const missing = project && !ctx.projects.some(p => p.id === project);
  return {
    projects: missing ? [{ id: project, name: "Unavailable project" }, ...ctx.projects] : ctx.projects,
    project, onProject: (id: string) => { select(id); onAsk(""); }, onClear: () => onAsk(""),
    onAsk, question, answer, pending,
    error: intent?.project && !ctx.projects.some(p => p.id === intent.project) ? "" :
      stale ? "Your sources were checked again since you asked, so this answer leaves out memories and notes." : current?.error ?? "",
  };
}
