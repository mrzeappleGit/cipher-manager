import { useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../api";
import { isContinuityDesktop, stageChatDraft, useContinuity, type ExportPayload, type ExportPreview,
  type ExportSelection, type ExportTarget } from "../../lib/continuity/client";
import { formatDateTime } from "../../lib/format";
import { canAttachExact, flushMissions, getBriefProjectIds, getMission, getProjectBrief, saveProjectBrief, sharedMissionsCurrent,
  updateMission, useMissions } from "../../lib/missions";
import { getSettings, useSettings } from "../../lib/settings";
import { Button, Field, Spinner, Status, type Tone } from "../ui";

type Props = { selection: ExportSelection; projectId?: string | null; button?: boolean };
type Kind = Exclude<ExportTarget["kind"], "agent">;
const cancel = (token: string) => { void api.cancelExport(token).catch(() => {}); };
const stale = "Review expired or inputs changed. Preview again before exporting.";
const changed = "Shared mission data changed. Quit Cipher from the tray and relaunch it to load the latest missions and briefs before exporting.";

/** What the main button does, in its own words. */
const CONFIRM: Record<Kind, string> = {
  private: "Prepare privately", chat: "Open as chat draft", mission: "Add to the draft", brief: "Add to the brief",
  inbox: "Send to the memory inbox",
};

/** A link that opens the review in place. In a line of links (`.handoff` flattened there) the review takes the lines below. */
export function Handoff(props: Props) {
  const [open, setOpen] = useState(false);
  if (!isContinuityDesktop()) return null;
  return (
    <div className="handoff">
      <button type="button" className={props.button ? "btn -ml-2.5" : "link"} aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Close review" : props.selection.kind === "knowledge" ? "Review inbox export" :
          props.selection.kind === "draft" ? "Review draft" : "Review handoff"}
      </button>
      {open && <Review {...props} />}
    </div>
  );
}

/** Exact text: what will be sent or kept, letter by letter. */
export function Exact({ label, children }: { label?: string; children: string }) {
  return (
    <div className="min-w-0">
      {label && <p className="mb-1 text-muted">{label}</p>}
      <pre className="selectable max-h-80 overflow-auto rounded border border-outline-2 bg-bg px-3 py-2 font-mono text-xs leading-normal whitespace-pre-wrap [overflow-wrap:anywhere]">{children}</pre>
    </div>
  );
}

function destination(kind: Kind, id: string, privateProjectId?: string | null, projectId?: string): ExportTarget | null {
  switch (kind) {
    case "mission": {
      const m = id && getMission(id);
      return m && m.status === "draft" ? { kind, id, updatedAt: m.updatedAt } : null;
    }
    case "brief": {
      if (!projectId || !privateProjectId) return null;
      const brief = getProjectBrief(projectId);
      return { kind, projectId, privateProjectId, version: brief?.version ?? 0, before: brief?.text ?? "" };
    }
    case "inbox": {
      const dir = getSettings().vaultDir.trim();
      return dir ? { kind, dir } : null;
    }
    default: return { kind };
  }
}

function contents(payload: ExportPayload, target: ExportTarget) {
  let text: string;
  let metadata = null;
  if (payload.kind === "mission") {
    const { text: body, ...source } = payload.source;
    text = body;
    metadata = source;
  } else if (payload.kind === "inbox") {
    const { body, ...proposal } = payload.proposal;
    text = body;
    metadata = proposal;
  } else text = payload.text;
  if (target.kind === "brief") return (
    <>
      <Exact label={`Already in the brief, version ${target.version}`}>{target.before || "(empty)"}</Exact>
      <Exact label={`Added at the end, version ${target.version + 1}`}>{text.slice(target.before.length)}</Exact>
    </>
  );
  return (
    <>
      {metadata && <Exact label="Details">{JSON.stringify(metadata, null, 2)}</Exact>}
      <Exact label="Exact text">{text}</Exact>
    </>
  );
}

