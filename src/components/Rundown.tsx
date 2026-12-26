import { useEffect, useState } from "react";
import { api } from "../api";
import { isProviderReady, rundown as aiRundown } from "../lib/ai";
import { buildInsights } from "../lib/insights";
import { notifyDesktop } from "../lib/notify";
import {
  buildContext,
  closeRundown,
  deterministicRundown,
  useRundownOpen,
} from "../lib/rundown";
import { getSettings } from "../lib/settings";
import { speak, stopSpeaking } from "../lib/speech";
import { Markdown } from "./Markdown";
import { SpeakButton } from "./SpeakButton";
import { ErrorState, Loading, Modal } from "./ui";

interface State {
  loading: boolean;
  text: string;
  error: string | null;
}

export function Rundown() {
  const open = useRundownOpen();
  const [state, setState] = useState<State>({ loading: false, text: "", error: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open) {
      stopSpeaking();
      setState({ loading: false, text: "", error: null });
      return;
    }
    let alive = true;
    setState({ loading: true, text: "", error: null });
    (async () => {
      try {
        const [usage, recent, projects] = await Promise.all([
          api.getUsageStats(),
          api.getRecentSessions(8),
          api.listProjects(),
        ]);
        const insights = buildInsights(usage, projects);
        let text: string;
        if (isProviderReady(getSettings())) {
          try {
            text = await aiRundown(buildContext(usage, recent, insights));
          } catch {
            text = deterministicRundown(usage, recent, insights);
          }
        } else {
          text = deterministicRundown(usage, recent, insights);
        }
        if (!alive) return;
        setState({ loading: false, text, error: null });
        speak("rundown", text);
        if (getSettings().notifications && document.hidden) {
          notifyDesktop("Rundown ready", text.slice(0, 140));
        }
      } catch (e) {
        if (alive) {
          setState({ loading: false, text: "", error: String((e as { message?: string })?.message ?? e) });
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [open, attempt]);

  const close = () => {
    stopSpeaking();
    closeRundown();
  };

  return (
    <Modal open={open} title="The rundown" onClose={close}>
      {state.loading ? (
        <Loading label="Compiling your rundown…" />
      ) : state.error ? (
        <ErrorState message={state.error} onRetry={() => setAttempt((n) => n + 1)} />
      ) : (
        state.text && (
          <div className="flex items-start gap-3">
            <Markdown text={state.text} className="min-w-0 flex-1" />
            {/* As high as the first line, so the button sits level with it at any size. */}
            <div className="-mr-1.5 flex h-[1lh] items-center"><SpeakButton id="rundown" text={state.text} /></div>
          </div>
        )
      )}
    </Modal>
  );
}
