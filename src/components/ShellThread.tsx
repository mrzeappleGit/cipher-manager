// The conversation with Cipher: on its own page, in a mission and in the dialog of the one field. All state lives in lib/shell.ts, the look in field.css.

import { ArrowRight } from "lucide-react";
import { memo, useContext, useLayoutEffect, useRef, useState, type ChangeEvent } from "react";
import { ConversationReady } from "../lib/conversationStatus";
import { isSnapshot } from "../api";
import { openJobs } from "../lib/jobs";
import {
  approve,
  deny,
  retry,
  send,
  textOf,
  useShell,
  type Block,
  type Pending,
  type ShellMsg,
} from "../lib/shell";
import { speak } from "../lib/speech";
import { Markdown } from "./Markdown";
import { MicButton } from "./MicButton";
import { Button, cn, ErrorState, Loading, Press, Spinner } from "./ui";

const STARTERS = ["Give me the rundown", "What's next today?", "Start recording", "What did I work on yesterday?"];

const visible = (m: ShellMsg) =>
  !!m.meta?.job || m.content.some((b) => b.type === "text" || b.type === "tool_use" || b.type === "server_tool_use");

const words = (name: string) => name.replace(/_/g, " ");

/** Sends it to Cipher. What was spoken is answered aloud. */
export async function tell(text: string, spoken = false) {
  const r = await send(text, { voice: spoken });
  if (spoken && r.text) void speak("assistant", r.text).catch(() => {});
}

/** A button that goes away hands the focus to the field it stands above. On a touch screen that would bring up the keyboard. */
const focusField = (from: Element) => {
  if (!matchMedia("(pointer: coarse)").matches) (from.closest("[role=dialog]") ?? document).querySelector<HTMLElement>("[data-ask]")?.focus();
};

/** A step Cipher took, in words: "search sessions: yesterday". */
function Step({ block }: { block: Block }) {
  const about = Object.values((block.input ?? {}) as Record<string, unknown>).find((v) => typeof v === "string");
  const text = words(String(block.name)) + (about ? `: ${about}` : "");
  return <p className="did" title={text}>{text}</p>;
}

function Message({ m }: { m: ShellMsg }) {
  const job = m.meta?.job;
  if (job) {
    return (
      <p className="job selectable">
        {textOf(m).replace(/^\[|\]$/g, "")} <button type="button" className="link" onClick={() => openJobs(job)}>Open in Jobs</button>
      </p>
    );
  }
  if (m.role === "user") {
    return (
      <div className="you">
        <span className="sr-only">You: </span>
        <p className={cn("selectable max-w-[60ch] whitespace-pre-wrap [overflow-wrap:anywhere]", textOf(m).length < 300 && "font-semibold")}>{textOf(m)}</p>
      </div>
    );
  }
  return (
    <div className="says">
      <span className="sr-only">Cipher: </span>
      {m.content.map((b, i) =>
        b.type === "text" ? <Markdown key={i} text={String(b.text)} /> : b.type === "tool_use" || b.type === "server_tool_use" ? <Step key={i} block={b} /> : null
      )}
    </div>
  );
}

function Approval({ pending }: { pending: Pending }) {
  async function decide(yes: boolean, from: Element) {
    focusField(from);
    const r = await (yes ? approve() : deny());
    if (pending.voice && r.text) void speak("assistant", r.text).catch(() => {});
  }
  return (
    <div className="wants">
      <p className={cn("selectable", pending.summary.length > 140 ? "longest" : pending.summary.length > 60 && "long")}>Want me to {pending.summary}?</p>
      <dl className="selectable">
        {Object.entries(pending.input).map(([name, value]) => [
          <dt key={name}>{words(name)}</dt>,
          <dd key={`${name}:`}>{typeof value === "string" ? value : JSON.stringify(value, null, 2)}</dd>,
        ])}
      </dl>
      <div>
        <Button variant="primary" onClick={(e) => void decide(true, e.currentTarget)}>Approve</Button>
        <Button onClick={(e) => void decide(false, e.currentTarget)}>Deny</Button>
      </div>
    </div>
  );
}

/** memo: the dialog draws itself again with every letter typed, and a long conversation would slow that down. */
export const ShellThread = memo(function ShellThread() {
  const ready = useContext(ConversationReady);
  const { messages, pending, busy, error } = useShell();
  const list = useRef<HTMLDivElement>(null);
  // Whatever came last stays in view. A long answer starts at the top, a short one ends at the bottom.
  useLayoutEffect(() => {
    const last = list.current?.lastElementChild;
    const box = last?.closest(".overflow-y-auto");
    if (last && box) box.scrollTop += last.getBoundingClientRect().top - box.getBoundingClientRect().top - 12;
  }, [ready, messages, pending, busy, error]);

  if (isSnapshot()) return <p className="text-muted">This is a read-only snapshot. Open the app to use Cipher.</p>;
  if (!ready) return <Loading label="Loading this conversation. An active request will finish before switching." />;
  if (messages.length === 0 && !busy) {
    return (
      <ul>
        {STARTERS.map((s) => (
          <li key={s}>
            <button type="button" className="row" onClick={(e) => { focusField(e.currentTarget); void send(s); }}>{s}</button>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div ref={list} role="log" className="thread">
      {messages.map((m, i) => visible(m) && <Message key={i} m={m} />)}
      {busy && <p className="flex items-center gap-2 py-5 text-muted"><Spinner />Working…</p>}
      {pending && !busy && <Approval pending={pending} />}
      {error && !busy && <ErrorState message={error} onRetry={() => void retry()} />}
    </div>
  );
});

/** `multiline` shows a text that arrives with several lines as such. */
export function ShellInput({ autoFocus = false, initialText = "", multiline = false }: { autoFocus?: boolean; initialText?: string; multiline?: boolean }) {
  const ready = useContext(ConversationReady);
  const [text, setText] = useState(initialText);
  const { messages, pending, busy, error } = useShell();
  const form = useRef<HTMLFormElement>(null);
  // In a mission the conversation grows down the page: whoever is writing keeps the field, and the last lines above it, in sight.
  useLayoutEffect(() => {
    if (form.current?.contains(document.activeElement)) form.current.scrollIntoView({ block: "nearest" });
  }, [messages, pending, busy, error]);
  function go(t: string, spoken = false) {
    if (!t.trim() || busy || !ready || isSnapshot()) return;
    setText("");
    void tell(t, spoken);
  }
  const field = {
    value: text,
    onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setText(e.target.value),
    autoFocus,
    "aria-label": "Message Cipher",
    "data-ask": true,
    disabled: !ready || isSnapshot(),
    // Not disabled while Cipher works: that would take the focus away.
    readOnly: busy,
  };
  return (
    <form
      ref={form}
      className="field-box min-h-11 scroll-mb-5"
      onSubmit={(e) => {
        e.preventDefault();
        go(text);
      }}
    >
      {multiline && text.includes("\n") ? <textarea rows={6} className="resize-y" {...field} /> : <input placeholder="Ask, or tell it what to do…" {...field} />}
      {ready && !isSnapshot() && <MicButton onText={(t) => go(t, true)} />}
      <Press type="submit" title="Send" aria-label="Send" disabled={busy || !ready || isSnapshot() || !text.trim()}>
        {busy ? <Spinner /> : <ArrowRight />}
      </Press>
    </form>
  );
}
