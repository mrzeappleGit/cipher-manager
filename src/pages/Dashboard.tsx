import { SquareTerminal } from "lucide-react";
import { useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import { api, isSnapshot, isTauri } from "../api";
import { DailyUnit, TokenDays, TokenWeeks, useDailyTokens } from "../components/charts";
import { CreatorCard } from "../components/CreatorCard";
import { Directives } from "../components/Directives";
import { Insights } from "../components/Insights";
import { DataSource, Page } from "../components/Layout";
import { Bar, Button, Choice, cn, ErrorState, focusGroup, Loading } from "../components/ui";
import { creatorConfigured } from "../lib/creator";
import { useNow } from "../lib/day";
import { formatBytes, formatCompact, formatCost, formatDate, formatNumber, formatRelative, prettyModel } from "../lib/format";
import { isPhone, marginOf, useWindowSize } from "../lib/frame";
import { useSettings } from "../lib/settings";
import { notify } from "../lib/toast";
import { useCachedAsync } from "../lib/useAsync";
import { tokenTotal, type TokenTotals, type UsageStats } from "../types";

/** To a part further down, and the keyboard goes with it. */
const goTo = (id: string) => {
  const part = document.getElementById(id);
  focusGroup(part);
  part?.scrollIntoView({ block: "start" });
};

export default function Dashboard() {
  const { data, error, loading, reload } = useCachedAsync("usageStats", () => api.getUsageStats());
  useSettings(); // the channels can be set up or removed
  const shown = !loading && !error && data;
  return (
    <Page
      title="Usage"
      subtitle={!shown && <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-2"><span>Your Claude Code usage</span><DataSource counts={false} /></div>}
      actions={
        <>
          {shown && (
            <div className="mr-3.5 flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted">
              <button type="button" className="link" onClick={() => goTo("recent-sessions")}>Recent sessions</button>
              {creatorConfigured() && <button type="button" className="link" onClick={() => goTo("channel-stats")}>Channel stats</button>}
              <button type="button" className="link" onClick={() => goTo("insights")}>Insights</button>
            </div>
          )}
          {isTauri() && (
            <Button
              onClick={() => api.openTerminal(".", "herdr").catch((e) => notify.error(String((e as { message?: string })?.message ?? e)))}
              title="Open a terminal running herdr"
            >
              <SquareTerminal /> Open herdr
            </Button>
          )}
        </>
      }
    >
      {loading ? <Loading label="Scanning ~/.claude…" /> : error ? <ErrorState message={error} onRetry={reload} /> : data && <Report usage={data} />}
    </Page>
  );
}

function Report({ usage }: { usage: UsageStats }) {
  const { tokens, projectCount } = usage;
  // The last 5 hours and the last 24, whatever the calendar day. A saved snapshot does not hold them.
  const { data } = useCachedAsync("recentUsage", () => api.getRecentUsage());
  const recent = isSnapshot() ? null : data;
  const now = useNow();
  const size = useWindowSize();
  const phone = isPhone(size);
  const width = size.width - 2 * marginOf(size);
  const half = phone ? width : Math.floor(width * 0.49);
  const weeks = phone ? 2 : 4;
  const daily = useDailyTokens(usage.byDay, { weeks, now, width, high: Math.max(180, Math.min(260, size.height - 610)) });
  const active = usage.byDay.filter((d) => tokenTotal(d.tokens) > 0).length;

  return (
    <>
      <div className="usage-head">
        <div className="total">
          <span>{formatCompact(daily.all.reduce((n, d) => n + d.tokens, 0))}</span>
          <h2>tokens in {weeks * 7} days</h2>
        </div>
        <div>
          <p>
            {recent && <><b>{formatCompact(tokenTotal(recent.h5.tokens))}</b> in the last 5 hours, <b>{formatCompact(tokenTotal(recent.h24.tokens))}</b> in the last 24 hours, </>}
            <b>{formatCompact(tokenTotal(tokens))}</b> in all{usage.firstActivity && ` since ${formatDate(usage.firstActivity)}`} ({formatCompact(tokenTotal(tokens) - tokens.output)} input with cache, {formatCompact(tokens.output)} output)
          </p>
          <p>
            {formatNumber(usage.sessionCount)} sessions in {projectCount} project{projectCount === 1 ? "" : "s"}, {formatCompact(usage.messageCount)} messages, {formatBytes(usage.totalSizeBytes)} of transcripts,{" "}
            <span className="text-faint">{formatCost(usage.totalCost)} if billed at API prices</span>
          </p>
        </div>
        <div className="small">
          <span>
            {[
              recent && `${formatNumber(recent.h5.messageCount)} messages in 5 hours, ${formatNumber(recent.h24.messageCount)} in 24 hours`,
              `${formatNumber(active)} active ${active === 1 ? "day" : "days"}`,
              usage.lastActivity && `last active ${formatRelative(usage.lastActivity)}`,
            ].filter(Boolean).join(", ")}
          </span>
          <DataSource counts={false} />
        </div>
      </div>

      {usage.byDay.length > 0 && <section className="usage-chart">
        <header>
          <h2>Daily activity</h2>
          <DailyUnit of={daily} />
        </header>
        <TokenDays of={daily} />
      </section>}

      <div className="usage-halves" style={{ "--right-half": `${half}px` } as CSSProperties}>
        <Ranking usage={usage} />
        {usage.byDay.length > 0 ? <TokenWeeks days={usage.byDay} now={now} width={half} /> : <section className="weeks"><h2>Tokens over time</h2><p className="py-1 text-muted">No dated activity yet.</p></section>}
      </div>

      <div className="usage-more">
        <Directives />
        <Insights usage={usage} />
        <CreatorCard />
      </div>
    </>
  );
}

interface Ranked { id: string; name: string; title: string; tokens: number; to?: string }
const sum = (list: Ranked[]) => list.reduce((n, r) => n + r.tokens, 0);
const ranked = (list: Ranked[]) => list.sort((a, b) => b.tokens - a.tokens);

/** Who used the most: the first three and the others as one, or every one of them. */
function Ranking({ usage }: { usage: UsageStats }) {
  const [what, setWhat] = useState<"models" | "projects">("models");
  const [open, setOpen] = useState(false);
  const total = (t: TokenTotals) => tokenTotal(t);
  const list = ranked(what === "models"
    ? usage.byModel.map((m) => ({ id: m.model, name: prettyModel(m.model), title: `${m.model}, ${formatNumber(m.messageCount)} messages`, tokens: total(m.tokens) }))
    : usage.byProject.map((p) => ({ id: p.id, name: p.name, title: p.name, tokens: total(p.tokens), to: `/projects/${p.id}` })));
  const all = what === "models" ? sum(list) : total(usage.tokens);
  const others = list.length > 4 ? list.slice(3) : [];
  const first = open || !others.length ? list : list.slice(0, 3);
  const most = Math.max(list[0]?.tokens ?? 0, open ? 0 : sum(others));
  const values = (tokens: number) => (
    <>
      <Bar value={tokens} max={most} className="cut-bar" />
      <span className="num">{formatCompact(tokens)}</span>
      <span className="num text-muted">{all > 0 ? Math.round((tokens / all) * 100) : 0}%</span>
    </>
  );
  return (
    <section className="ranking" aria-label={what === "models" ? "Models by tokens" : "Projects by tokens"}>
      <header>
        <Choice label="Tokens of" options={[{ value: "models", label: "Models" }, { value: "projects", label: "Projects" }]} value={what} onChange={setWhat} />
        <span>by tokens</span>
      </header>
      {list.length === 0 && <p className="py-1 text-muted">{what === "models" ? "No model usage yet." : "No projects yet."}</p>}
      <ul>
        {first.map((r) => (
          <li key={r.id}>
            {r.to ? <Link to={r.to} className="row"><span className="truncate" title={r.title}>{r.name}</span>{values(r.tokens)}</Link>
              : <><span className="truncate" title={r.title}>{r.name}</span>{values(r.tokens)}</>}
          </li>
        ))}
        {others.length > 0 && (
          <li key="others">
            <button type="button" className="row text-muted" aria-expanded={open} onClick={() => setOpen(!open)}>
              <span className={cn("link", open && "col-span-full")}>{open ? "Show fewer" : `${others.length} others`}</span>
              {!open && values(sum(others))}
            </button>
          </li>
        )}
      </ul>
    </section>
  );
}
