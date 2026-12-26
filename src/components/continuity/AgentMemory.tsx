import { useId, useLayoutEffect, useRef, useState } from "react";
import { api } from "../../api";
import { isContinuityDesktop, type ExportPreview, type KnowledgeHit, type MemoryAgent } from "../../lib/continuity/client";
import { getSettings, useSettings } from "../../lib/settings";
import { Button, Field, Status, type Tone } from "../ui";
import { KIND } from "./PrivateGroup";

type Props = {
  entries: KnowledgeHit[];
  projectId: string | null;
  policyRevision: number;
  flagged: Set<string>;
};
const agents: MemoryAgent[] = ["Claude", "Codex", "Antigravity"];
const cancel = (token: string) => { void api.cancelExport(token).catch(() => {}); };

export function AgentMemory(props: Props) {
  const [open, setOpen] = useState(false);
  const [agent, setAgent] = useState<MemoryAgent>("Claude");
  const [selected, setSelected] = useState<string[]>([]);
  const { actingMode } = useSettings();
  const id = useId();
  const entries = props.entries.filter(e => selected.includes(e.id));
  if (!props.entries.length) return null;
  return <div className={open ? "w-full" : undefined}>
    <button type="button" className="link" aria-expanded={open} aria-controls={id} onClick={() => { setOpen(!open); setSelected([]); }}>
      {open ? "Cancel sharing" : "Share approved context"}
    </button>
    {open && <div id={id} className="mt-2 space-y-4">
      <p className="max-w-[60ch] text-muted">Choose up to 12 confirmed memories. Only their text, dates and scope are included, and you read the exact text before you copy it.</p>
      <ul className="-mx-2 max-h-64 max-w-[68ch] overflow-y-auto px-2">
        {props.entries.map(e => <li key={e.id}><label className="flex items-start gap-2.5 py-1.5">
          <input type="checkbox" className="mt-0.5" checked={selected.includes(e.id)}
            disabled={entries.length >= 12 && !selected.includes(e.id)}
            onChange={event => setSelected(event.target.checked ? [...selected, e.id] : selected.filter(id => id !== e.id))} />
          <span className="min-w-0 max-w-[60ch]">
            <span className="line-clamp-2" title={e.text}>{e.text}</span>
            <span className="flex flex-wrap gap-x-4 text-muted">
              {KIND[e.kind]}, {e.projectId ? "for this project" : "for all projects"}
              {(props.flagged.has(e.id) || e.lastKnown) && <Status tone="warn">Check before sharing</Status>}
            </span>
          </span>
        </label></li>)}
      </ul>
      <Field label="Prepare for" className="w-56 max-w-full">
        <select className="field" value={agent} onChange={e => setAgent(e.target.value as MemoryAgent)}>
          {agents.map(a => <option key={a}>{a}</option>)}
        </select>
      </Field>
      {!!entries.length && <Transfer
        key={JSON.stringify([props.projectId, props.policyRevision, agent, actingMode, entries.map(e => [e.id, e.at, props.flagged.has(e.id)])])}
        {...props} entries={entries} agent={agent} allowed={actingMode} />}
    </div>}
  </div>;
}

// Scope, destination, consent and checked entries are bound by the component
// key. The native one-use review separately verifies all of them at confirmation.
function Transfer({ agent, projectId, policyRevision, entries, allowed, flagged }: Props & { agent: MemoryAgent; allowed: boolean }) {
  const [preview, setPreview] = useState<ExportPreview | null>(null);
  const [notice, setNotice] = useState<readonly [Tone, string] | null>(null);
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const target = { kind: "agent", agent } as const;
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useLayoutEffect(() => {
    // The button that was pressed went with its step.
    if (document.activeElement === document.body) box.current?.focus({ preventScroll: true });
    if (!preview) return;
    const timer = setTimeout(() => {
      setPreview(null);
      setNotice(["warn", "Review expired. Preview again."]);
    }, Math.max(0, preview.expiresAt - Date.now()));
    return () => { clearTimeout(timer); cancel(preview.token); };
  }, [preview]);

  async function review() {
    setBusy(true);
    setNotice(null);
    try {
      const result = await api.previewExport({ kind: "agentMemory", projectId, policyRevision,
        entries: entries.map(({ id, at }) => ({ id, at })) }, target);
      if (!active.current) return cancel(result.token);
      if (result.payload.kind !== "agent" || result.payload.agent !== agent || result.expiresAt <= Date.now()) {
        cancel(result.token);
        throw new Error();
      }
      setPreview(result);
    } catch { setNotice(["bad", "Couldn't prepare this text. Check the chosen memories and the enabled sources."]); }
    finally { setBusy(false); }
  }
  async function copy() {
    if (!preview || busy || !allowed) return;
    setBusy(true);
    const current = () => active.current && isContinuityDesktop() && getSettings().actingMode && Date.now() < preview.expiresAt;
    try {
      if (!current()) throw new Error();
      const result = await api.confirmExport(preview.token, target);
      if (!current() || result.kind !== "agent" || result.agent !== agent ||
          preview.payload.kind !== "agent" || result.text !== preview.payload.text) throw new Error();
      await navigator.clipboard.writeText(result.text);
      setNotice(["ok", "Copied. Paste into " + agent + " when ready. Nothing was sent."]);
    } catch { setNotice(["bad", "Couldn't copy this text. Check Acting mode and clipboard access, then preview again."]); }
    finally { setPreview(null); setBusy(false); }
  }
  return <div ref={box} role="group" aria-label={`Context for ${agent}`} tabIndex={-1} className="space-y-3 outline-0">
    {entries.some(e => flagged.has(e.id) || e.lastKnown) && <p><Status tone="warn">Some of the chosen memories may be in conflict or out of date. Check them first.</Status></p>}
    {!allowed && <p><Status tone="warn">Turn on Acting mode in Settings to copy context for an agent.</Status></p>}
    {preview?.payload.kind === "agent" ? <>
      <pre tabIndex={0} className="selectable max-h-64 max-w-[92ch] overflow-auto whitespace-pre-wrap cut-8 border border-outline-2 bg-bg px-3 py-2.5 font-mono text-xs leading-normal">{preview.payload.text}</pre>
      <p className="max-w-[60ch] text-pretty">
        This exact text goes to the clipboard, nothing is sent.{" "}
        <span className="text-muted">The review expires in five minutes. Clipboard history, synced devices and {agent} may keep copies of their own.</span>
      </p>
      <div className="flex flex-wrap gap-2.5">
        <Button variant="primary" disabled={busy || !allowed} onClick={copy}>Approve and copy for {agent}</Button>
        <Button disabled={busy} variant="ghost" onClick={() => setPreview(null)}>Cancel review</Button>
      </div>
    </> : <Button disabled={busy} onClick={review}>Preview for {agent}</Button>}
    <p role="status">{notice && <Status tone={notice[0]}>{notice[1]}</Status>}</p>
  </div>;
}
