import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Page } from "../components/Layout";
import { AutomationIdeas } from "../components/continuity/AutomationIdeas";
import { Away } from "../components/continuity/Away";
import { firstWaiting, GoalBoard } from "../components/continuity/GoalBoard";
import { Button, cn, Loading, Modal, Notice, Status, type Tone } from "../components/ui";
import { isContinuityDesktop, useContinuity, useContinuityNotice } from "../lib/continuity/client";
import { fmtTime } from "../lib/deck";
import { accepted, goalStages, goalViews, stageBlocker } from "../lib/goalStatus";
import { cancelGoalReview, reviewGoalStage, startMission, type GoalReview } from "../lib/missionExecution";
import { archiveGoal, createGoal, flushMissions, sharedMissionsCurrent, useMissionConnection,
  useMissions, type Mission } from "../lib/missions";
import { useSettings } from "../lib/settings";
import { notify } from "../lib/toast";

const engines = { claude: "Claude", codex: "Codex", gemini: "Gemini" };
// Once the page has changed: what was pressed is gone by then.
const focus = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.focus({ preventScroll: true }));
const explain = (e: unknown) => e instanceof Error ? e.message : "The workspace changed. Try again.";

export default function Goals() {
  const { stageId } = useParams();
  const navigate = useNavigate();
  const missions = useMissions();
  const connection = useMissionConnection();
  const snapshot = useContinuity();
  const unread = useContinuityNotice();
  const settings = useSettings();
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const goals = useMemo(() => goalViews(missions, now), [missions, now]);
  if (!isContinuityDesktop()) return null;

  async function edit(apply: () => void, message?: string) {
    if (busy || connection) return false;
    setBusy(true);
    setError("");
    let saved = false;
    try {
      if (!await sharedMissionsCurrent()) throw new Error("Shared missions changed. Reopen Cipher to load the latest version.");
      apply();
      saved = true;
      await flushMissions();
      if (message) notify.success(message);
      return true;
    } catch (e) {
      setError(saved ? "Updated on this PC, but the shared copy couldn't be saved. Save it again before you launch a stage." : explain(e));
      return saved;
    } finally { setBusy(false); }
  }
  const waits = firstWaiting(goals);
  // With goals it stands in the page's head, without any in the empty journal.
  const none = !goals.some(g => !g.archived);
  const newGoal = <Button id="new-goal" variant={waits ? "subtle" : "primary"} onClick={() => { setError(""); setCreating(true); }}>New goal</Button>;
  return (
    <>
      <Page
        title="Goals & approvals"
        actions={<><Link to="/automations" className={cn("link text-sm text-muted", !none && "mr-3")}>Manage automations</Link>{!none && newGoal}</>}
      >
        {/* Stays in sight: the button that failed can be further down. */}
        {error && !creating && <div className="sticky top-0 z-10 flow-root bg-bg pt-2"><Notice tone="bad">{error}</Notice></div>}
        <GoalBoard
          goals={goals}
          busy={busy || !!connection}
          defaultCwd={settings.workDir}
          creating={creating}
          newGoal={newGoal}
          unread={!!connection}
          error={error}
          onClose={() => { setCreating(false); focus("new-goal"); }}
          onCreate={draft => edit(() => createGoal(draft))}
          onReview={id => { setCreating(false); navigate("/goals/" + id); }}
          onArchive={(id, archived) => void edit(() => archiveGoal(id, archived), archived ? "Goal archived." : "Goal restored.").then(done => { if (done) focus("active-goals"); })}
        />
        <div className="below mt-9 space-y-9">
          {snapshot && !snapshot.paused ? <AutomationIdeas snapshot={snapshot} actingMode={settings.actingMode} now={Date.now()} />
            : !snapshot && !unread ? <Loading label="Loading your private history…" />
            : (
              <p className="max-w-[60ch] text-pretty text-muted">
                {snapshot ? "Private history is paused." : "Couldn't open your private history."} Automation suggestions need fresh project activity.
              </p>
            )}
          {snapshot && <Away snapshot={snapshot} />}
        </div>
      </Page>
      {stageId && <Launch key={stageId} id={stageId} acting={settings.actingMode} />}
    </>
  );
}

