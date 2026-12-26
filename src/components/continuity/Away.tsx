import { useId, useRef, useState } from "react";
import { dispatch, isContinuityDesktop, type Snapshot } from "../../lib/continuity/client";
import { cn, Notice, settleFocus, Status, type Tone } from "../ui";
import { Handoff } from "./Handoff";
import { When } from "./parts";

const outcomes: Record<string, readonly [string, Tone?]> = {
  saved: ["Private draft ready", "ok"],
  missed: ["Missed, no catch-up run", "warn"],
  uncertain: ["Uncertain: interrupted, not started again by itself", "warn"],
  failed: ["Failed, no draft saved", "bad"],
  cancelled: ["Cancelled, no draft saved"],
};
const reasons: Record<string, string> = {
  restart: "Cipher restarted", gap: "Timer gap", clock: "Clock skipped this time",
  expired: "Permission expired", permission: "Check Acting mode and permission",
  inputs: "Check source freshness and project evidence", unavailable: "Private storage unavailable",
  revoked: "Permission revoked", revalidation: "Inputs or permission changed",
};

export function Away({ snapshot, small }: { snapshot: Snapshot; small?: boolean }) {
  const [revoked, setRevoked] = useState(false);
  const [failed, setFailed] = useState<{ id: string; text: string }>();
  const [all, setAll] = useState(false);
  const [held, hold] = useState(""); // the entry used last stays with its open review, wherever newer ones push it
  const [deleting, setDeleting] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const ids = useId();
  const { away, grants, policyRevision, paused } = snapshot;
  if (!isContinuityDesktop() || !away?.length) return null;
  // A draft that waits for you comes first, whatever else has run since.
  const list = [...away].sort((a, b) => Number(b.outcome === "saved") - Number(a.outcome === "saved"));
  const shown = list.filter((x, i) => all || i < 3 || x.id === held);
  async function change(row: string, type: "revokeGrant" | "dismissReceipt", id = row) {
    setRevoked(false);
    setFailed(undefined);
    const from = document.activeElement;
    try {
      await dispatch({ type, id });
      setDeleting("");
      settleFocus(heading.current, from); // the button that was pressed is gone
      setRevoked(type === "revokeGrant");
    } catch {
      setFailed({ id: row, text: type === "revokeGrant" ? "Couldn't confirm that the permission is revoked. Check permissions in Automations." : "Couldn't dismiss this item." });
    }
  }
  return (
    <section aria-label="Private draft activity" className="[overflow-wrap:anywhere]">
      <div className={cn("group-head", small && "small")}><h2 ref={heading} tabIndex={-1} className="outline-0">While you were away</h2></div>
      <p className="max-w-[60ch] py-1.5 text-muted">Each export needs your approval. Dismissing a draft deletes its private copy.</p>
      <p role="status">{revoked && <Status tone="ok">Permission revoked.</Status>}</p>
      <ul>
        {shown.map(({ id, at, grantId, outcome, reason }, i) => {
          const scope = grants?.find(g => g.id === grantId)?.scope;
          const projectId = scope?.projectId;
          const label = projectId && (snapshot.checkpoints.find(c => c.projectId === projectId)?.projectLabel
            ?? snapshot.roots.find(r => r.id === projectId)?.path ?? projectId);
          const [text, tone] = outcomes[outcome];
          const asking = deleting === id;
          return (
            <li key={id} className="py-1.5" onFocus={() => hold(id)}>
              <div id={ids + i}>
                <Status tone={tone} className="font-semibold">{text}</Status>
                {reasons[reason] && <p>{reasons[reason]}</p>}
                <p className="text-muted">{scope && `${scope.operation === "handoff" ? "Handoff" : "Meeting brief"}, ${label}, `}<When at={at} /></p>
              </div>
              {outcome === "saved" && paused && <p className="text-muted">Resume continuity to review this draft.</p>}
              <div className="flex flex-wrap gap-x-5 gap-y-1 py-1 [&>.handoff]:contents">
                {outcome === "saved" && !paused && <Handoff selection={{ kind: "draft", id, policyRevision }} projectId={projectId} />}
                {/* One button that changes its words, so that it keeps the focus. */}
                <button type="button" className="link" aria-describedby={ids + i} onClick={() => outcome === "saved" ? setDeleting(asking ? "" : id) : void change(id, "dismissReceipt")}>{asking ? "Keep draft" : "Dismiss"}</button>
                {asking && <button type="button" className="link !text-error" aria-describedby={ids + i} onClick={() => void change(id, "dismissReceipt")}>Delete draft</button>}
                {scope && <button type="button" className="link" aria-describedby={ids + i} onClick={() => void change(id, "revokeGrant", grantId)}>Revoke permission</button>}
              </div>
              {failed?.id === id && <Notice tone="bad" className="mb-0">{failed.text}</Notice>}
            </li>
          );
        })}
      </ul>
      {(all ? list.length > 3 : list.length > shown.length) && <button type="button" className="link mt-1" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${list.length - shown.length} more`}</button>}
    </section>
  );
}
