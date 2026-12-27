// The shared parts. How they look and when to use which is in DESIGN.md; the styles are in index.css.

import clsx from "clsx";
import { Ellipsis, Loader2, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type FocusEvent, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChapterLabel } from "./ChapterLabel";

export const cn = clsx;

// ---------------------------------------------------------------------------
// Marks
// ---------------------------------------------------------------------------

export type Tone = "ok" | "warn" | "bad";

/** You are here: this page, this step, this minute, this session. */
export function Here({ className }: { className?: string }) {
  return (
    <svg className={cn("own", className)} viewBox="0 0 14 14" aria-hidden="true">
      <circle cx="7" cy="7" r="5.8" />
      <circle cx="7" cy="7" r="2.1" />
    </svg>
  );
}

/** A disc with a tick, a ring with a dash, or a triangle with a bar: the shape says it before the colour. */
export function Mark({ tone }: { tone: Tone }) {
  return (
    <svg className={cn("mk", tone)} viewBox="0 0 14 14" aria-hidden="true">
      {tone === "ok" && <><circle cx="7" cy="7" r="6.5" /><path d="M4 7.3l2.1 2.1 4-4.7" /></>}
      {tone === "warn" && <><circle cx="7" cy="7" r="5.9" /><path d="M4 7h6" /></>}
      {tone === "bad" && <><path className="tri" d="M7 .7L13.8 13H.2z" /><path d="M7 5v3.6M7 10.2v1.4" /></>}
    </svg>
  );
}

/** A state: its mark, then the word. Without a tone it is only the word; "done" and "planned" need no mark. */
export function Status({ tone, title, className, children }: { tone?: Tone; title?: string; className?: string; children: ReactNode }) {
  return (
    <span className={cn("st", tone, className)} title={title}>
      {tone && <Mark tone={tone} />}
      <span className="min-w-0">{children}</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Loading, error, empty: one line, at the page's own left edge
// ---------------------------------------------------------------------------

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn("animate-spin", className)} aria-hidden="true" />;
}

export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <p role="status" className="flex items-center gap-2 py-5 text-muted">
      <Spinner />
      {label}
    </p>
  );
}

/** For screen readers only: what came of a search or a filter. It is always there, or its words are not read out. */
export function Announce({ children }: { children: ReactNode }) {
  return <p role="status" className="sr-only">{children}</p>;
}

/** For a control that goes away with its own action: the keyboard focus moves to the group it stands in. */
export function focusGroup(from?: Element | null) {
  const group = from && (from.closest<HTMLElement>("section, [role=dialog], main") ?? document.querySelector("main"));
  if (group && !group.hasAttribute("tabindex")) {
    group.tabIndex = -1;
    group.addEventListener("blur", () => group.removeAttribute("tabindex"), { once: true });
  }
  group?.focus({ preventScroll: true });
}

/** After an answer that took the pressed control away. `from` had the focus before; if it has moved on since, it stays there. */
export function settleFocus(to: HTMLElement | null, from: Element | null) {
  const at = document.activeElement;
  if (at === from || at === document.body) to?.focus({ preventScroll: true });
}

/** "Try again" inside a sentence. It goes away once it has worked. */
export function TryAgain({ onRetry, label }: { onRetry: () => void; label?: string }) {
  return <button type="button" className="link" aria-label={label} onClick={(e) => { focusGroup(e.currentTarget); onRetry(); }}>Try again</button>;
}

/** `children` are more buttons beside "Try again". */
export function ErrorState({ message, onRetry, children }: { message: string; onRetry?: () => void; children?: ReactNode }) {
  const again = (e: MouseEvent<HTMLButtonElement>) => {
    focusGroup(e.currentTarget);
    onRetry!();
  };
  return (
    <div role="alert" className="flex flex-col items-start gap-3 py-5">
      <Status tone="bad" className="selectable">{message}</Status>
      {(onRetry || children) && <div className="flex flex-wrap gap-2.5">{onRetry && <Button onClick={again}>Try again</Button>}{children}</div>}
    </div>
  );
}

