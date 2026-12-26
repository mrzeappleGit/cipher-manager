import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, isSnapshot } from "../api";
import { addMeetingActions, linkRewrittenAction, setMeetingDone, useMeetingRecords, useTodoStatus } from "../lib/deckStore";
import { actionRecord, actionState, meetingActions, meetingPath, meetingSource, sameMeeting,
  sameVault, type MeetingAction, type MeetingSource } from "../lib/meetingActions";
import { actionOwner, myActions, onlyMe, type MeetingNoteParts } from "../lib/meetingRec";
import { getSettings, useSettings } from "../lib/settings";
import { notify } from "../lib/toast";
import { FromMeeting, MeetingActions, OutstandingActions } from "./MeetingActions";
import { Button, Field, focusGroup, Notice } from "./ui";

/** "**Robin** → test the timer" as who and what, and whether the note itself has it ticked. */
export function actionParts(text: string) {
  const item = text.replace(/^\[[ x]\]\s*/i, "");
  // A typed arrow can also belong to the task ("Rename a -> b"), so it only counts behind a bold name.
  const who = /^(?:[^→]{1,44}→|\*\*[^*]+\*\*\s*[-=]>)/.test(item) ? actionOwner(item) : null;
  const plain = item.replaceAll("**", "");
  return { who, text: (who && plain.replace(/^.*?(?:→|->|=>)\s*/, "")) || plain, ticked: /^\[x\]/i.test(text) };
}
const oneLine = (action: string) => {
  const { who, text } = actionParts(action);
  return who ? `${who}: ${text}` : text;
};

function useOpenMeetingSource() {
  const navigate = useNavigate();
  return async (source: MeetingSource) => {
    const vault = getSettings().vaultDir.trim();
    try {
      if (!sameVault(source, vault)) throw new Error();
      // Resolve a saved relative name only against the configured vault's live
      // index. Documents rechecks membership before opening its own reader.
      const files = await api.listVault(vault);
      const matches = files.filter(f => meetingPath(f.name) === source.rel);
      if (matches.length !== 1 || getSettings().vaultDir.trim() !== vault) throw new Error();
      navigate("/documents?kind=vault&file=" + encodeURIComponent(matches[0].path));
    } catch {
      notify.error("Couldn't find the meeting's note in the current vault.");
    }
  };
}

export function TodoMeetingLink({ source, who }: { source: MeetingSource; who?: string | null }) {
  const open = useOpenMeetingSource();
  const vault = useSettings().vaultDir;
  if (!sameVault(source, vault)) return <>{who && `${who}, `}from a meeting in another vault</>;
  return <FromMeeting who={who} meeting={source.title} date={source.date} title="Open meeting note" onClick={() => void open(source)} />;
}

function add(rows: MeetingAction[], restore = false) {
  const count = addMeetingActions(rows, restore);
  if (count) notify.success(count === 1 ? "Added to my list" : `Added ${count} to my list`);
}

export function NoteActions({ vault, rel, note, busy }: {
  vault: string; rel: string; note: MeetingNoteParts; busy: boolean;
}) {
  const records = useMeetingRecords();
  const status = useTodoStatus();
  const [rewrite, setRewrite] = useState("");
  const [previous, setPrevious] = useState("");
  if (!vault || !meetingPath(rel) || !note.actions.length) return null;
  const source = meetingSource(vault, rel, note.title, note.date);
  const actions = meetingActions(source, note.actions);
  const mine = new Set(myActions(note.actions));
  const rows = actions.map(a => {
    const parts = actionParts(a.text);
    return { id: a.id, ...parts, shared: !!parts.who && !onlyMe(parts.who), mine: mine.has(a.text), state: actionState(a, records) };
  });
  const disabled = busy || isSnapshot() || status !== "ready";
  const pending = actions.filter(a => actionState(a, records) === "new");
  const linked = new Set(actions.map(a => actionRecord(a.id, records)?.id));
  const unmatched = records.filter(t => t.meeting && !linked.has(t.id) && sameMeeting(t.meeting, source));
  const selected = actions.find(a => a.id === rewrite);
  const old = unmatched.find(t => t.id === previous);
  return (
    <div>
      {status === "error" && <Notice tone="bad">Your saved list couldn't load. Reopen Cipher to try again.</Notice>}
      <MeetingActions rows={rows} busy={disabled}
        onAdd={ids => add(actions.filter(a => ids.includes(a.id)), ids.length === 1 && rows.some(r => r.id === ids[0] && r.state === "removed"))}
        onToggle={id => {
          const a = actions.find(a => a.id === id);
          if (a) setMeetingDone(a, actionState(a, records) === "open");
        }} />
      {!!pending.length && !!unmatched.length && <details className="mt-2">
        <summary className="py-1.5 text-cyan max-md:py-2.5">Match a reworded action</summary>
        <div className="grid max-w-[60ch] justify-items-start gap-3 pt-1">
          <p className="text-muted">If both are the same task, your list gets the new wording and the task stays open or done as it is.</p>
          <Field label="Previous task" className="w-full">
            <select className="field" value={previous} onChange={e => setPrevious(e.target.value)}>
              <option value="">Choose an earlier task</option>
              {unmatched.map(t => <option key={t.id} value={t.id}>{oneLine(t.text)} ({t.done ? "done" : "open"})</option>)}
            </select>
          </Field>
          <Field label="New wording" className="w-full">
            <select className="field" value={rewrite} onChange={e => setRewrite(e.target.value)}>
              <option value="">Choose an action</option>
              {pending.map(a => <option key={a.id} value={a.id}>{oneLine(a.text)}</option>)}
            </select>
          </Field>
          <Button disabled={disabled || !old || !selected}
            onClick={e => {
              if (old && selected && linkRewrittenAction(selected, old.id)) {
                focusGroup(e.currentTarget.closest("details")!.parentElement!.querySelector("section"));
                setPrevious(""); setRewrite("");
                notify.success("Wording updated. Task status kept.");
              }
            }}>Link to existing task</Button>
        </div>
      </details>}
    </div>
  );
}

export function PrepFollowUps({ actions }: { actions: MeetingAction[] }) {
  const records = useMeetingRecords();
  const status = useTodoStatus();
  const vault = useSettings().vaultDir;
  const open = useOpenMeetingSource();
  const available = actions.filter(a => sameVault(a.source, vault));
  const rows = available.flatMap(a => {
    const state = actionState(a, records);
    return state === "done" || state === "removed" ? [] : [{
      id: a.id, ...actionParts(a.text), tracked: state === "open", meeting: a.source.title, date: a.source.date,
    }];
  });
  const find = (id: string) => available.find(a => a.id === id)!;
  if (status === "error") return <Notice tone="bad" className="mb-0">Couldn't check which follow-ups are still open. Reopen Cipher to try again.</Notice>;
  return <OutstandingActions rows={rows} busy={status !== "ready" || isSnapshot()}
    onOpen={id => void open(find(id).source)}
    onComplete={id => setMeetingDone(find(id), true)}
    onAdd={id => add([find(id)])} />;
}
