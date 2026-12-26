import { useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { formatDate } from "../lib/format";
import { Markdown } from "./Markdown";
import { Button, cn, focusGroup, SectionTitle } from "./ui";

/** One action item from a meeting note, with its to-do tracking state. */
export type ActionRow = {
  id: string;
  text: string;
  /** Whose it is, where the note says so. */
  who?: string | null;
  /** Someone else is named, too. */
  shared?: boolean;
  ticked?: boolean;
  mine: boolean;
  /** new = never tracked; open/done = on the to-do list; removed = was tracked, then deleted. */
  state: "new" | "open" | "done" | "removed";
};

const STATE = { new: "", open: "on my list", done: "done", removed: "removed from my list" };
const TICKED = "ticked off in the note";
/** "Add" and the check box take the same room, so nothing moves when one becomes the other. */
const LIST = "grid grid-cols-[2rem_minmax(0,1fr)] gap-x-2.5";

/** Action list under a single meeting note in Deck. Pure view: rows only change through the callbacks. */
export function MeetingActions({
  rows,
  busy,
  onAdd,
  onToggle,
}: {
  rows: ActionRow[];
  busy: boolean;
  onAdd: (ids: string[]) => void;
  onToggle: (id: string) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  if (rows.length === 0) return null;
  const mine = rows.filter((r) => r.mine);
  const others = rows.length - mine.length;
  const shown = showAll ? rows : mine;
  const addable = shown.filter((r) => r.state === "new").map((r) => r.id);

  return (
    <section aria-label="Meeting action items" aria-busy={busy || undefined}>
      <SectionTitle
        small
        right={others > 0 && (
          <button type="button" className="link" onClick={() => setShowAll((v) => !v)}>
            {showAll ? "Only mine" : `Show ${others} for others`}
          </button>
        )}
      >
        {showAll ? "All tasks" : "Tasks for me"}
      </SectionTitle>
      {shown.length === 0 && <p className="py-1 text-muted">Nothing for you in this meeting.</p>}
      <ul className={LIST}>
        {shown.map((r) => (
          <Action key={r.id} text={r.text} state={r.state} busy={busy} onAdd={() => onAdd([r.id])} onToggle={() => onToggle(r.id)}>
            {[(showAll || r.shared) && r.who, STATE[r.state], r.ticked && TICKED].filter(Boolean).join(", ")}
          </Action>
        ))}
      </ul>
      {addable.length > 0 && <Button size="sm" className="mt-1.5" disabled={busy} onClick={(e) => { focusGroup(e.currentTarget); onAdd(addable); }}>Add {addable.length} to my list</Button>}
    </section>
  );
}

/** What is to be done. It comes from a note, so links and code in it work. */
export const ActionText = ({ text, done }: { text: string; done?: boolean }) =>
  <Markdown text={text} className={cn("min-w-0 leading-[1.3] first-letter:uppercase", done && "text-muted line-through")} />;

/** An action, with a check box once it is on your list and "Add" before that. `children` is its muted line. */
function Action({ text, state, busy, onAdd, onToggle, children }: {
  text: string;
  state: ActionRow["state"];
  busy: boolean;
  onAdd: () => void;
  onToggle: () => void;
  children?: ReactNode;
}) {
  // "Add" turns into the check box, and the focus stays with it.
  const pressed = useRef(false);
  const done = state === "done";
  return (
    <li className="relative isolate col-span-2 grid min-h-(--row) grid-cols-subgrid content-center py-1">
      {state === "open" || done ? (
        // The whole row ticks, apart from the links in it. The words lie above the edge that makes the link below them easier to hit.
        <label className="col-span-2 -mt-1 grid grid-cols-subgrid pt-1 *:relative before:absolute before:inset-0 before:-z-1">
          <input type="checkbox" autoFocus={pressed.current} className="mt-0.5" aria-label={`${done ? "Reopen" : "Complete"}: ${text}`} checked={done} disabled={busy} onChange={onToggle} />
          <ActionText text={text} done={done} />
        </label>
      ) : (
        <>
          <button
            type="button"
            className="link -mx-2 self-start px-2 leading-[1.3]"
            aria-label={`${state === "removed" ? "Add again to my list" : "Add to my list"}: ${text}`}
            title={state === "removed" ? "Add to my list again" : "Add to my list"}
            disabled={busy}
            onClick={() => { pressed.current = true; onAdd(); }}
          >
            Add
          </button>
          <ActionText text={text} />
        </>
      )}
      {children && <div className="col-start-2 text-xs text-faint max-md:pb-1.5">{children}</div>}
    </li>
  );
}

/** A day that can't be read stays as the note has it. */
const day = (date: string) => formatDate(date).replace("—", date);

/** Whose it is and, as a quiet link, the meeting it comes from: the muted line of an action or a to-do. "from" and a long name go to the next line together. */
export function FromMeeting({ who, meeting, date, ...button }: { who?: string | null; meeting: string; date: string | null } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <>
      {who && `${who}, `}
      <span className="inline-flex max-w-full items-baseline gap-[0.25em]">
        from{" "}
        <button type="button" className="row-link flex min-w-0 gap-2 text-muted" {...button}>
          <span className="truncate">{meeting}</span>
          {date && <time dateTime={date} className="flex-none">{day(date)}</time>}
        </button>
      </span>
    </>
  );
}

/** An open action from an earlier meeting, surfaced in a later meeting's brief. */
export type FollowUpRow = { id: string; text: string; who?: string | null; ticked?: boolean; meeting: string; date: string | null; tracked: boolean };

const COLLAPSED = 4;

/** "Outstanding follow-ups" block for a meeting brief. Rows arrive already filtered to past meetings. */
export function OutstandingActions({
  rows,
  busy,
  onOpen,
  onComplete,
  onAdd,
}: {
  rows: FollowUpRow[];
  busy: boolean;
  onOpen: (id: string) => void;
  onComplete: (id: string) => void;
  onAdd: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (rows.length === 0) return null;
  const visible = expanded ? rows : rows.slice(0, COLLAPSED);
  const more = rows.length - COLLAPSED;

  return (
    <section aria-label="Outstanding follow-ups" aria-busy={busy || undefined}>
      <SectionTitle small right={`${rows.length} open`}>Outstanding follow-ups</SectionTitle>
      <ul className={LIST}>
        {visible.map((r) => (
          <Action key={r.id} text={r.text} state={r.tracked ? "open" : "new"} busy={busy} onAdd={() => onAdd(r.id)} onToggle={() => onComplete(r.id)}>
            <FromMeeting
              who={[r.who, r.tracked && STATE.open, r.ticked && TICKED].filter(Boolean).join(", ")}
              meeting={r.meeting}
              date={r.date}
              title="Open meeting note"
              aria-label={`Open meeting note: ${r.meeting}${r.date ? `, ${day(r.date)}` : ""}`}
              onClick={() => onOpen(r.id)}
            />
          </Action>
        ))}
      </ul>
      {more > 0 && (
        <button type="button" className="link mt-1" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded ? "Show fewer" : `Show ${more} more`}
        </button>
      )}
    </section>
  );
}
