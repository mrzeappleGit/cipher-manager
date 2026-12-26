import { useEffect, useRef, useState } from "react";
import type { DataMode } from "../lib/connection";
import { Button, Status, type Tone } from "./ui";

const SOURCE: Record<DataMode, string> = {
  checking: "Checking the source…",
  tauri: "Desktop",
  web: "Local server",
  snapshot: "Saved snapshot",
  mock: "Sample data",
  offline: "Offline",
  auth: "Pairing required",
};
const MORE: Partial<Record<DataMode, string>> = { offline: ", can't reach the local server", auth: ", pair this device again" };

/** Where the data comes from. A lost connection says so and can be tried again. `short` is for the foot of a phone. */
export function ConnectionStatus({ mode, onRetry, short }: { mode: DataMode; onRetry: () => void; short?: boolean }) {
  const [asked, setAsked] = useState(false);
  const known = useRef(mode);
  if (mode !== "checking") known.current = mode;
  useEffect(() => { if (mode !== "checking") setAsked(false); }, [mode]);
  // While the connection is lost, everything that needs it checks again. Only the check you asked for is worth a word.
  const shown = asked ? mode : known.current;
  const problem = shown === "offline" || shown === "auth";
  return (
    <span className="flex items-center gap-3">
      <span role="status">
        <Status tone={shown === "offline" ? "bad" : shown === "auth" ? "warn" : undefined} className={problem ? undefined : "!text-inherit"}>{SOURCE[shown]}{!short && MORE[shown]}</Status>
      </span>
      {/* It stays while it checks, or the focus would go with it. */}
      {(problem || (asked && shown === "checking")) && (
        <Button size="sm" disabled={!problem} aria-label="Try again: connection" onClick={() => { setAsked(true); onRetry(); }}>Try again</Button>
      )}
    </span>
  );
}

export type SourceState = "failed" | "missing" | "loading" | "timeout";
export type SearchSource = { id: string; label: string; state: SourceState };

const STATE: Record<SourceState, { text: string; tone?: Tone }> = {
  failed: { text: "couldn't search", tone: "bad" },
  timeout: { text: "timed out", tone: "warn" },
  missing: { text: "not set up" },
  loading: { text: "searching…" },
};
const retryable = (s: SearchSource) => s.state === "failed" || s.state === "timeout";

/** Which places a search could not look in, each with its own second try. While all is well it only speaks to screen readers. */
export function SearchHealth({ sources, onRetry, onRetryAll, className }: { sources: SearchSource[]; onRetry: (id: string) => void; onRetryAll: () => void; className?: string }) {
  if (!sources.length) return null;
  const count = (states: SourceState[]) => sources.filter((s) => states.includes(s.state)).length;
  const failed = count(["failed", "timeout"]), loading = count(["loading"]), missing = count(["missing"]);
  const summary = [
    failed && `${failed} ${failed === 1 ? "source" : "sources"} unavailable`,
    loading && `${loading} still searching`,
    missing && `${missing} not set up`,
  ].filter(Boolean).join(", ");
  return (
    <section aria-label="Search sources" aria-busy={loading > 0}>
      <p role="status" className="sr-only">{summary}</p>
      {failed + missing > 0 && (
        <div className={className}>
          <ul aria-label="Source status" className="flex flex-wrap items-center gap-x-7 gap-y-1">
            {sources.map((s) => (
              <li key={s.id} className="flex min-w-0 items-center gap-2.5">
                <Status tone={STATE[s.state].tone}>{s.label}: {STATE[s.state].text}</Status>
                {retryable(s) && <button type="button" className="link" aria-label={`Try again: ${s.label}`} onClick={() => onRetry(s.id)}>Try again</button>}
              </li>
            ))}
          </ul>
          {failed > 1 && <button type="button" className="link mt-1.5" onClick={onRetryAll}>Try all {failed} again</button>}
        </div>
      )}
    </section>
  );
}
