import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { isProviderReady, suggestFocus } from "../lib/ai";
import { formatRelative } from "../lib/format";
import { openRundown } from "../lib/rundown";
import { useSettings } from "../lib/settings";
import { notify } from "../lib/toast";
import { useCachedAsync } from "../lib/useAsync";
import { Markdown } from "./Markdown";
import { Button, ErrorState, Loading, Section, Spinner } from "./ui";

/** Recent sessions with the way back to each, and on request what to look at next. */
export function Directives() {
  const { data, error, reload } = useCachedAsync("recentSessions:6", () => api.getRecentSessions(6));
  const settings = useSettings();
  const [focus, setFocus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canAI = isProviderReady(settings);

  async function suggest() {
    if (!data) return;
    setBusy(true);
    try {
      const text = await suggestFocus(
        data.map((s) => ({ projectName: s.projectName, title: s.title, firstPrompt: s.firstPrompt }))
      );
      setFocus(text);
    } catch (e) {
      notify.error(String((e as { message?: string })?.message ?? e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      id="recent-sessions"
      title="Recent sessions"
      className="max-md:[&>.group-head]:flex-wrap"
      right={
        <>
          <Button size="sm" onClick={openRundown}>Rundown</Button>
          {canAI && data && data.length > 0 && (
            <Button size="sm" onClick={suggest} disabled={busy}>
              {busy && <Spinner />}
              Suggest focus
            </Button>
          )}
        </>
      }
    >
      {focus && (
        <div role="status" className="mb-4 pt-1">
          <p className="text-xs text-muted">Suggested focus</p>
          <Markdown text={focus} />
        </div>
      )}
      {error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : !data ? (
        <Loading label="Loading recent sessions…" />
      ) : data.length === 0 ? (
        <p className="py-1 text-muted">No recent sessions.</p>
      ) : (
        <ul>
          {data.map((s) => {
            const title = s.title || s.firstPrompt || "Untitled session";
            return (
              <li key={`${s.projectId}/${s.sessionId}`}>
                <Link to={`/projects/${s.projectId}/sessions/${s.sessionId}`} className="row max-md:flex-wrap max-md:gap-y-0">
                  <span className="line-clamp-2 min-w-0 flex-1 max-md:basis-full" title={title}>{title}</span>
                  <span className="text-muted max-md:flex max-md:min-w-0 max-md:gap-3 md:contents">
                    <span className="min-w-0 truncate md:w-36 md:flex-none" title={s.projectName}>{s.projectName}</span>
                    <span className="flex-none md:w-24">{formatRelative(s.endTime)}</span>
                    <span className="flex-none md:w-28 md:text-right md:whitespace-nowrap">{s.messageCount} messages</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