function Review({ selection, projectId }: Props) {
  const navigate = useNavigate();
  const settings = useSettings();
  const missions = useMissions();
  const drafts = missions.filter(m => m.status === "draft");
  const snapshot = useContinuity();
  const entry = selection.kind === "knowledge";
  const [kind, setKind] = useState<Kind>(entry ? "inbox" : "private");
  const [chosen, setChosen] = useState<string | null>(null);
  const projects = new Set<string>();
  if (kind === "brief") {
    for (const m of missions) if (m.projectId) projects.add(m.projectId);
    for (const id of getBriefProjectIds()) projects.add(id);
    // Do not perpetuate a brief keyed by the private hash in an older build.
    if (projectId && /^[a-f0-9]{64}$/.test(projectId)) projects.delete(projectId);
    for (const c of snapshot?.checkpoints ?? []) {
      if (c.relinked || c.projectId !== projectId) continue;
      const route = /^\/projects\/([^/?#]+)\/sessions\//.exec(c.latest.localRef);
      if (route) try { projects.add(decodeURIComponent(route[1])); } catch { /* malformed route */ }
    }
  }
  const selected = chosen ?? projectId ?? "";
  const native = projects.has(selected) ? selected : "";
  const [id, setId] = useState("");
  const [preview, setPreview] = useState<ExportPreview | null>(null);
  const [saved, setSaved] = useState("");
  const [notice, setNotice] = useState<readonly [Tone, string] | null>(null);
  const [busy, setBusy] = useState(false);
  const epoch = useRef(0);
  const target = destination(kind, id, projectId, native);
  const mission = drafts.find(draft => draft.id === id);
  const full = preview?.payload.kind === "mission" && (!mission || !canAttachExact(mission, preview.payload.source));
  const bound = JSON.stringify(target);
  const allowed = kind === "private" || settings.actingMode;
  const selectionKey = JSON.stringify(selection);

  useLayoutEffect(() => {
    setPreview(null);
    setNotice(null);
    setSaved("");
    setBusy(false);
    return () => { epoch.current++; };
  }, [bound, selectionKey, allowed, kind, id]);
  useLayoutEffect(() => {
    if (!preview) return;
    const timer = setTimeout(() => { setPreview(null); setNotice(["warn", stale]); }, Math.max(0, preview.expiresAt - Date.now()));
    return () => { clearTimeout(timer); cancel(preview.token); };
  }, [preview]);

  function current(request: number) {
    return request === epoch.current && isContinuityDesktop() &&
      JSON.stringify(destination(kind, id, projectId, native)) === bound &&
      (kind === "private" || getSettings().actingMode);
  }
  async function review() {
    if (!target || busy) return;
    const request = epoch.current;
    setPreview(null);
    setNotice(null);
    setSaved("");
    setBusy(true);
    try {
      if ((kind === "mission" || kind === "brief") && !await sharedMissionsCurrent()) {
        if (request === epoch.current) setNotice(["warn", changed]);
        return;
      }
      if (request !== epoch.current) return;
      const result = await api.previewExport(selection, target);
      if (request !== epoch.current || result.payload.kind !== kind) return cancel(result.token);
      setPreview(result);
    } catch {
      if (request === epoch.current) setNotice(["bad", "Couldn't prepare this handoff. Check the source, destination and available space."]);
    } finally { if (request === epoch.current) setBusy(false); }
  }
  async function confirm() {
    if (!target || !preview || busy) return;
    const request = epoch.current;
    setBusy(true);
    try {
      if (!current(request) || Date.now() >= preview.expiresAt) throw new Error();
      const copy = await api.confirmExport(preview.token, target);
      // Native confirmation already wrote the proposal. A late response is
      // still a receipt, even if the preview has expired in the meantime.
      if (copy.kind === "inbox" && kind === "inbox") {
        setNotice(["ok", "Submitted to the memory inbox."]);
        return;
      }
      if ((kind === "mission" || kind === "brief") && !await sharedMissionsCurrent()) {
        if (request === epoch.current) setNotice(["warn", changed]);
        return;
      }
      if (!current(request) || Date.now() >= preview.expiresAt ||
        JSON.stringify(copy) !== JSON.stringify(preview.payload)) throw new Error();
      if (copy.kind === "chat") {
        stageChatDraft(copy.text);
        navigate("/chat");
      } else if (copy.kind === "private") {
        setSaved(copy.text);
      } else if (copy.kind === "mission" && target.kind === "mission") {
        const m = getMission(target.id)!;
        if (!canAttachExact(m, copy.source)) throw new Error();
        updateMission(m.id, { sources: [...m.sources, copy.source] });
        await flushMissions();
      } else if (copy.kind === "brief" && target.kind === "brief") {
        if (!copy.text.startsWith(target.before)) throw new Error();
        saveProjectBrief(target.projectId, copy.text);
        await flushMissions();
      }
      setNotice(["ok", kind === "private" ? "Ready, in this view only. Closing the review clears it." : "Saved the reviewed handoff."]);
    } catch {
      setNotice(["bad", "Couldn't confirm this export. Check the destination and Acting mode before you try again."]);
    } finally { setPreview(null); setBusy(false); }
  }
  return (
    <div className="order-1 grid min-w-0 max-w-[72ch] basis-full gap-3 py-1.5 [&>:is(p,label)]:max-w-[60ch]">
      {entry ? <p>Destination: memory inbox</p> : (
        <Field label="Destination">
          <select className="field" value={kind} disabled={busy} onChange={(e) => setKind(e.target.value as Kind)}>
            <option value="private">Private handoff</option>
            <option value="chat">Chat draft</option>
            <option value="mission">Mission context</option>
            <option value="brief" disabled={!projectId}>Shared project brief</option>
            <option value="inbox">Memory inbox</option>
          </select>
        </Field>
      )}
      {kind === "brief" && (
        <Field label="Shared project">
          <select className="field" value={native} disabled={busy} onChange={(e) => setChosen(e.target.value)}>
            <option value="">{projects.size ? "Choose a project" : "No shared projects available"}</option>
            {[...projects].map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
        </Field>
      )}
      {kind === "mission" && (
        <Field label="Mission draft">
          <select className="field" value={id} disabled={busy} onChange={(e) => setId(e.target.value)}>
            <option value="">{drafts.length ? "Choose a draft" : "No available drafts"}</option>
            {drafts.map((m) => <option key={m.id} value={m.id}>{m.title}, {formatDateTime(m.updatedAt)}</option>)}
          </select>
        </Field>
      )}
      {kind === "inbox" && (
        <p>
          <Status tone="warn">New notes can be auto-approved and synced from the vault.</Status>
          <span className="block text-muted">{target?.kind === "inbox" ? target.dir : "Choose a vault in Settings first."}</span>
        </p>
      )}
      <p className="text-muted">
        {kind === "private" && "For this view only. Nothing is shared."}
        {kind === "chat" && "Opens an unsent draft. Sending it later may share it with your chat provider. "}
        {kind === "mission" && "Adds one source to the draft. No agent will start. "}
        {kind === "brief" && native && `Adds the text to the end of the brief of ${native}, which its missions share. `}
        {kind !== "private" && "An exported copy stays there even after you forget the original."}
      </p>
      {full && <Status tone="warn">The draft already contains this source or has too little space for the full handoff.</Status>}
      {!allowed && <Status tone="warn">Turn on Acting mode to confirm an export.</Status>}
      {preview && target && (
        <>
          {contents(preview.payload, target)}
          <p className="text-muted">Check every field before you confirm. This review expires in five minutes.</p>
        </>
      )}
      {saved && <Exact label="Private handoff">{saved}</Exact>}
      <div>
        <div className="flex flex-wrap gap-2.5">
          <Button disabled={busy || !target} onClick={review}>{busy && !preview && <Spinner />}Preview</Button>
          <Button variant="primary" disabled={busy || !preview || !allowed || full} onClick={confirm}>{busy && preview && <Spinner />}{CONFIRM[kind]}</Button>
        </div>
        <p role="status" className="max-w-[60ch]">{notice && <Status tone={notice[0]} className="mt-2.5">{notice[1]}</Status>}</p>
      </div>
    </div>
  );
}
