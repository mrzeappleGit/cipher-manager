import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { Page } from "../components/Layout";
import { Markdown } from "../components/Markdown";
import { SpeakButton } from "../components/SpeakButton";
import { Button, EmptyState, ErrorState, Loading, Notice, Spinner, cn } from "../components/ui";
import { isProviderReady, summarizeDay } from "../lib/ai";
import { lastDays } from "../lib/chart";
import { formatCompact, formatDay, formatNumber } from "../lib/format";
import { notifyDesktop } from "../lib/notify";
import { getCachedSummary, getSettings, setCachedSummary, useSettings } from "../lib/settings";
import { notify } from "../lib/toast";
import { useAsync } from "../lib/useAsync";
import { tokenTotal, type DayRecap } from "../types";

interface BatchState {
  running: boolean;
  done: number;
  total: number;
}

const count = (n: number, what: string) => `${formatNumber(n)} ${what}${n === 1 ? "" : "s"}`;

export default function Daily() {
  const { data, error, loading, reload } = useAsync(() => api.getDailyRecaps(), []);
  const settings = useSettings();
  const [summaries, setSummaries] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [batch, setBatch] = useState<BatchState>({ running: false, done: 0, total: 0 });

  useEffect(() => {
    if (!data) return;
    const next: Record<string, string> = {};
    for (const r of data) {
      const cached = getCachedSummary(r.day);
      if (cached) next[r.day] = cached;
    }
    // Merge so an in-memory summary that failed to persist isn't dropped.
    setSummaries((s) => ({ ...s, ...next }));
  }, [data]);

  const canSummarize = isProviderReady(settings);

  async function generate(recap: DayRecap) {
    const text = await summarizeDay(recap);
    setCachedSummary(recap.day, text);
    setSummaries((s) => ({ ...s, [recap.day]: text }));
  }

  async function summarizeOne(recap: DayRecap) {
    setBusy((b) => ({ ...b, [recap.day]: true }));
    try {
      await generate(recap);
    } catch (e) {
      notify.error(String((e as { message?: string })?.message ?? e));
    } finally {
      setBusy((b) => ({ ...b, [recap.day]: false }));
    }
  }

  async function summarizeAll() {
    if (!data) return;
    const pending = data.filter((r) => !summaries[r.day]);
    if (!pending.length) return;
    setBatch({ running: true, done: 0, total: pending.length });
    let failures = 0;
    for (let i = 0; i < pending.length; i++) {
      try {
        await generate(pending[i]);
      } catch {
        failures++;
      }
      setBatch((b) => ({ ...b, done: i + 1 }));
    }
    setBatch({ running: false, done: 0, total: 0 });
    if (failures) {
      notify.error(`${failures} of ${pending.length} day summaries failed`);
    } else {
      notify.success(`Summarized ${count(pending.length, "day")}`);
    }
    if (getSettings().notifications && document.hidden) {
      notifyDesktop("cipherManager", `Summarized ${pending.length - failures} of ${pending.length} days.`);
    }
  }

  const days = data ?? [];
  const pendingCount = days.filter((r) => !summaries[r.day]).length;
  const [yesterday, today] = lastDays(2);

  return (
    <Page
      title="Daily recaps"
      subtitle="What you worked on each day, across every project"
      actions={canSummarize && days.length > 0 && (
        <Button variant="primary" onClick={summarizeAll} disabled={batch.running || pendingCount === 0}>
          {batch.running && <Spinner />}
          {batch.running ? `Summarizing ${batch.done} of ${batch.total}…` : pendingCount ? `Summarize all (${pendingCount})` : "All summarized"}
        </Button>
      )}
    >
      {loading ? (
        <Loading label="Building recaps…" />
      ) : error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : days.length === 0 ? (
        <EmptyState chapter="/daily" title="No activity yet." hint="Once you use Claude Code, your daily recaps will appear here." />
      ) : (
        <>
          {!canSummarize && (
            <Notice>
              For a written summary of each day, <Link to="/settings?tab=ai" className="link">choose an AI provider</Link>: Anthropic, OpenAI, Gemini, or any OpenAI-compatible or local one. Keys are stored locally and only used when you summarize.
            </Notice>
          )}
          <ol className="daily">
            {days.map((recap) => {
              const summary = summaries[recap.day];
              return (
                <li key={recap.day}>
                  <div className="day">
                    <h2>{formatDay(recap.day)}</h2>
                    {recap.day === today && <span className="text-cyan">today</span>}
                    {recap.day === yesterday && <span className="text-muted">yesterday</span>}
                    <p><b>{formatCompact(tokenTotal(recap.tokens))}</b> tokens</p>
                    <p>{count(recap.projects.length, "project")}, {count(recap.sessionCount, "session")}, {count(recap.messageCount, "message")}</p>
                  </div>
                  {(summary || canSummarize) && (
                    <div className="told">
                      {summary && <Markdown text={summary} />}
                      <div className={cn("flex gap-2", !canSummarize && "-ml-1.5")}>
                        {canSummarize && (
                          <Button size="sm" onClick={() => summarizeOne(recap)} disabled={busy[recap.day] || batch.running}>
                            {busy[recap.day] && <Spinner />}
                            {busy[recap.day] ? "Summarizing…" : summary ? "Summarize again" : "Summarize this day"}
                            <span className="sr-only">: {formatDay(recap.day)}</span>
                          </Button>
                        )}
                        {summary && <SpeakButton id={`day-${recap.day}`} text={summary} of={formatDay(recap.day)} />}
                      </div>
                    </div>
                  )}
                  <ul className="done">
                    {recap.projects.map((p) => (
                      <li key={p.id}>
                        <h3>{p.name}</h3> <span>{count(p.sessionCount, "session")}</span>
                        <span title={`${formatNumber(tokenTotal(p.tokens))} tokens`}>{formatCompact(tokenTotal(p.tokens))}<span className="sr-only"> tokens</span></span>
                        <Sessions project={p} />
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </Page>
  );
}

const FIRST = 5;

/** What was worked on in one project that day. A day can have dozens, so the first ones and a link for the rest. */
function Sessions({ project: { id, name: project, sessions } }: { project: DayRecap["projects"][number] }) {
  const [all, setAll] = useState(false);
  // One more line is no longer than the link for it.
  const long = sessions.length > FIRST + 1;
  return (
    <>
      <ul>
        {(all || !long ? sessions : sessions.slice(0, FIRST)).map((s) => {
          const name = s.title || s.firstPrompt || "Untitled session";
          return <li key={s.id}><Link to={`/projects/${id}/sessions/${s.id}`} title={name}>{name}</Link></li>;
        })}
      </ul>
      {long && <button type="button" className="link" aria-expanded={all} aria-label={all ? `Show fewer sessions of ${project}` : `${sessions.length - FIRST} more sessions of ${project}`} onClick={() => setAll(!all)}>{all ? "Show fewer" : `${sessions.length - FIRST} more`}</button>}
    </>
  );
}
