import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { dispatch, type GrantScope, type Snapshot } from "../../lib/continuity/client";
import { fmtClock } from "../../lib/deck";
import { formatStamp } from "../../lib/format";
import { Button, Field, SectionTitle, settleFocus, Status, type Tone } from "../ui";
import { sourceTitle, When } from "./parts";

const daily = (minute: number) => fmtClock([Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, "0")).join(":"));
/** A project as the private history names it, "work / overlay", also when all there is is its folder. */
export const projectName = (label: string) => label.split(/[\\/]/).map(s => s.trim()).filter(Boolean).slice(-2).join(" / ");

export function Grants({ snapshot, actingMode }: { snapshot: Snapshot; actingMode: boolean }) {
  const { grants = [], grantSources = {}, meetings = [] } = snapshot;
  const ids = useId();
  const [project, setProject] = useState("");
  const [sources, setSources] = useState<string[]>([]);
  const [meeting, setMeeting] = useState(false);
  const [link, setLink] = useState("");
  const [time, setTime] = useState("");
  const [expires, setExpires] = useState("");
  const [limit, setLimit] = useState("1");
  const [notice, setNotice] = useState<[Tone, string]>();
  const [busy, setBusy] = useState(false);
  const status = useRef<HTMLDivElement>(null);
  // It can stand below the part of the page that shows.
  useEffect(() => { if (notice) status.current?.scrollIntoView?.({ block: "nearest" }); }, [notice]);

  const label = (id: string) => snapshot.roots.find(r => r.id === id)?.path
    ?? snapshot.checkpoints.find(c => c.projectId === id)?.projectLabel ?? id;
  const now = Date.now();
  const available = Object.entries(grantSources).filter(([, ids]) => ids.length);
  const inputs = available.find(([id]) => id === project)?.[1] ?? [];
  const upcoming = meetings.filter(m => m.at > now + 900_000 && snapshot.sources.calendar?.status === "fresh");
  const event = upcoming.find(m => m.occurrence === link);
  const expiresAt = Date.parse(expires);
  const runLimit = meeting ? 1 : Number(limit);
  const duplicate = grants.some(({scope}) => scope.trigger.type === "daily"
    ? !meeting && project === scope.projectId : meeting && link === scope.trigger.occurrence);
  const enabled = actingMode && !snapshot.paused && !busy && !duplicate && sources.length > 0
    && sources.every(s => inputs.includes(s) && snapshot.sources[s]?.status === "fresh")
    && Number.isInteger(runLimit) && runLimit > 0 && runLimit <= 4294967295 && expiresAt > now
    && (meeting ? event && event.at - 900_000 < expiresAt : time);

  async function enable() {
    if (!enabled) return;
    const [hour, minute] = time.split(":").map(Number);
    const scope: GrantScope = {
      projectId: project, folderId: "private-review", expiresAt, runLimit,
      operation: meeting ? "meetingBrief" : "handoff", sources: meeting ? [...sources, "calendar"] : sources,
      trigger: meeting && event ? {type:"meeting", occurrence:event.occurrence, at:event.at}
        : {type:"daily", minute:hour * 60 + minute},
    };
    setBusy(true);
    try {
      await dispatch({type:"enableGrant", scope});
      setProject(""); setSources([]); setLink(""); setTime(""); setExpires(""); setLimit("1");
      setNotice(["ok", "Permission enabled on this PC."]);
    } catch {
      setNotice(["bad", "Permission not enabled. Check Acting mode and the latest sources before trying again."]);
    } finally { setBusy(false); }
  }

  async function revoke(id: string) {
    const from = document.activeElement;
    try {
      await dispatch({type:"revokeGrant", id});
      setNotice(["ok", "Permission revoked."]);
      settleFocus(status.current, from); // its row is gone
    } catch { setNotice(["bad", "Couldn't confirm that it is revoked. Check the current permission and try again."]); }
  }

  return (
    <section aria-label="Private draft permissions" className="split">
      <SectionTitle>Private drafts</SectionTitle>
      <div className="parts">
      <div>
      <p className="max-w-[60ch] py-1 text-pretty text-muted">
        Cipher prepares them only while it runs on this PC, including in the tray. Drafts stay in private review. Nothing is sent or published.
      </p>
      {grants.length > 0 && (
        <ul className="lines mt-3">
          {grants.map(({id,scope,remaining}) => {
            const t = scope.trigger;
            return (
              <li key={id} className="flex items-start gap-5 py-2.5">
                <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <p id={`${ids}-${id}`} className="flex flex-wrap gap-x-4">
                    <b title={label(scope.projectId)}>{projectName(label(scope.projectId))}</b>
                    <span>{t.type === "daily" ? `Handoff daily at ${daily(t.minute)}`
                      : <>Brief 15 minutes before {meetings.find(m => m.occurrence === t.occurrence)?.title ?? "the linked meeting"}, <When at={t.at} /></>}</span>
                  </p>
                  <p className="flex flex-wrap gap-x-4 text-muted">
                    <span>Reads {scope.sources.map(sourceTitle).join(", ")}</span>
                    <span>{remaining} of {scope.runLimit} runs remaining</span>
                    {scope.expiresAt <= now ? <Status tone="warn">Expired <When at={scope.expiresAt} /></Status> : <span>Expires <When at={scope.expiresAt} /></span>}
                  </p>
                </div>
                <Button size="sm" variant="danger" className="-mt-1" aria-describedby={`${ids}-${id}`} onClick={() => void revoke(id)}>Revoke</Button>
              </li>
            );
          })}
        </ul>
      )}
      <div ref={status} role="status" tabIndex={-1}>{notice && <Status tone={notice[0]} className="py-2">{notice[1]}</Status>}</div>

      {snapshot.paused && <p className="py-1"><Status tone="warn">Private history is paused. Resume it to enable drafts.</Status></p>}
      </div>
      {!available.length ? (
        <p className="max-w-[60ch] py-1 text-pretty text-muted">
          No project can be chosen yet. Turn on project sources under <Link to="/settings?tab=general" className="link">Workspace continuity</Link>, then wait for the first handoff.
        </p>
      ) : (
        <div>
          <h3 className="mt-1 mb-3">New permission</h3>
          <div className="grid gap-x-5 gap-y-4 md:grid-cols-6">
            <Field label="Project" className="md:col-span-3">
              <select className="field" value={project} onChange={e => { setProject(e.target.value); setSources([]); setLink(""); }}>
                <option value="">Choose a project</option>
                {available.map(([id]) => <option key={id} value={id}>{label(id)}</option>)}
              </select>
            </Field>
            <Field label="Draft" className="md:col-span-3">
              <select className="field" value={meeting ? "meetingBrief" : "handoff"} onChange={e => { setMeeting(e.target.value === "meetingBrief"); setLink(""); }}>
                <option value="handoff">Daily handoff</option>
                <option value="meetingBrief">Meeting brief</option>
              </select>
            </Field>
            {meeting ? (
              <Field label="Linked meeting" className="md:col-span-6">
                <select className="field" value={link} onChange={e => setLink(e.target.value)}>
                  <option value="">Choose an upcoming meeting</option>
                  {upcoming.map(m => <option key={m.occurrence} value={m.occurrence}>{formatStamp(m.at)}, {m.title}</option>)}
                </select>
              </Field>
            ) : (
              <Field label="Daily time (local)" className="md:col-span-2"><input className="field" type="time" value={time} onChange={e => setTime(e.target.value)} /></Field>
            )}
            <Field label="Total runs" className="md:col-span-2"><input className="field" type="number" min="1" value={meeting ? "1" : limit} disabled={meeting} onChange={e => setLimit(e.target.value)} /></Field>
            <Field label="Expires" className="md:col-span-2"><input className="field" type="datetime-local" value={expires} onChange={e => setExpires(e.target.value)} /></Field>
          </div>
          {inputs.length > 0 && (
            <fieldset className="mt-4 flex min-w-0 flex-wrap gap-x-6">
              <legend className="text-muted">Read only the project sources you select</legend>
              {inputs.map(s => (
                <label key={s} className="flex min-h-8 items-center gap-2.5">
                  <input type="checkbox" checked={sources.includes(s)} onChange={e => setSources(e.target.checked ? [...sources,s] : sources.filter(v => v !== s))} />
                  {sourceTitle(s)}{snapshot.sources[s]?.status !== "fresh" && " (waiting for refresh)"}
                </label>
              ))}
            </fieldset>
          )}
          <p className="mt-4 max-w-[60ch] text-pretty text-muted">
            {meeting
              ? `Also reads the linked calendar event 15 minutes before it starts, to prepare a brief with decisions and open questions. Attendee names are unavailable${event?.who ? ` (${event.who})` : ""}.`
              : "Each handoff includes the goal, the latest outcome, constraints and the next step."}
            {grants.length > 0 && !duplicate && " To change a permission, revoke it first and confirm a new one."}
          </p>
          {meeting && !upcoming.length && <p className="mt-2"><Status tone="warn">This needs a fresh calendar and a meeting that starts in more than 15 minutes.</Status></p>}
          {duplicate && <p className="mt-2"><Status tone="warn">There is a permission for this already. To change or renew it, revoke it first and confirm a new one.</Status></p>}
          <Button className="mt-4" disabled={!enabled} onClick={() => void enable()}>{busy ? "Waiting for confirmation…" : "Enable private drafts"}</Button>
        </div>
      )}
      </div>
    </section>
  );
}