/** The review of one launch, over the goals it was opened from. */
function Launch({ id, acting }: { id: string; acting: boolean }) {
  const navigate = useNavigate();
  const missions = useMissions();
  const connection = useMissionConnection();
  const stage = missions.find(m => m.id === id);
  const group = stage?.goal ? goalStages(missions, stage.goal.id) : [];
  const blocked = connection || (stage?.goal ? stageBlocker(stage, group) : "This stage is unavailable.");
  const close = () => {
    navigate("/goals");
    // The page goes back to its top, but the button that led here can be further down.
    requestAnimationFrame(() => document.activeElement?.closest(".goal-stages")?.scrollIntoView?.({ block: "nearest" }));
  };
  if (stage?.goal && !blocked) return <ReviewStage stage={stage} before={group[stage.goal.index - 2]} acting={acting} onClose={close} />;
  const error = stage?.runs.at(-1)?.error;
  return (
    <Modal open size="launch" title="Review launch" heading={stage && <><span>Review launch:</span> {stage.title}</>} onClose={close} actions={<Button onClick={close}>Goals &amp; approvals</Button>}>
      {stage?.goal && <Which stage={stage} />}
      <div className={cn(stage?.goal && "sides short")}>
        {stage?.goal && <div><About stage={stage} /></div>}
        <div id="launch" tabIndex={-1}>
          {stage?.goal && error && <Notice tone="bad" className="mb-1.5">{error}</Notice>}
          <p role="status" className="py-1"><Status tone={stage && accepted(stage) ? "ok" : "warn"}>{blocked}</Status></p>
        </div>
      </div>
    </Modal>
  );
}

const Which = ({ stage: m, approve }: { stage: Mission; approve?: boolean }) => (
  <p className="which">{approve ? "You approve stage" : "Stage"} {m.goal!.index} of {m.goal!.count} in the goal “{m.goal!.title}”. One approval starts one stage.</p>
);

const About = ({ stage: m }: { stage: Mission }) => (
  <section>
    <Head title="What the stage is for" to={"/missions/" + m.id} link="Open mission" />
    <p className="task selectable">{m.objective}</p>
  </section>
);

const Head = ({ title, id, to, link }: { title: string; id?: string; to: string; link: string }) => (
  <div className="over"><h3 id={id}>{title}</h3><Link to={to} className="link text-muted">{link}</Link></div>
);

