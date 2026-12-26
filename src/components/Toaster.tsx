import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { dismissToast, getToasts, subscribe } from "../lib/toast";
import { Mark, type Tone } from "./ui";

const TONE: Record<string, Tone | undefined> = { error: "bad", success: "ok" };

/** Short messages, at the top over the words about the day. They stand outside the page, so a dialog doesn't cover or block them. */
export function Toaster() {
  const toasts = useSyncExternalStore(subscribe, getToasts, getToasts);
  return createPortal(
    <div className="messages" data-messages="true" aria-live="polite">
      {toasts.map((t) => {
        const tone = TONE[t.kind];
        const body = <>{tone && <Mark tone={tone} />}<span className="min-w-0">{t.msg}</span></>;
        return t.onClick ? (
          <button
            key={t.id}
            type="button"
            className="floating"
            onClick={() => {
              t.onClick!();
              dismissToast(t.id);
            }}
          >
            {body}
          </button>
        ) : (
          <div key={t.id} role={t.kind === "error" ? "alert" : undefined} className="floating">{body}</div>
        );
      })}
    </div>,
    document.body
  );
}
