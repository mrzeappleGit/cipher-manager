// Each section keeps labels, controls, and feedback aligned on the same rule.

import { useId, type ComponentProps, type ReactNode } from "react";
import { cn } from "./ui";

/** A section with an optional summary, master switch and status. */
export function Part({ title, about, right, note, noteId, sign, control, wide, bare, children }: {
  title: ReactNode; about?: ReactNode; right?: ReactNode; note?: ReactNode; noteId?: string; sign?: ReactNode; control?: ReactNode; wide?: boolean; bare?: boolean; children?: ReactNode;
}) {
  return (
    <section className={cn("part", wide && "wide", bare && "bare")}>
      <header className="setting">
        <div className="what">
          <h2>{title}</h2>
          {about && <div className="about">{about}</div>}
        </div>
        <div className="wall">
          {sign && <div className="sign">{sign}</div>}
          {control}
        </div>
        <div className="how">
          {right}
          {note && <p id={noteId} className="note">{note}</p>}
        </div>
      </header>
      {children}
    </section>
  );
}

/**
 * One setting. `children` stand in the wall, `side` beside it, `below` in the wall under both. `help` says what it does,
 * `note` at the right what else to know. With `form` the whole row is one.
 */
export function Setting({ id, helpId = id && `${id}-help`, label, help, note, side, below, form, children }: {
  id?: string; helpId?: string; label: ReactNode; help?: ReactNode; note?: ReactNode; side?: ReactNode; below?: ReactNode; form?: ComponentProps<"form">; children?: ReactNode;
}) {
  const cells = (
    <>
      <div className="what">
        {id ? <label htmlFor={id} className="name">{label}</label> : <div className="name">{label}</div>}
        {help && <p id={helpId}>{help}</p>}
      </div>
      <div className="wall">{children}</div>
      <div className="how">
        {side}
        {note && <p id={helpId && `${helpId}-more`} className="note">{note}</p>}
      </div>
      {below && <div className="wall below">{below}</div>}
    </>
  );
  return form ? <form {...form} className="setting">{cells}</form> : <div className="setting">{cells}</div>;
}

/** The ids of what `Setting` says about a control, for its aria-describedby. */
export const saidOf = (id: string, help?: ReactNode, note?: ReactNode) => [help && `${id}-help`, note && `${id}-help-more`].filter(Boolean).join(" ") || undefined;

/** A labelled switch. Its label is stretched over the whole row, so a press on the name counts too. */
export function Light({ label, describedBy, checked, onChange, disabled }: { label: string; describedBy?: string; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <label className="light-switch">
      <input type="checkbox" role="switch" className="switch" aria-label={label} aria-describedby={describedBy} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span aria-hidden="true">{checked ? "On" : "Off"}</span>
    </label>
  );
}

/** On or off. `children` stand at the right: how it is going, or what it needs first. */
export function SwitchSetting({ label, help, note, children, ...control }: { label: string; help?: ReactNode; note?: ReactNode; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean; children?: ReactNode }) {
  const id = useId();
  return (
    <Setting helpId={`${id}-help`} label={label} help={help} note={note} side={children}>
      <Light label={label} describedBy={saidOf(id, help, note)} {...control} />
    </Setting>
  );
}

/** A state that you don't switch here: show its state alongside the text. */
export function Lamp({ on, children }: { on?: boolean; children: ReactNode }) {
  return <span className={cn("state-lamp", on && "on")}>{children}</span>;
}