function ReviewStage({ stage, before, acting, onClose }: { stage: Mission; before?: Mission; acting: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const [handoff, setHandoff] = useState("");
  const [review, setReview] = useState<GoalReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<[Tone, string]>();
  const [attempt, retry] = useState(0);
  const last = stage.runs.at(-1);
  const retrying = last?.status === "interrupted" && !last.jobId;
  const output = before?.runs.at(-1)?.output;

  useEffect(() => {
    let active = true;
    let latest: GoalReview | undefined;
    let timer: ReturnType<typeof setTimeout>;
    setReview(null);
    setNotice(undefined);
    void reviewGoalStage(stage.id, handoff).then(r => {
      if (!active) return cancelGoalReview(r);
      latest = r;
      setReview(r);
      timer = setTimeout(() => {
        cancelGoalReview(r);
        if (document.activeElement?.closest("#launch, #approve")) focus("launch"); // the prompt and its button go away
        setReview(null);
        setNotice(["warn", "This preview expired. Refresh it to continue."]);
      }, Math.max(0, r.expires - Date.now()));
    }).catch(e => { if (active) setNotice(["bad", explain(e)]); });
    return () => {
      active = false;
      clearTimeout(timer);
      if (latest) cancelGoalReview(latest);
    };
  }, [stage.id, attempt]);

  async function approve() {
    if (!review || !acting || busy || handoff !== review.handoff) return;
    setBusy(true);
    try {
      const id = await startMission(stage.id, review.revision, review);
      if (!id) throw new Error("The launch was stopped. Review this stage again.");
      navigate("/missions/" + stage.id);
    } catch (e) {
      setReview(null);
      setNotice(["bad", explain(e)]);
      focus("launch");
    } finally { setBusy(false); }
  }

  const current = review?.handoff === handoff ? review : null;
  const who = engines[current?.engine ?? (retrying ? last.engine : stage.engine)];
  // The button goes away with what it refreshes, so the focus waits at the launch.
  const refresh = <Button variant="primary" className="mt-3" disabled={busy} onClick={() => { retry(n => n + 1); focus("launch"); }}>Refresh preview</Button>;
  return (
    <Modal
      open
      size="launch"
      title={`Start ${who}: ${stage.title}`}
      heading={<><span>Start {who}:</span> {stage.title}</>}
      unsaved={!!handoff}
      onClose={() => { if (!busy) onClose(); }}
      actions={
        <div className="go">
          <p>
            {who} starts on this PC with its configured permissions. <b>It may change files and send context to its provider.</b>{" "}
            The prompt and the result are saved with your shared missions.
          </p>
          <div>
            {!acting && <p className="mb-2.5"><Status tone="warn">Acting mode is off, so no stage can start. <Link to="/settings?tab=ai" className="link">Turn it on in Settings</Link></Status></p>}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              {current && <Button id="approve" variant="primary" className="btn-lg" disabled={!acting || busy} onClick={approve}>{busy ? "Starting…" : `Approve and start ${who}`}</Button>}
              <Button className="btn-lg" disabled={busy} onClick={onClose}>Cancel</Button>
              {current && <span className="ml-auto">This review expires at {fmtTime(new Date(current.expires))}.</span>}
            </div>
          </div>
        </div>
      }
    >
      <Which stage={stage} approve />
      <div className="sides">
        <div>
          <About stage={stage} />
          {retrying && <p className="text-pretty text-muted">This launch repeats the original request and prompt. Cipher checks for an existing launch first.</p>}
          {before && !retrying && (
            <section>
              <Head id="handoff" title={`Optional handoff from stage ${before.goal!.index}`} to={"/missions/" + before.id} link="Open prior mission" />
              <fieldset disabled={busy} aria-labelledby="handoff" className="min-w-0">
                <p id="handoff-help" className="mt-2 mb-3.5 text-sm text-pretty text-muted">From “{before.title}”, only the text below goes to the next agent. An excerpt is up to the first 4,000 characters. Check for secrets and remove any instructions you don't trust.</p>
                <textarea aria-labelledby="handoff" aria-describedby="handoff-help" className="field" maxLength={4000} value={handoff} onChange={e => setHandoff(e.target.value)} placeholder="Leave empty to share no prior result." />
                <div className="mt-2.5 flex flex-wrap items-baseline gap-x-5 gap-y-1 text-sm">
                  {before.reviewNote && <button type="button" className="link" onClick={() => setHandoff(before.reviewNote.slice(0, 4000))}>Use review notes</button>}
                  {output && <button type="button" className="link" onClick={() => setHandoff(output.slice(0, 4000))}>Use result excerpt</button>}
                  <span className="num ml-auto text-muted">{handoff.length} of 4,000</span>
                </div>
              </fieldset>
            </section>
          )}
        </div>
        <div id="launch" tabIndex={-1}>
          {current ? (
            <>
              <dl className="selectable">
                <dt>Agent</dt><dd>{who}</dd>
                <dt>Model</dt><dd>{current.model || "Default model"}</dd>
                <dt>Working folder</dt><dd className="path">{current.command.cwd}</dd>
                <dt>Program</dt><dd className="path">{current.command.bin} {current.command.args}</dd>
                {current.command.vaultDir && current.engine === "claude" && <><dt>Access to notes</dt><dd className="path">{current.command.vaultDir}</dd></>}
              </dl>
              <h3 id="exact">Exact prompt</h3>
              <pre tabIndex={0} aria-labelledby="exact" className="selectable">{current.prompt}</pre>
            </>
          ) : notice ? (
            <>
              <p role="alert" className="py-1"><Status tone={notice[0]}>{notice[1]}</Status></p>
              {refresh}
            </>
          ) : review ? (
            <>
              <p role="status" className="py-1"><Status tone="warn">The handoff changed. Refresh the preview to see the exact prompt.</Status></p>
              {refresh}
            </>
          ) : <Loading label="Preparing the preview…" />}
        </div>
      </div>
    </Modal>
  );
}