/** A path on one line. A long one is shortened in the middle: the end says which folder it is. */
export function PathLine({ path, className }: { path: string; className?: string }) {
  const end = /[^\\/]*[\\/]?$/.exec(path)!.index;
  return (
    <span className={cn("flex min-w-0", className)}>
      <span className="truncate">{path.slice(0, end)}</span>
      <span className="max-w-full flex-none truncate">{path.slice(end)}</span>
    </span>
  );
}

/** One plain sentence, and the button that fills the gap. */
export function EmptyState({ title, hint, chapter, children }: { title: string; hint?: string; chapter?: string; children?: ReactNode }) {
  const message = (
    <div className={cn("flex max-w-[60ch] flex-col items-start gap-1", !chapter && "py-5")}>
      <p className="title">{title}</p>
      {hint && <p className="text-muted">{hint}</p>}
      {children && <div className="mt-3 flex flex-wrap gap-2.5">{children}</div>}
    </div>
  );
  return chapter ? <div className="journal-empty"><ChapterLabel page={chapter} />{message}</div> : message;
}

/** One line about the whole page or group: sample data, a feed that is down. `tone="bad"` is read out at once. */
export function Notice({ tone, className, children }: { tone?: Tone; className?: string; children: ReactNode }) {
  return (
    <div role={tone === "bad" ? "alert" : undefined} className={cn("notice", className)}>
      {tone && <Mark tone={tone} />}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Groups and facts
// ---------------------------------------------------------------------------

export function SectionTitle({ children, right, small }: { children: ReactNode; right?: ReactNode; small?: boolean }) {
  return (
    <div className={cn("group-head", small && "small")}>
      <h2>{children}</h2>
      {right && <div className="right">{right}</div>}
    </div>
  );
}

/** A group: its name over a hairline, then its rows. `small` is the quiet version for side notes. */
export function Section({ title, right, small, id, className, children }: { title: ReactNode; right?: ReactNode; small?: boolean; id?: string; className?: string; children: ReactNode }) {
  return (
    <section id={id} className={className}>
      <SectionTitle small={small} right={right}>{title}</SectionTitle>
      {children}
    </section>
  );
}

/** Facts on one line, the figure before what it counts. Leaves out what is not known. */
export function Facts({ items, className }: { items: Array<readonly [value: ReactNode, label: ReactNode] | null | false | undefined>; className?: string }) {
  return (
    <ul className={cn("facts", className)}>
      {items.map((item, i) => item && <li key={i}><b>{item[0]}</b> {item[1]}</li>)}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Buttons and choices
// ---------------------------------------------------------------------------

type ButtonVariant = "primary" | "subtle" | "ghost" | "danger";

const VARIANT: Record<ButtonVariant, string> = {
  primary: "btn btn-main",
  subtle: "btn",
  ghost: "btn btn-quiet",
  danger: "btn btn-danger",
};

/**
 * The browser takes the focus away from a button that is switched off, and with it your place on the page.
 * One that switches itself off while it works only looks and acts switched off for as long as it has the focus.
 */
export function Press({ disabled, onClick, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  const ref = useRef<HTMLButtonElement>(null);
  const held = !!disabled && !!ref.current && document.activeElement === ref.current;
  return <button ref={ref} disabled={disabled && !held} aria-disabled={held || undefined} onClick={held ? (e) => e.preventDefault() : onClick} {...props} />;
}

/** `primary` once per view. `ghost` has no outline until you reach for it. */
export function Button({ variant = "subtle", size, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: "sm" }) {
  return <Press className={cn(VARIANT[variant], size && "btn-sm", className)} {...props} />;
}

/** A control without a word: `title` names it for the mouse and for screen readers. */
export function IconButton({ className, title, size = "sm", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { size?: "sm" | "md" }) {
  return <Press type="button" title={title} aria-label={title} className={cn("btn btn-quiet btn-icon", size === "sm" && "btn-sm", className)} {...props} />;
}

export interface Option<T> {
  value: T;
  label: ReactNode;
  title?: string;
  disabled?: boolean;
}

/** A choice of a few words side by side. `label` says what is being chosen. */
export function Choice<T extends string | number | null>({ label, options, value, onChange, className }: { label: string; options: ReadonlyArray<Option<T>>; value: T; onChange: (value: T) => void; className?: string }) {
  return (
    <div role="group" aria-label={label} className={cn("choice", className)}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" aria-pressed={o.value === value} title={o.title} disabled={o.disabled} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label, title, disabled, hideLabel, describedBy }: { checked: boolean; onChange: (on: boolean) => void; label: string; title?: string; disabled?: boolean; hideLabel?: boolean; describedBy?: string }) {
  return (
    <label className="inline-flex items-center gap-2.5" title={title ?? (hideLabel ? label : undefined)}>
      <input type="checkbox" role="switch" className="switch" aria-label={hideLabel ? label : undefined} aria-describedby={describedBy} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {!hideLabel && label}
    </label>
  );
}

/** A control with its label above it and, if needed, one line of help under it. */
export function Field({ label, hint, className, children }: { label: ReactNode; hint?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <label className={cn("block", className)}>
      <span className="mb-1 block text-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-faint">{hint}</span>}
    </label>
  );
}

/** A button that opens a short list of actions. The browser closes it on Escape or a click elsewhere. */
export function Menu({ title, label, className, children }: { title: string; label?: ReactNode; className?: string; children: ReactNode }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = list.current!;
    const place = (e: Event) => {
      if ((e as ToggleEvent).newState !== "open") return;
      const r = button.current!.getBoundingClientRect();
      const above = r.bottom > innerHeight * 0.62;
      const right = r.right > innerWidth / 2;
      Object.assign(el.style, {
        top: above ? "auto" : `${r.bottom + 4}px`,
        bottom: above ? `${innerHeight - r.top + 4}px` : "auto",
        right: right ? `${innerWidth - r.right}px` : "auto",
        left: right ? "auto" : `${r.left}px`,
        maxWidth: `${Math.min(340, (right ? r.right : innerWidth - r.left) - 12)}px`,
        maxHeight: `${(above ? r.top : innerHeight - r.bottom) - 8}px`,
      });
    };
    el.addEventListener("beforetoggle", place);
    return () => el.removeEventListener("beforetoggle", place);
  }, []);
  // Tabbing out closes it too, or it would lie over the next row.
  const left = (e: FocusEvent) => {
    const to = e.relatedTarget as Node | null;
    if (to && to !== button.current && !list.current?.contains(to)) list.current?.hidePopover?.();
  };
  return (
    <>
      <button ref={button} type="button" onBlur={left} title={title} aria-label={label ? undefined : title} className={cn("btn btn-sm", !label && "btn-quiet btn-icon", className)} {...{ popovertarget: id }}>
        {label ?? <Ellipsis />}
      </button>
      <div
        ref={list}
        id={id}
        className="menu"
        {...{ popover: "auto" }}
        onClick={(e) => {
          e.stopPropagation();
          if (!(e.target as Element).closest("button, a")) return;
          list.current?.hidePopover?.();
          // What was chosen can take the whole row away, and this button with it.
          const group = button.current!.closest("section, [role=dialog], main");
          requestAnimationFrame(() => { if (document.activeElement === document.body) focusGroup(group?.isConnected ? group : document.querySelector("main")); });
        }}
        onBlur={left}
      >
        {children}
      </div>
    </>
  );
}

/** A flat bar for comparing sizes in one list. Write the number beside it. */
export function Bar({ value, max, className }: { value: number; max: number; className?: string }) {
  return (
    <div className={cn("meter", className)} aria-hidden="true">
      <i style={{ width: `${max > 0 ? Math.min(100, (value / max) * 100) : 0}%` }} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------

/**
 * What every dialog, palette and picker stands in: a flat dimmed page that cannot be used until
 * it closes. Escape and a click beside it call `onClose`; focus goes in, stays in, and comes back.
 * Without `onClose` only its own buttons decide.
 */
export function Overlay({ label, onClose, className, top, children }: { label: string; onClose?: () => void; className?: string; top?: boolean; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLElement | null>(null);
  // From a menu's line it is the menu's button: the menu is closed by the time the focus comes back.
  const [from] = useState(() => document.activeElement?.closest(".menu")?.previousElementSibling ?? document.activeElement);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const me = root.current!;
    // Only what is not already set aside by a dialog underneath. Messages stay usable.
    const behind = [...document.body.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el !== me && !el.inert && !el.dataset.messages);
    behind.forEach((el) => (el.inert = true));
    // An open menu lies above everything, also above this.
    document.querySelectorAll<HTMLElement>(".menu").forEach((m) => m.hidePopover?.());
    if (me.contains(document.activeElement)) first.current = document.activeElement as HTMLElement;
    // Opened from a dialog that is gone by now: that one has already put the focus back.
    const back = from?.isConnected ? from : document.activeElement;
    (first.current ?? panel.current)?.focus();
    // What had the focus can be gone, like "Try again" once it worked. Escape still closes the top dialog.
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && document.activeElement === document.body && [...document.querySelectorAll(".overlay")].pop() === me) close.current?.();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      behind.forEach((el) => (el.inert = false));
      if (back instanceof HTMLElement) back.focus();
    };
  }, [from]);
  return createPortal(
    <div
      ref={root}
      className={cn("overlay", top && "top")}
      // A portal still hands its clicks to the row or button it was opened from.
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        // The first Escape empties a search field, the next one closes.
        if (e.target instanceof HTMLInputElement && e.target.type === "search" && e.target.value) return;
        onClose?.();
      }}
    >
      <div ref={panel} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} className={cn("dialog", className)}>
        {children}
      </div>
    </div>,
    document.body
  );
}

