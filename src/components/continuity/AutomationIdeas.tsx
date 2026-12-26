import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { automationIdeas, type AutomationIdea } from "../../lib/continuity/automationIdeas";
import { continuity, dispatch, isContinuityDesktop, type GrantScope, type Snapshot } from "../../lib/continuity/client";
import { fmtClock } from "../../lib/deck";
import { getSettings } from "../../lib/settings";
import { Button, cn, Field, SectionTitle, Status, type Tone } from "../ui";
import { projectName } from "./Grants";
import { sourceTitle, When } from "./parts";

type Props = { snapshot: Snapshot; actingMode: boolean; now: number };
type Review = Pick<AutomationIdea, "key" | "revision" | "sources"> & {
  time: string; limit: string; expiresAt: number;
};
const time = (minute: number) => [Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, "0")).join(":");

function proposal({ key, revision, sources, trigger }: AutomationIdea, now: number): Review {
  const expiry = new Date(now);
  expiry.setDate(expiry.getDate() + 7);
  expiry.setSeconds(0, 0);
  return trigger.type === "daily"
    ? { key, revision, sources, time: time(trigger.minute), limit: "3", expiresAt: expiry.getTime() }
    : { key, revision, sources, time: "", limit: "1", expiresAt: trigger.at };
}

function permission(idea: AutomationIdea, edit: Review, now: number): GrantScope | undefined {
  const { projectId, trigger } = idea;
  const { sources, expiresAt } = edit;
  if (idea.revision !== edit.revision || !sources.length || !sources.every(s => idea.sources.includes(s)) ||
      expiresAt <= now) return;
  const base = { projectId, folderId: "private-review", expiresAt } as const;
  if (trigger.type === "meeting") {
    if (trigger.at - 900_000 <= now || expiresAt !== trigger.at) return;
    return { ...base, sources: [...sources, "calendar"], operation: "meetingBrief", trigger, runLimit: 1 };
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(edit.time) || !/^[1-7]$/.test(edit.limit)) return;
  const [hour, minute] = edit.time.split(":").map(Number);
  return { ...base, sources, operation: "handoff", trigger: { type: "daily", minute: hour * 60 + minute },
    runLimit: Number(edit.limit) };
}

