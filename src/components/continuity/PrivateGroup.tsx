// What the pages of the private history share: a group that opens in place, a statement with its evidence, a question in place.

import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from "react";
import { isContinuityDesktop, useContinuity, type KnowledgeHit, type Snapshot } from "../../lib/continuity/client";
import { createPortal } from "react-dom";
import { cn } from "../ui";
import { Evidence } from "./parts";

/**
 * Closed it is only a link, or with `about` a group of one line. Nothing inside is read before it is opened,
 * and nothing of it exists while the history is paused. `data-open` lets the page around it give it the whole row.
 * With `panel` the link stays where it is and what it opens stands in there. `warning` stands behind the link before it is opened.
 */
export function PrivateGroup({ name, about, panel, warning, children }: { name: string; about?: (s: Snapshot) => string; panel?: HTMLElement | null; warning?: ReactNode; children: (s: Snapshot) => ReactNode }) {
  const s = useContinuity();
  const [open, setOpen] = useState(false);
  const id = useId();
  const body = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const link = useRef<HTMLButtonElement>(null);
  const held = useRef(false);
  const shown = !!s && !s.paused && isContinuityDesktop();
  // What had the focus can go with the list it stood in: saved, dismissed, erased or loaded again.
  useEffect(() => {
    if (!shown || !open) return;
    const gone = new MutationObserver(() => {
      if (held.current && document.activeElement === document.body) heading.current?.focus();
    });
    if (body.current) gone.observe(body.current, { childList: true, subtree: true });
    return () => gone.disconnect();
  }, [shown, open, panel]);
  // It opens elsewhere, and below another open one that can be further down than the window reaches.
  useEffect(() => {
    if (open && panel && document.activeElement === link.current && heading.current!.getBoundingClientRect().top > innerHeight * 0.7) heading.current!.scrollIntoView({ block: "start" });
  }, [open, panel]);
  if (!shown) return null;
  if (panel !== undefined) {
    return (
      <>
        <span className="flex flex-wrap gap-x-2">
          <button ref={link} type="button" className="link" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>{name}</button>
          {!open && warning}
        </span>
        {open && panel && createPortal(
          <section aria-labelledby={`${id}-name`} className="min-w-0 wrap-anywhere" onFocus={() => { held.current = true; }} onBlur={() => { held.current = false; }}>
            <div className="group-head">
              <h2 id={`${id}-name`} ref={heading} tabIndex={-1} className="outline-0">{name}</h2>
              <div className="right">
                <button type="button" className="link" aria-label={`Close ${name.toLowerCase()}`} onClick={() => { link.current?.focus(); setOpen(false); }}>Close</button>
              </div>
            </div>
            <div id={id} ref={body} className="@container">{children(s)}</div>
          </section>, panel)}
      </>
    );
  }
  const head = open || !!about;
  return (
    <section data-open={open || undefined} className="min-w-0 wrap-anywhere data-open:w-full" onFocus={() => { held.current = true; }} onBlur={() => { held.current = false; }}>
      <div className={cn(head && "group-head", head && !open && "small")}>
        {head && <h2 ref={heading} tabIndex={-1} className="outline-0">{name}</h2>}
        <div className="right">
          <button type="button" className="link" aria-expanded={open} aria-controls={id} aria-label={head ? `${open ? "Close" : "Open"} ${name.toLowerCase()}` : undefined} onClick={() => setOpen(!open)}>
            {open ? "Close" : head ? "Open" : name}
          </button>
        </div>
      </div>
      <div id={id} ref={body} className="@container">{open ? children(s) : about && <p className="py-1 text-muted">{about(s)}</p>}</div>
    </section>
  );
}

