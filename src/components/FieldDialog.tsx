// The dialog behind the one field, "Ask Cipher or jump to anything": the conversation with Cipher, everything you can jump to,
// and the ready questions about your own work. It opens from the head (Layout.tsx) and with Ctrl+K.

import { ChevronDown } from "lucide-react";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { isSnapshot } from "../api";
import { isContinuityDesktop, useContinuity } from "../lib/continuity/client";
import { ConversationReady } from "../lib/conversationStatus";
import { closeField, hasOwnConversation, isQuestion, toggleField, useFieldOpen } from "../lib/field";
import { isPhone, useWindowSize } from "../lib/frame";
import { newChat, useShell } from "../lib/shell";
import { canAnswer, useWork, WorkHistory } from "./continuity/Work";
import { MAX, QUICK, WorkAnswerView } from "./continuity/WorkQuestions";
import { JumpList, useJump } from "./JumpList";
import { MicButton } from "./MicButton";
import { ResultTrail } from "./ResultTrail";
import { ShellThread, tell } from "./ShellThread";
import { Button, cn, Notice, Overlay, Press, Spinner, Switch, TryAgain } from "./ui";

export function FieldDialog() {
  const open = useFieldOpen();
  // Both last as long as the app runs. Nothing of it is stored.
  const [text, setText] = useState("");
  const [local, setLocal] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      if (!e.repeat) toggleField();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const hear = useCallback((words: string) => setText((t) => [t.trim(), words].filter(Boolean).join(" ")), []);
  return open ? <Session text={text} onText={setText} onHear={hear} local={local} onLocal={setLocal} /> : null;
}

