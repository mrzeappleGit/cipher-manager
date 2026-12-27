// The CipherScribe suggestions panel: every issue in the focused field. Its
// own Tauri window (label "panel"), non-activating: clicking a suggestion
// applies it IN PLACE while the target app keeps focus. Rust owns the session;
// every action below round-trips `gen` so a click rendered against stale state
// is refused (Task 5).

import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronDown, X } from "lucide-react";
import { useRef, useState } from "react";
import { api } from "../api";
import { Button, IconButton, Menu, Notice, Spinner, Status } from "../components/ui";
import {
  isUnambiguous,
  REWRITE_STYLES,
  requestScribePreference,
  turnOffForApp,
  useScribeActionState,
  useNibState,
  usePanelData,
  useTransparentBody,
} from "../lib/scribe";
import { scribeRule, scribeWord, type ScribeCheckLevel } from "../lib/settings";

export default function ScribePanel() {
  useTransparentBody();
  const { gen, exe, text, issues, checkLevel = "all" } = usePanelData();
  const actions = useScribeActionState();
  const preview = actions.preview;
  // The panel's own status line (finding 3): with `scribeNib` off there is no
  // nib window for `nib_state` to reach, so this window has to render it
  // itself too — otherwise a check in flight or a backend error is invisible
  // (the panel would show the empty-session "looks good" message instead).
  const { status } = useNibState();
  const [showMove, setShowMove] = useState(false);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const actionKey = `${gen}:${preview?.id ?? 0}`;
  const currentAction = useRef(actionKey);
  currentAction.current = actionKey;

  const app = exe || "this app";
  const fixableCount = issues.filter(isUnambiguous).length;
  const failure = actions.error || (error?.key === actionKey && error.message);
  const busy = preview ? preview.rewritten === null : status === "checking";

  const fire = (p: Promise<void>) => {
    setError(null);
    void p.catch((e) => {
      if (currentAction.current === actionKey) setError({ key: actionKey, message: e instanceof Error ? e.message : String(e) });
    });
  };

  const apply = (index: number, replacementIndex: number) => {
    const replacement = issues[index]?.replacements[replacementIndex];
    if (replacement === undefined) return;
    fire(api.scribeApplyIssue(gen, index, replacement));
  };
  const dismiss = (index: number) => fire(api.scribeDismissIssue(gen, index));
  const turnOff = () => {
    turnOffForApp(exe);
    fire(api.scribeHidePanel());
  };
  const close = () => fire(api.scribeHidePanel());

  const title =
    preview ? `${REWRITE_STYLES.find((s) => s.value === preview.style)?.label || preview.style} rewrite preview` : status === "checking"
      ? "Checking…"
      : status === "error"
      ? "Can't check right now"
      : issues.length > 0
      ? `${issues.length} suggestion${issues.length === 1 ? "" : "s"}`
      : status === "clean"
      ? "No suggestions"
      : "Waiting for a check";

  return (
    // index.css gives every window this narrow its touch sizes, but this one is 320 by 220 and used with a mouse.
    <div className="journal-paper flex h-screen w-screen flex-col rounded-lg border-[1.5px] border-outline-2 bg-surface-1 [&_.btn]:min-h-7 [&_.btn-icon]:w-7 [&_.btn-icon]:-outline-offset-2 [&_.field]:min-h-7 [&_.link]:-my-1 [&_.link]:py-1 [&_.menu]:max-h-[90vh] [&_.menu]:max-w-66 [&_.menu]:wrap-anywhere [&_.menu>button]:min-h-7 [&_.menu>button]:py-0">
      <header className="flex flex-none items-center gap-1 py-1 pl-3 pr-2.5">
        <h1 className="mr-auto flex items-center gap-2">
          {busy && <Spinner className="size-3.5 text-muted" />}
          {title}
        </h1>
        {!preview && actions.canUndo && <button type="button" aria-label="Undo last Scribe change" onClick={() => fire(api.scribeUndo())} className="link mr-1.5">Undo</button>}
        {!preview && (
          <Menu title={`More for ${app}`}>
            <select aria-label={`Checking level for ${app}`} value={checkLevel} disabled={!exe} onChange={(e) => requestScribePreference({ kind: "level", exe, level: e.target.value as ScribeCheckLevel })} className="field mb-1">
              <option value="all">Spelling, grammar and style</option>
              <option value="grammar">Spelling and grammar</option>
              <option value="spelling">Spelling only</option>
            </select>
            <button type="button" title="Move the indicator" aria-expanded={showMove} aria-controls="nib-move-controls" onClick={() => setShowMove((v) => !v)}>Move</button>
            <button type="button" title="Hide the indicator for 15 minutes; checking continues" onClick={() => fire(api.scribeHideTemporarily())}>Hide 15 min</button>
            <button type="button" onClick={turnOff}>Turn off for {app}</button>
          </Menu>
        )}
        {/* Close without changing checking preferences. */}
        <IconButton title="Close" aria-label="Close suggestions" onClick={close}>
          <X />
        </IconButton>
      </header>

      {failure && <Notice tone="bad" className="mb-1 max-h-12 flex-none overflow-y-auto px-3">{failure}</Notice>}

      <div className="min-h-0 flex-1 scroll-py-2 overflow-y-auto pb-1 pl-3 [scrollbar-gutter:stable]">
        {preview ? (
          <>
            {preview.rewritten === null ? <p role="status" className="mb-2.5 text-muted">Generating preview…</p> : <p className="mb-2.5 whitespace-pre-wrap pr-1.5 wrap-anywhere">{preview.rewritten}</p>}
            <h2 className="text-xs font-medium text-muted">Original in {preview.exe || "this app"}</h2>
            <p className="whitespace-pre-wrap pr-1.5 text-muted wrap-anywhere">{preview.original}</p>
          </>
        ) : issues.length === 0 ? (
          status === "error" ? (
            <Status tone="bad">Couldn't reach the checking server. Check its endpoint and token in Settings.</Status>
          ) : status === "clean" ? (
            <Status tone="ok">Your writing looks good.</Status>
          ) : (
            status !== "checking" && <p className="text-muted">Pause typing to check, or press Ctrl+Alt+G.</p>
          )
        ) : (
          issues.map((issue, i) => {
            const word = text.substring(issue.offset, issue.offset + issue.length);
            const primary = issue.replacements[0];
            const reason = <span className="text-muted">{issue.message}</span>;
            return (
              <div key={`${issue.offset}-${issue.length}-${i}`} className="mb-2.5">
                <div className="flex items-start gap-1">
                  {primary !== undefined ? (
                    <button type="button" aria-labelledby={`kind-${i} fix-${i}`} title={`Replace “${word}” with “${primary}”`} onClick={() => apply(i, 0)} className="row mr-0 min-h-0 w-auto min-w-0 flex-1 flex-col items-start gap-0">
                      <span id={`fix-${i}`} className="wrap-anywhere"><s className="text-muted">{word}</s> <b className="text-cyan">{primary}</b></span>
                      {reason}
                    </button>
                  ) : (
                    <div className="flex min-w-0 flex-1 flex-col py-1">
                      {word && <b className="wrap-anywhere">{word}</b>}
                      {reason}
                    </div>
                  )}
                  <IconButton title="Dismiss" aria-label={`Dismiss: ${issue.message}`} onClick={() => dismiss(i)}>
                    <X />
                  </IconButton>
                </div>
                {issue.replacements.length > 1 && (
                  <div className="mb-1 flex flex-wrap items-center gap-1.5 text-muted">
                    or
                    {issue.replacements.slice(1).map((r, ri) => (
                      <Button key={`${ri}-${r}`} size="sm" title={r} onClick={() => apply(i, ri + 1)} className="whitespace-normal text-left">{r}</Button>
                    ))}
                  </div>
                )}
                <div className="flex flex-wrap items-baseline gap-x-3 pr-1.5 text-xs">
                  <span id={`kind-${i}`} className="mr-auto flex gap-1.5 text-muted">
                    <span>{issue.kind === "style" ? "Clarity" : "Correctness"}</span>
                    <span>{issue.kind[0].toUpperCase() + issue.kind.slice(1)}</span>
                  </span>
                  {issue.kind === "spelling" && scribeWord(word) && <button type="button" aria-label={`Add word: ${word}`} onClick={() => { requestScribePreference({ kind: "dictionary", value: word }); dismiss(i); }} className="link whitespace-nowrap">Add word</button>}
                  {scribeRule(issue.ruleId) && <button type="button" aria-label={`Ignore rule: ${issue.ruleId}`} title={`Stop suggesting ${issue.ruleId}`} onClick={() => { requestScribePreference({ kind: "rule", value: issue.ruleId }); dismiss(i); }} className="link whitespace-nowrap">Ignore rule</button>}
                </div>
              </div>
            );
          })
        )}
      </div>

      {preview ? (
        <footer className="flex flex-none justify-end gap-1.5 border-t border-outline px-2.5 py-1">
          <Button variant="ghost" size="sm" aria-label="Cancel rewrite" onClick={() => fire(api.scribeCancelRewrite(preview.id))}>Cancel</Button>
          <Button size="sm" aria-label="Copy rewrite" disabled={preview.rewritten === null} onClick={() => fire(api.scribeCopyRewrite(preview.id))}>Copy</Button>
          <Button variant="primary" size="sm" aria-label="Apply rewrite" disabled={preview.rewritten === null} onClick={() => fire(api.scribeAcceptRewrite(preview.id))}>Apply</Button>
        </footer>
      ) : showMove ? (
        <footer id="nib-move-controls" className="flex-none border-t border-outline py-1 pl-3 pr-2.5">
          <p className="text-xs text-muted">Alt-drag the indicator; position is saved per app.</p>
          <div className="-ml-2 flex items-center">
            <IconButton title="Move left" onClick={() => fire(api.scribeMoveNib(-10, 0))}><ArrowLeft /></IconButton>
            <IconButton title="Move up" onClick={() => fire(api.scribeMoveNib(0, -10))}><ArrowUp /></IconButton>
            <IconButton title="Move down" onClick={() => fire(api.scribeMoveNib(0, 10))}><ArrowDown /></IconButton>
            <IconButton title="Move right" onClick={() => fire(api.scribeMoveNib(10, 0))}><ArrowRight /></IconButton>
            <button type="button" className="link ml-2 mr-auto" onClick={() => fire(api.scribeResetNibPosition())}>Reset position</button>
            <Button size="sm" onClick={() => setShowMove(false)}>Done</Button>
          </div>
        </footer>
      ) : (
        <footer className="flex flex-none justify-between border-t border-outline py-1 pl-3 pr-2.5">
          {/* Rewrite acts on the whole field through UI Automation, not on
              the issue list, so it stays available even with nothing flagged:
              "clean" text is exactly when you want to restyle it. The backend
              opens a preview; the field changes only after Apply. */}
          <Menu title="Preview a rewrite of the whole field" label={<>Rewrite <ChevronDown /></>}>
            {REWRITE_STYLES.map((s) => (
              <button key={s.value} type="button" onClick={() => fire(api.scribeRewrite(s.value))}>{s.label}</button>
            ))}
          </Menu>
          {fixableCount > 1 && <Button variant="primary" size="sm" onClick={() => fire(api.scribeApplyAll(gen))}>Fix all ({fixableCount})</Button>}
        </footer>
      )}
    </div>
  );
}