const SHOWN = 4;
const keyOf = (row: ReactNode) => (row as ReactElement | undefined)?.key ?? null;
/** One part of an open group: its name, then the first rows. */
export function Part({ title, note, empty, foot, children }: { title: string; note?: ReactNode; empty: ReactNode; foot?: ReactNode; children: ReactNode[] }) {
  const [all, setAll] = useState(false);
  const [held, hold] = useState<string | null>(null); // the row used last stays with what is typed in it, wherever newer ones push it
  const list = useId();
  const count = children.length;
  const shown = children.filter((row, i) => all || i < SHOWN || (held !== null && keyOf(row) === held));
  return (
    <section className="min-w-0">
      <div className="group-head small">
        <h3 className="text-xs font-medium text-muted">{title}</h3>
        {note && <span className="right">{note}</span>}
      </div>
      {!count ? <div className="max-w-[60ch] py-1 text-muted">{empty}</div> : <>
        <ul id={list} aria-label={title} onFocus={(e) => hold(keyOf(shown[[...e.currentTarget.children].findIndex((li) => li.contains(e.target))]))}>{shown}</ul>
        {(all ? count > SHOWN : count > shown.length) && (
          <button type="button" className="link" aria-expanded={all} aria-controls={list} onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show ${count - shown.length} more`}
          </button>
        )}
      </>}
      {foot && <div className="mt-2 flex flex-wrap gap-x-6 gap-y-3 empty:hidden">{foot}</div>}
    </section>
  );
}

type Kind = KnowledgeHit["kind"];
export const KIND: Record<Kind, string> = { decision: "Decision", preference: "Preference", solution: "Solution" };
export const preview = (text: string) => (text.length > 80 ? text.slice(0, 79) + "…" : text);

/** Something kept, noticed or answered: its own words, one quiet line about it, and beside it what can be done with it. */
export function Statement({ kind, text, about, links, evidence, review, note, actions, children }: {
  kind?: Kind;
  text: ReactNode;
  about: ReactNode;
  links?: ReactNode;
  evidence: Parameters<typeof Evidence>[0]["items"];
  /** A `Handoff`: its link stands in the line, what it opens takes the lines below. */
  review?: ReactNode;
  /** A warning. In a narrow column it stays with the words, above the buttons. */
  note?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const id = useId();
  const long = typeof text === "string" && text.length > 480;
  return (
    <li className="py-2.5 [&_time]:whitespace-nowrap" data-kind={kind}>
      <div className="flex gap-x-8 gap-y-2 @max-xl:flex-col">
        <div className="min-w-0 flex-1">
          {typeof text === "string" ? <p className={cn("selectable max-w-[60ch] whitespace-pre-line", text.length < 160 && "font-semibold", long && !all && "line-clamp-6")}>{text}</p> : text}
          {long && <button type="button" className="link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show less" : "Show all"}</button>}
          <div className={cn("flex flex-wrap gap-x-4 text-muted [&>.handoff]:contents [&>.handoff]:text-text", typeof text !== "string" && "mt-2")}>
            {about}
            <div className="flex flex-wrap gap-x-4">
              {links}
              {evidence.length > 0 && <button type="button" className="link" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
                {open ? "Hide evidence" : `Evidence (${evidence.length})`}
              </button>}
            </div>
            {review}
          </div>
          {open && <Evidence id={id} items={evidence} />}
          {note}
        </div>
        {actions && <div className="flex flex-none items-start gap-1.5 @xl:-mr-3 @max-xl:[&>.btn-quiet:first-child]:-ml-3.25">{actions}</div>}
      </div>
      {children}
    </li>
  );
}

/** A question in place of the buttons. It takes the focus they had, so that it is read out before an answer can be pressed. */
export function Confirm({ label, question, children }: { label: string; question: string; children: ReactNode }) {
  const group = useRef<HTMLDivElement>(null);
  const asked = useId();
  // Only then: the list around it is built again with every letter typed in its search field.
  useEffect(() => { if (document.activeElement === document.body) group.current?.focus(); }, []);
  return (
    <div ref={group} role="group" aria-label={label} aria-describedby={asked} tabIndex={-1} className="mt-3 outline-0">
      <p id={asked} className="max-w-[60ch] text-pretty">{question}</p>
      <div className="mt-2.5 flex flex-wrap gap-2.5">{children}</div>
    </div>
  );
}
