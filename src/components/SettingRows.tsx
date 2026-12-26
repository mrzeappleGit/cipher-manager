// What the settings are made of: a tower for each group. Its floors are the settings: the name at the left, in the wall
// what you set (a lit window is on), at the right how it is going and the buttons. The styles are in settings.css.

import { useId, type ComponentProps, type ReactNode } from "react";
import { cn } from "./ui";

const FACE = "var(--color-surface-1)";
const EDGE = { fill: "none", stroke: "var(--color-edge)", strokeWidth: 2 };
const TRIM = { fill: "none", stroke: "#1b1f2b", strokeWidth: 2 };

/** The top of a tower. Its two ends keep their shape, only the piece between them grows with the wall. */
function Roof() {
  return (
    <svg className="roof" aria-hidden="true">
      <rect x="99" y="76" height="28" fill={FACE} style={{ width: "calc(100% - 302px)" }} />
      <rect x="99" y="75" height="2" fill="var(--color-edge)" style={{ width: "calc(100% - 302px)" }} />
      <rect x="99" y="83" height="2" fill="#1b1f2b" style={{ width: "calc(100% - 302px)" }} />
      <path d="M0 104V94L18 76H100V104Z" fill={FACE} />
      <path d="M10 84H100" {...TRIM} />
      <path d="M1 104V94L18 76H100M66 76V0M56 12H76M59 22H73" {...EDGE} />
      <svg x="100%" className="overflow-visible">
        <path d="M-204 104V76H-144V60L-126 42H-42V76H0V104Z" fill={FACE} />
        <path d="M-204 84H0M-134 50H-42" {...TRIM} />
        <path d="M-204 76H-144V60L-126 42H-42V76H-1V104M-204 76V64H-174V76M-194 64V54" {...EDGE} />
      </svg>
    </svg>
  );
}

/** The top of a narrow tower, `tall` with room for words. */
function Head({ tall }: { tall?: boolean }) {
  const top = tall ? 1 : 58;
  const line = `M1 113V107L10 97V${top}H114L138 ${top + 24}V97L147 107V113`;
  return (
    <svg className="roof narrow" width="148" height="113" aria-hidden="true">
      <path d={line} fill={FACE} />
      <path d="M10 97H138" {...TRIM} />
      <path d={tall ? line : `${line}M36 58V28M28 36H44M31 44H41`} {...EDGE} />
    </svg>
  );
}

/**
 * One group. `wide` has room for fields in the wall, without it there are only switches. `control` is a switch for the group as a whole,
 * `sign` words on the head of a narrow tower. A group whose rows are not there yet has no tower: `bare`.
 */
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
          {wide ? <Roof /> : <Head tall={!!sign} />}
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

/** The switch: a window with two panes. Its label is stretched over the whole row, so a press on the name counts too. */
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

/** A state that you don't switch here: one window, lit while it is so. */
export function Lamp({ on, children }: { on?: boolean; children: ReactNode }) {
  return <span className={cn("state-lamp", on && "on")}>{children}</span>;
}
