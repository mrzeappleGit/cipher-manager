import { useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Section, Status, TryAgain } from "../ui";
import { Evidence, When } from "./parts";

export type TodayItem = {
  id: string;
  kind: "priority" | "stalled" | "recurring" | "solution" | "unblocked";
  title: string;
  project: string;
  reason: string;
  evidence: { label: string; text: string; at: number }[];
  links: { label: string; to: string }[];
  caution?: string;
};

type Props = {
  priorities: TodayItem[];
  signals: TodayItem[];
  pending?: boolean;
  notice?: string;
  hiddenCount: number;
  onHide: (id: string) => void;
  onRestore: () => void;
  onRetry: () => void;
};

// A priority says it by standing under that name.
const KIND: Partial<Record<TodayItem["kind"], string>> = {
  stalled: "stalled work", recurring: "recurring problem", solution: "past solution", unblocked: "possibly unblocked",
};
// Parent vets links; this only refuses anything that could leave the app.
const internal = (to: string) => to.startsWith("/") && !to.startsWith("//") && !to.includes("\\");

export function TodayPanel({ priorities, signals, pending, notice, hiddenCount, onHide, onRestore, onRetry }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  // The hidden item unmounts, and so does the button that restores them all: keep keyboard focus inside the panel.
  const stay = () => heading.current?.focus({ preventScroll: true });
  const hide = (itemId: string) => { onHide(itemId); stay(); };
  const restore = () => { onRestore(); stay(); };
  return (
    <section aria-labelledby={id} className="@container [overflow-wrap:anywhere]">
      <div className="grid items-start gap-x-7 gap-y-9 @min-[620px]:grid-cols-2">
        <div>
          <div className="group-head small">
            <h2 id={id} ref={heading} tabIndex={-1} className="outline-0">Today's priorities</h2>
            {hiddenCount > 0 && <div className="right"><button type="button" className="link" onClick={restore}>Restore hidden ({hiddenCount})</button></div>}
          </div>
          <List label="Today's priorities" items={priorities.slice(0, 5)} onHide={hide}
            empty="Nothing urgent today. Priorities appear when a fresh source has an open step or deadline." />
        </div>
        <Section small title="Work signals">
          <div role="status" className="text-muted">{pending ? "Checking your private notes for past solutions…" : notice && <Status tone="warn">{notice}</Status>}</div>
          {notice && !pending && <TryAgain label="Try again to look for past solutions" onRetry={onRetry} />}
          <List label="Work signals" items={signals.slice(0, 8)} onHide={hide}
            empty="No stalled, recurring or newly unblocked work right now." />
        </Section>
      </div>
    </section>
  );
}

function List({ label, items, empty, onHide }: { label: string; items: TodayItem[]; empty: string; onHide: (id: string) => void }) {
  const [all, setAll] = useState(false);
  const list = useId();
  if (!items.length) return <p className="max-w-[60ch] py-1.5 text-muted">{empty}</p>;
  const shown = all ? items : items.slice(0, 3);
  return (
    <>
      <ul id={list} aria-label={label}>
        {shown.map(item => <Item key={item.id} item={item} onHide={onHide} />)}
      </ul>
      {items.length > 3 && (
        <button type="button" className="link mt-1" aria-expanded={all} aria-controls={list} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show ${items.length - 3} more`}
        </button>
      )}
    </>
  );
}

function Item({ item, onHide }: { item: TodayItem; onHide: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const evidence = useId();
  const latest = Math.max(0, ...item.evidence.map(e => e.at).filter(Number.isFinite));
  const links = item.links.filter(l => internal(l.to));
  return (
    <li className="py-1.5">
      <h3>{item.title}</h3>
      <p className="text-muted">
        {item.project}{KIND[item.kind] && <>, <span>{KIND[item.kind]}</span></>}{latest > 0 && <>, <When at={latest} /></>}
      </p>
      <p className="max-w-[60ch]">{item.reason}</p>
      {item.caution && <p><Status tone="warn">{item.caution}</Status></p>}
      <div className="flex flex-wrap gap-x-5 gap-y-1 py-1">
        {links.map(l => <Link key={l.to + l.label} className="link" to={l.to}>{l.label}</Link>)}
        {!!item.evidence.length && (
          <button type="button" className="link" aria-expanded={open} aria-controls={evidence} onClick={() => setOpen(!open)}>
            {open ? "Hide evidence" : `Evidence (${item.evidence.length})`}
          </button>
        )}
        <button type="button" className="link" aria-label={`Hide for today: ${item.title}`} onClick={() => onHide(item.id)}>Hide for today</button>
      </div>
      {open && <Evidence id={evidence} items={item.evidence} />}
    </li>
  );
}