export function AutomationIdeas({ snapshot, actingMode, now }: Props) {
  const desktop = isContinuityDesktop();
  const ideas = desktop ? automationIdeas(snapshot, now) : [];
  const [hidden, setHidden] = useState<string[]>([]);
  const [review, setReview] = useState<Review>();
  const [notice, setNotice] = useState<[Tone, string]>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const section = useRef<HTMLElement>(null);
  const ids = useId();
  const current = ideas.find(i => i.revision === review?.revision);
  const visible = current ? [current] : ideas.filter(i => !hidden.includes(i.key)).slice(0, 3);

  useEffect(() => {
    if (review && !current && !busy) {
      setReview(undefined);
      setNotice(["warn", "The project, sources or permissions changed. Review the latest suggestions."]);
    }
  }, [review, current, busy]);
  const refocus = () => section.current?.focus({ preventScroll: true });
  // What was pressed is gone once the review opens or closes. A second press must not confirm it unread.
  const open = !!(review && current);
  useEffect(() => {
    if (!open) return;
    section.current?.querySelector("fieldset")?.focus({ preventScroll: true });
    return () => { if (document.activeElement === document.body) refocus(); };
  }, [open]);

  async function enable(edit: Review) {
    if (pending.current || !actingMode) return;
    const latest = continuity.get(), at = Date.now();
    const idea = latest && isContinuityDesktop() && getSettings().actingMode &&
      automationIdeas(latest, at).find(i => i.key === edit.key);
    const scope = idea && permission(idea, edit, at);
    if (!scope) {
      setReview(undefined);
      setNotice(["warn", "Check Acting mode and review the latest sources before enabling drafts."]);
      return;
    }
    pending.current = true;
    setBusy(true);
    try {
      await dispatch({ type: "enableGrant", scope });
      setNotice(["ok", "Permission enabled on this PC. Review or revoke it in Automations."]);
    } catch {
      setNotice(["bad", "Couldn't confirm the permission. Check Automations before trying again."]);
    } finally {
      pending.current = false;
      setReview(undefined);
      setBusy(false);
    }
  }

  if (!desktop) return null;
  return (
    <section ref={section} tabIndex={-1} aria-label="Automation ideas" className="split">
      <SectionTitle>Automation ideas</SectionTitle>
      {snapshot.paused ? <p className="py-1 text-muted">Resume private history to see suggestions.</p> : (
        <>
          <p className="max-w-[60ch] py-1 text-pretty text-muted">
            Cipher can prepare drafts in private review while it runs on this PC, including in the tray.
            Nothing is sent or published. Each permission needs your confirmation.
          </p>
          {!actingMode && <Status tone="warn" className="py-1">Acting mode is off. You can review ideas, but enabling one needs Acting mode.</Status>}
          <div role="status">{notice && <Status tone={notice[0]} className="py-1">{notice[1]}</Status>}</div>
          {!ideas.length && <p className="py-1">No new suggestions. Ideas need fresh project sources and recent open work.</p>}
          {visible.length > 0 && (
            <ul className={cn("mt-3", current ? "reviewed" : "side-by-side")}>
              {visible.map((idea, i) => {
                const { trigger } = idea;
                const edit = current && review;
                const draft = edit ?? proposal(idea, now);
                const scope = permission(idea, draft, now);
                return (
                  <li key={idea.key} className="[overflow-wrap:anywhere]">
                    <div className="min-w-0">
                    <h3 id={`${ids}-${i}`} title={idea.label}>{trigger.type === "daily" ? "Daily handoff" : "Meeting brief"} for {projectName(idea.label)}</h3>
                    <p className="max-w-[60ch] text-pretty text-muted">{idea.reason}</p>
                    {trigger.type === "meeting" && <p className="mt-1 max-w-[60ch] text-pretty">Link “{idea.title}” on <When at={trigger.at} />. Prepare once, 15 minutes before it starts.</p>}
                    {edit && (
                      <fieldset tabIndex={-1} className="mt-4 mb-3 min-w-0 space-y-3" disabled={busy}>
                        <legend className="font-semibold">Review permission</legend>
                        <dl className="pairs selectable">
                          <dt>Project</dt><dd>{idea.label}</dd>
                          <dt>Project ID</dt><dd>{idea.projectId}</dd>
                        </dl>
                        <p className="max-w-[60ch] text-pretty text-muted">{trigger.type === "daily"
                          ? "Draft the goal, latest outcome, constraints and next step."
                          : "Use the linked calendar event and project evidence to draft decisions and open questions."}</p>
                        {trigger.type === "daily" && (
                          <div className="flex flex-wrap gap-x-5 gap-y-3">
                            <Field label="Daily time (local)"><input type="time" className="field" value={edit.time} onChange={e => setReview({ ...edit, time: e.target.value })} /></Field>
                            <Field label="Total runs (1 to 7)"><input type="number" className="field" min={1} max={7} value={edit.limit} onChange={e => setReview({ ...edit, limit: e.target.value })} /></Field>
                          </div>
                        )}
                        <fieldset className="flex min-w-0 flex-wrap gap-x-6">
                          <legend className="text-muted">Allow reading these project sources</legend>
                          {idea.sources.map(source => (
                            <label key={source} className="flex min-h-8 items-center gap-2.5">
                              <input type="checkbox" checked={edit.sources.includes(source)} onChange={e => setReview({ ...edit,
                                sources: e.target.checked ? [...edit.sources, source] : edit.sources.filter(s => s !== source) })} />
                              {sourceTitle(source)}
                            </label>
                          ))}
                          {trigger.type === "meeting" && <span className="flex min-h-8 items-center">Calendar (required)</span>}
                        </fieldset>
                      </fieldset>
                    )}
                    </div>
                    {scope ? (
                      <p className={cn("mt-2 text-muted", edit ? "flex flex-wrap gap-x-4" : "*:block")}>
                        <span>{scope.trigger.type === "daily" ? "Daily at " + fmtClock(time(scope.trigger.minute)) : <>Once on <When at={scope.trigger.at - 900_000} /></>}</span>
                        <span>Reads {scope.sources.map(sourceTitle).join(", ")}</span>
                        <span>Up to {scope.runLimit} {scope.runLimit === 1 ? "run" : "runs"}, expires <When at={scope.expiresAt} /></span>
                      </p>
                    ) : <Status tone="warn" className="mt-1">Select at least one project source and check the schedule.</Status>}
                    <div key={edit ? "confirm" : "review"} className="mt-3 flex flex-wrap gap-2.5">
                      {edit ? <>
                        <Button size="sm" aria-describedby={`${ids}-${i}`} disabled={!actingMode || !scope || busy} onClick={() => void enable(edit)}>
                          {busy ? "Waiting for confirmation…" : "Confirm on this PC"}
                        </Button>
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setReview(undefined)}>Cancel</Button>
                      </> : <>
                        <Button size="sm" aria-describedby={`${ids}-${i}`} disabled={busy} onClick={() => { setNotice(undefined); setReview(draft); }}>Review permission</Button>
                        <Button size="sm" variant="ghost" aria-describedby={`${ids}-${i}`} disabled={busy} onClick={() => { setHidden([...hidden, idea.key]); refocus(); }}>Hide for this visit</Button>
                      </>}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="mt-5 flex flex-wrap gap-x-5 gap-y-2">
            {!current && hidden.length > 0 && <button type="button" className="link" onClick={() => { setHidden([]); refocus(); }}>Show hidden ideas</button>}
            <Link className="link" to="/automations">Choose a project manually in Automations</Link>
          </p>
        </>
      )}
    </section>
  );
}