function Session({ text, onText, onHear, local, onLocal }: { text: string; onText: (text: string) => void; onHear: (words: string) => void; local: boolean; onLocal: (on: boolean) => void }) {
  const { pathname } = useLocation();
  const phone = isPhone(useWindowSize());
  const desktop = isContinuityDesktop();
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);

  // The conversation, or an answer about my work. A page that is the conversation already has no second one beside it, until an answer needs the room.
  const [own] = useState(() => hasOwnConversation(pathname));
  const [asked, setAsked] = useState(false);
  const [aside, setAside] = useState(false);
  // Below an answer from this PC the next question stays here too, until the way back to the conversation is taken.
  const onPc = local || aside;
  const { messages, busy } = useShell();
  const ready = useContext(ConversationReady);
  const history = useContinuity();
  const work = useWork(desktop && canAnswer(history) ? history : null);
  const long = onPc && text.trim().length > MAX;
  const free = onPc ? canAnswer(history) && !work.pending && !long : ready && !busy && !isSnapshot();

  // What is chosen in the list, and with it what Enter does.
  const { items, loading, failed } = useJump(text, onPc);
  const [chosen, choose] = useState<string>();
  const question = isQuestion(text);
  const found = items.findIndex((item) => item.key === chosen);
  // The first match is pinned: a late project can land above it, and Enter must still run what the user saw.
  // An empty field and a question choose nothing by themselves, but a sum is a sum.
  // Whoever writes a name in full means it, however many words it has.
  const named = items.findIndex((item) => item.label.toLowerCase() === text.trim().toLowerCase());
  const active = found >= 0 || !text.trim() ? found : named >= 0 ? named : !question || items[0]?.key === "calc" ? Math.min(0, items.length - 1) : -1;
  const item = items[active];
  useLayoutEffect(() => {
    if (item?.key !== chosen) choose(item?.key);
  }, [item?.key, chosen]);
  const waiting = loading && !items.length && !question;
  const does = item ? `Enter ${item.does ?? `opens ${item.label}`}`
    : !text.trim() ? ""
    : waiting ? "Searching…"
    : free ? (onPc ? "Enter asks on this PC" : "Enter asks Cipher")
    : isSnapshot() ? "This snapshot is read-only"
    : long ? `Too long to ask on this PC, ${MAX} characters at most`
    : onPc ? (work.pending ? "Still answering" : "Private history can't answer now")
    : ready ? "Cipher is still working" : "The conversation is still loading";

  // On a touch screen the field would bring up the keyboard, over half the conversation.
  const [touch] = useState(() => matchMedia("(pointer: coarse)").matches);
  useLayoutEffect(() => {
    // A name left from last time is typed over, a question is gone on with.
    if (question) field.current!.setSelectionRange(text.length, text.length);
    else if (!touch) field.current!.select();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A phone's keyboard lies over the page and doesn't make it smaller: the dialog ends where the keyboard begins.
  useLayoutEffect(() => {
    const view = window.visualViewport;
    const box = field.current!.closest<HTMLElement>(".overlay")!;
    if (!phone || !view) return;
    const fit = () => Object.assign(box.style, { top: `${view.offsetTop}px`, height: `${view.height}px` });
    fit();
    view.addEventListener("resize", fit);
    view.addEventListener("scroll", fit);
    return () => {
      view.removeEventListener("resize", fit);
      view.removeEventListener("scroll", fit);
      Object.assign(box.style, { top: "", height: "" });
    };
  }, [phone]);

  function run(i: number) {
    if (!items[i]) return;
    onText("");
    closeField();
    if (items[i].run() === false) onText(text);
  }
  /** Ready questions are always answered on this PC, typed ones while the switch is on. */
  function askWork(q: string) {
    setAside(true);
    setAsked(true);
    work.onAsk(q);
  }
  function ask(q: string, spoken = false) {
    if (!q.trim() || !free) return;
    onText("");
    if (onPc) return askWork(q.trim());
    setAsked(true);
    // On its own page the conversation is right behind the dialog. A mission shows it only on one of its tabs, so there the dialog does.
    if (pathname === "/chat") closeField();
    void tell(q, spoken);
  }
  // The microphone keeps the function it began with, and its words take a while. They go where the switch points by then,
  // and wait in the field, behind what is there, if there is something, nothing can be asked or the dialog is closed.
  const hear = useRef(onHear);
  useLayoutEffect(() => {
    if (free && !text.trim()) hear.current = (q) => ask(q, true);
    return () => { hear.current = onHear; };
  });

  function onKeyDown(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing || e.altKey) return;
    const { selectionStart, selectionEnd, offsetHeight } = e.currentTarget;
    const plain = !e.shiftKey && !e.ctrlKey && !e.metaKey;
    if (e.key === "Enter" && !e.shiftKey) {
      if (e.repeat) { /* held down: it has done its work */ }
      else if (!plain) ask(text);
      else if (item) run(active);
      else if (!waiting) ask(text);
    } else if (!plain) return;
    // In a text of several lines the arrows belong to the text, and Home and End until they have nowhere to go.
    else if (e.key === "ArrowDown" && offsetHeight < 60) choose(items[Math.min(items.length - 1, active + 1)]?.key);
    else if (e.key === "ArrowUp" && offsetHeight < 60) choose(items[active - 1]?.key);
    else if (e.key === "Home" && !selectionStart && !selectionEnd) choose(items[0]?.key);
    else if (e.key === "End" && selectionStart === text.length) choose(items.at(-1)?.key);
    else return;
    e.preventDefault();
  }

  const talk = (!own || asked) && (!phone || !text.trim()) && (
    <section key={onPc ? `work ${work.question}` : "chat"} className="talk overflow-y-auto" aria-label={onPc ? "Ask about my work" : "Cipher"}>
      {!onPc ? <div><ShellThread /></div> : (
        <div className="answer">
          {work.question && <p className="asked selectable"><span className="sr-only">You: </span>{work.question}</p>}
          <WorkHistory>
            {() => <>
              {!work.question && <p>Cipher answers from your work history on this PC now. Type a question, or take a ready one.</p>}
              {work.pending && <p className="flex items-center gap-2 py-5"><Spinner />Answering privately on this PC…</p>}
              {work.error && !work.pending && <Notice tone="bad">{work.error} <TryAgain onRetry={() => work.onAsk(work.question)} /></Notice>}
              {work.answer && <WorkAnswerView answer={work.answer} />}
            </>}
          </WorkHistory>
        </div>
      )}
    </section>
  );

  return (
    <Overlay label="Ask Cipher or jump to anything" onClose={closeField} className={cn("field-dialog", !talk && "alone")}>
      <div className="contents" onClick={(e) => {
        // A link leads to another page, and that page is under the dialog.
        if ((e.target as Element).closest('a[href^="#/"], a[href^="/"]')) closeField();
      }}>
        {phone && <header><h2>Cipher</h2><Button variant="ghost" onClick={closeField}>Close</Button></header>}
        {talk}
        {(!phone || !talk) && (
          <div className="beside">
            <section className="jump" aria-labelledby={`${id}-jump`}>
              <header>
                <h2 id={`${id}-jump`}>Jump to</h2>
                {!phone && <button type="button" title="Close (Esc)" onClick={closeField}>Esc closes</button>}
              </header>
              {!text.trim() && <p className="about">Type to find a page, project, program or file, or type a sum.</p>}
              {!items.length && <p className="about" aria-hidden="true">{waiting ? "Searching…" : failed ? "Nothing found, but some places couldn't be searched." : question ? "No matches." : `No matches for “${text.trim()}”`}</p>}
              <JumpList id={`${id}-list`} items={items} active={active} loading={loading} query={text.trim()} onActive={(i) => choose(items[i]?.key)} onLeave={() => (question || !text.trim()) && choose(undefined)} onRun={run} />
            </section>
            {desktop && !phone && (
              <section className="my-work" aria-labelledby={`${id}-work`}>
                <h2 id={`${id}-work`}><Link className="row-link" to="/chat/work" title="Open as a page">Ask about my work</Link></h2>
                <p className="about">
                  Always on this PC, for{" "}
                  <span className="scope">
                    <select aria-label="Project" value={work.project} onChange={(e) => { setAside(false); work.onProject(e.target.value); }}>
                      <option value="">all projects</option>
                      {work.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                    <ChevronDown />
                  </span>
                </p>
                <ul>
                  {QUICK.map((q) => (
                    <li key={q}><Press type="button" className="row" disabled={work.pending} aria-pressed={onPc && q === work.question} onClick={() => askWork(q)}>{q}</Press></li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
        <div className="job-cards"><ResultTrail /></div>
        <div className="ask-foot">
          <div className="ask-line">
            <textarea
              ref={field}
              rows={1}
              autoFocus={!touch}
              data-ask
              placeholder={phone ? "Ask or jump to anything" : "Ask Cipher or jump to anything"}
              aria-label="Ask Cipher or jump to anything"
              aria-autocomplete="list"
              aria-controls={`${id}-list`}
              aria-activedescendant={item && `${id}-list-${active}`}
              aria-describedby={`${id}-does`}
              autoComplete="off"
              spellCheck={question}
              maxLength={onPc ? MAX : undefined}
              enterKeyHint={item ? "go" : "send"}
              value={text}
              onChange={(e) => { onText(e.target.value); choose(undefined); }}
              onKeyDown={onKeyDown}
            />
            {!phone && <span id={`${id}-does`} className="does" title={does}>{does}</span>}
            {/* Speech becomes text at a provider, so there is no microphone while everything stays on this PC. */}
            {!onPc && !isSnapshot() && <MicButton onText={(t) => hear.current(t)} />}
            <Button className={cn(text.trim() && !item && !waiting && free && "next")} title={onPc ? "Ask on this PC (Ctrl+Enter)" : "Ask Cipher (Ctrl+Enter)"} aria-keyshortcuts="Control+Enter" disabled={!free} onClick={() => { ask(text); if (!touch) field.current!.focus(); }}>
              {phone ? "Ask" : "Ask Cipher"}
            </Button>
          </div>
          {/* Always there, so that their words are read out. */}
          <p role="status" className="sr-only">{text.trim() && !items.length && (waiting ? "Searching…" : `No matches${failed ? ", but some places couldn't be searched" : ""}. ${does}.`)}</p>
          <p role="status" className="sr-only">{onPc && (work.pending ? "Answering privately on this PC…" : work.answer && `${work.answer.heading}. ${work.answer.summary}`)}</p>
          <div className="ask-below">
            {phone && <span id={`${id}-does`} className="does">{does}</span>}
            {desktop && !phone && <>
              <Switch label="Only on this PC" describedBy={`${id}-only`} checked={local} onChange={(on) => { onLocal(on); setAside(false); }} />
              <p id={`${id}-only`}>When on, Cipher uses local work history. No chat provider sees your question, and past questions aren't stored.</p>
            </>}
            {(!own || (aside && !local)) && <span className="links">
              {!onPc ? <>
                <Link className="link" to="/chat">Open as a page</Link>
                {messages.length > 0 && <Press type="button" className="link" disabled={busy} onClick={() => { newChat(); if (!touch) field.current!.focus(); }}>New chat</Press>}
              </> : !local && <button type="button" className="link" onClick={() => { setAside(false); field.current!.focus(); }}>Back to the conversation</button>}
            </span>}
          </div>
        </div>
      </div>
    </Overlay>
  );
}