/**
 * Title, a middle that scrolls, buttons at the bottom right with the main one last.
 * `heading` is the title where it is more than plain words. `unsaved` says that closing would lose something: Escape, the cross and a click beside it then ask first.
 */
export function Modal({ open, title, heading, children, onClose, actions, size, unsaved }: { open: boolean; title: string; heading?: ReactNode; children: ReactNode; onClose?: () => void; actions?: ReactNode; size?: "lg" | "xl" | "launch"; unsaved?: boolean }) {
  const [leaving, setLeaving] = useState(false);
  const from = useRef<HTMLElement | null>(null); // had the focus when the question came
  if (leaving && !unsaved) setLeaving(false);
  if (!open) return null;
  const keep = () => {
    const at = document.activeElement;
    if (at?.closest("footer")) (from.current?.isConnected ? from.current : at.closest<HTMLElement>("[role=dialog]"))?.focus();
    setLeaving(false);
  };
  const close = onClose && (() => {
    if (!unsaved) return onClose();
    if (leaving) return keep();
    from.current = document.activeElement as HTMLElement | null;
    setLeaving(true);
  });
  return (
    <Overlay label={title} onClose={close} className={size}>
      <header>
        <h2>{heading ?? title}</h2>
        {close && (
          <IconButton title="Close" size="md" onClick={close}>
            <X />
          </IconButton>
        )}
      </header>
      {/* Going on is an answer too. */}
      <div className="body" onInput={() => setLeaving(false)} onClick={() => setLeaving(false)}>{children}</div>
      {leaving && unsaved ? (
        <footer key="ask">
          <p role="alert" className="mr-auto self-center max-md:basis-full">Discard your changes?</p>
          <Button autoFocus={!!from.current?.closest("footer")} onClick={keep}>Keep editing</Button>
          <Button variant="danger" onClick={() => { setLeaving(false); onClose?.(); }}>Discard</Button>
        </footer>
      ) : (
        // The second half of a double click on "Keep editing" must not press the button that comes in its place.
        actions && <footer onClickCapture={(e) => e.detail > 1 && e.stopPropagation()}>{actions}</footer>
      )}
    </Overlay>
  );
}
