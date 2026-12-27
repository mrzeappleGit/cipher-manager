// The CipherScribe status nib: a small always-on-top plate that docks to the
// focused field. Its own Tauri window (label "nib"), non-activating, so
// clicking it never steals focus from whatever's being edited.

import { Check, PenLine } from "lucide-react";
import { useRef } from "react";
import { api, isTauri } from "../api";
import { Mark, Spinner } from "../components/ui";
import { type NibStatus, useNibState, useTransparentBody } from "../lib/scribe";

const NAME: Record<NibStatus, string> = {
  idle: "CipherScribe",
  checking: "CipherScribe: checking",
  clean: "CipherScribe: no suggestions",
  issues: "CipherScribe: suggestions",
  error: "CipherScribe: can't reach the checking server",
};

export default function ScribeNib() {
  useTransparentBody();
  const { status, count } = useNibState();
  const dragged = useRef(false);

  const badge = status === "issues" && count > 0;
  const name = badge ? `CipherScribe: ${count} suggestion${count === 1 ? "" : "s"}` : NAME[status];

  return (
    // Every pixel of this window intercepts clicks, so keep it one glyph wide.
    // Keep NIB_SIZE (src-tauri/src/scribe/mod.rs) matched to that glyph + border.
    <button
      type="button"
      aria-label={name}
      onMouseDown={(e) => {
        dragged.current = e.button === 0 && e.altKey;
        if (!dragged.current) return;
        e.preventDefault();
        void api.scribeMoveNib().catch((err) => { if (isTauri()) console.error(err); });
      }}
      onClick={(e) => {
        const skip = e.altKey || (dragged.current && e.detail > 0);
        dragged.current = false;
        if (skip) return;
        void api.scribeTogglePanel().catch((err) => { if (isTauri()) console.error(err); });
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        void api.scribeHideTemporarily().catch((err) => { if (isTauri()) console.error(err); });
      }}
      title={`${name}. Alt-drag to move. Right-click to hide for 15 minutes.`}
      className="grid h-screen w-screen place-items-center overflow-hidden rounded-lg border border-outline-2 bg-surface-1 text-muted -outline-offset-2 hover:bg-surface-2"
    >
      {badge ? (
        <span className="pt-px font-semibold leading-none text-cyan">{count > 9 ? "9+" : count}</span>
      ) : status === "checking" ? (
        <Spinner className="size-3.5" />
      ) : status === "clean" ? (
        <Check className="size-3.5 stroke-[2.5] text-good" />
      ) : status === "error" ? (
        <Mark tone="bad" />
      ) : (
        <PenLine className="size-3" />
      )}
    </button>
  );
}
