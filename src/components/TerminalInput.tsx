import { ArrowDown, ArrowUp } from "lucide-react";
import { useId, useRef, type ReactNode } from "react";
import { Button, cn, Notice, Status } from "./ui";

/** Quick keys for sequences soft keyboards (and muscle memory) can't type. */
export const QUICK_KEYS: ReadonlyArray<{ label: ReactNode; name: string; sequence: string }> = [
  { label: "Esc", name: "Escape", sequence: "\x1b" },
  { label: "Ctrl+C", name: "Control C", sequence: "\x03" },
  { label: "Tab", name: "Tab", sequence: "\t" },
  { label: <ArrowUp />, name: "Up arrow", sequence: "\x1b[A" },
  { label: <ArrowDown />, name: "Down arrow", sequence: "\x1b[B" },
  { label: "Enter", name: "Enter", sequence: "\r" },
];

export type TerminalInputProps = {
  line: string;
  pending: boolean;
  paused: "line" | "keys" | null;
  blocked: "exited" | "offline" | "acting" | null;
  onLine: (value: string) => void;
  onSubmit: () => void;
  onRetry: () => void;
  onResume: () => void;
  onKey: (sequence: string) => void;
};

const PAUSED_TEXT = {
  line: {
    title: "Couldn't confirm that your last line arrived.",
    body: "Check the terminal before you go on: it may be there already. Anything typed after it was dropped, and nothing is sent again by itself.",
  },
  keys: {
    title: "Couldn't confirm that your last keys arrived.",
    body: "Check the terminal before you go on: some may be there already. Anything typed after them was dropped, and nothing is sent again by itself.",
  },
} as const;

/** Controlled phone-friendly input for an agent terminal. Owns no state: the parent encodes and delivers.
 *  It stands at the foot of the terminal, in a dock that is `relative`. */
export function TerminalInput({ line, pending, paused, blocked, onLine, onSubmit, onRetry, onResume, onKey }: TerminalInputProps) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const canWrite = !pending && !paused && !blocked;
  const lasting = blocked === "acting" || blocked === "exited";
  const notes = [(blocked || pending) && `${id}-state`, paused && `${id}-paused`].filter(Boolean).join(" ");
  // Both buttons go away with the notice, and the focus must not go with them. On a phone it would bring up the keyboard.
  const answer = (go: () => void) => () => {
    if (!matchMedia("(pointer: coarse)").matches) field.current?.focus();
    go();
  };

  return (
    <div className="line-input">
      {paused && (
        <div id={`${id}-paused`} role="alert" className="w-full">
          <Notice tone="warn">
            <p className="text-text">{PAUSED_TEXT[paused].title}</p>
            <p className="max-w-[60ch]">{PAUSED_TEXT[paused].body}</p>
            <div className="mt-2.5 flex flex-wrap gap-2.5">
              {paused === "line" && <Button disabled={!!blocked || pending} onClick={answer(onRetry)}>Send the line again</Button>}
              <Button disabled={!!blocked || pending} onClick={answer(onResume)}>Resume typing</Button>
            </div>
          </Notice>
        </div>
      )}
      {/* What soon passes lies over the end of the terminal, so nothing moves and the program isn't resized. */}
      <div id={`${id}-state`} role="status" className={lasting ? "w-full text-muted" : "soon"}>
        {blocked === "acting" ? (
          "Acting mode is off, so the terminal is read-only."
        ) : blocked === "exited" ? (
          "You can still copy your draft."
        ) : blocked === "offline" ? (
          <Status tone="warn" className="py-1 pl-3">Connection lost, reconnecting…{line && " Your draft is kept."}</Status>
        ) : pending && (
          // Most lines arrive at once: only the ones that don't need the words.
          <p className="py-1 pl-3 text-muted transition-opacity delay-500 duration-0 starting:opacity-0">Waiting for the terminal to accept your line…</p>
        )}
      </div>
      <div role="group" aria-label="Quick keys" className="keys">
        {QUICK_KEYS.map((k) => <Button key={k.name} className={k.name.endsWith("arrow") ? "btn-icon" : undefined} aria-label={k.name} disabled={!canWrite} onClick={() => onKey(k.sequence)}>{k.label}</Button>)}
      </div>
      {/* Soft keyboards don't play well with xterm, so there is a plain field too. */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (canWrite) onSubmit();
        }}
      >
        <div className={cn("field-box", blocked && "border-outline bg-transparent text-muted")}>
          <input
            ref={field}
            type="text"
            aria-label="Terminal line draft"
            aria-describedby={notes || undefined}
            value={line}
            onChange={(e) => onLine(e.target.value)}
            readOnly={pending || !!blocked}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            enterKeyHint="send"
            placeholder="Type a line and send it"
          />
          <kbd title="F6 leads here from the terminal" className="self-center pr-3.5 max-md:hidden">F6</kbd>
        </div>
        <Button type="submit" disabled={!canWrite}>Send</Button>
      </form>
    </div>
  );
}
