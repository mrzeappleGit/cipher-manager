import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { api, isSnapshot, isTauri } from "../api";
import { Page } from "../components/Layout";
import { Button, Choice, cn, EmptyState, ErrorState, Loading, Notice, Section, Status } from "../components/ui";
import { fmtWhen } from "../lib/deck";
import { formatCompact, formatCost, formatRelative, prettyModel } from "../lib/format";
import { currentLimits, monitorUsage, type MonitorPeriod, type MonitorProvider, type MonitorWindow } from "../lib/monitor";
import { withToast } from "../lib/toast";
import { useCachedAsync } from "../lib/useAsync";

const PERIODS: { value: MonitorPeriod; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "week", label: "Last 7 days" },
  { value: "month", label: "This month" },
  { value: "90days", label: "Last 90 days" },
];

export default function Monitor() {
  const { data, error, loading, refresh, reload } = useCachedAsync("monitor", api.monitorSnapshot);
  const [period, setPeriod] = useState<MonitorPeriod>("today");
  const [now, setNow] = useState(() => new Date());
  const desktop = isTauri();
  useEffect(() => {
    const timer = window.setInterval(() => { setNow(new Date()); void refresh(); }, 15_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const stale = data && now.getTime() - Date.parse(data.updated_at) > 2 * 60_000;
  const found = data?.providers.filter((p) => p.installed) ?? [];
  const missing = data?.providers.filter((p) => !p.installed) ?? [];

  return (
    <Page
      title="Monitor"
      subtitle={`Claude Code, ChatGPT / Codex, and Cursor usage${data ? `, updated ${formatRelative(data.updated_at)}` : ""}`}
      actions={
        <>
          {desktop && (
            <>
              <Button onClick={() => withToast(api.monitorControl("avatar"), { error: "Couldn't toggle avatar" })}>Show / hide avatar</Button>
              <Button onClick={() => withToast(api.monitorControl("open"), { error: "Couldn't open Monitor controls" })}>Tray & settings</Button>
            </>
          )}
          <Button
            onClick={async () => {
              if (desktop) await withToast(api.monitorControl("refresh"), { error: "Couldn't refresh Monitor" });
              await refresh();
              setNow(new Date());
            }}
          >
            <RefreshCw /> Refresh
          </Button>
        </>
      }
    >
      {loading && !data ? (
        <Loading label="Loading usage…" />
      ) : error && !data ? (
        <ErrorState message={error} onRetry={reload} />
      ) : !data ? (
        <EmptyState
          title={desktop ? "Reading local usage" : "Open CipherManager on your PC"}
          hint={
            isSnapshot()
              ? "Live Monitor data is available in the desktop app and local web interface."
              : desktop
                ? "The first scan may take a minute. Usage appears here as each provider finishes."
                : "The desktop app supplies usage to this page and runs the tray and avatar."
          }
        />
      ) : (
        <div className="space-y-9">
          {(stale || error || data.message) && (
            <Notice tone="warn" className="mb-7">
              <div role="status">
                {stale && <p>Cached readings from {fmtWhen(new Date(data.updated_at), now)}. Open CipherManager on your PC to update them.</p>}
                {error && <p>{error}</p>}
                {data.message && <p>{data.message}</p>}
              </div>
            </Notice>
          )}

          <PlanLimits providers={data.providers} now={now} />

          {found.length > 0 && (
            <Section title="Recorded usage" right={<Choice label="Usage period" options={PERIODS} value={period} onChange={setPeriod} className="max-md:gap-x-4" />} className="max-md:[&>.group-head]:flex-wrap max-md:[&>.group-head>.right]:shrink">
              <div className="recorded">
                {found.map((p, i) => <Provider key={p.id} provider={p} period={period} now={now} className={cn(i > 0 && "after-line", found.length < 3 && "early")} />)}
              </div>
            </Section>
          )}

          <div className="grid gap-x-16 gap-y-3 text-muted md:grid-cols-2">
            {missing.length > 0 && (
              <div className="max-w-[60ch] space-y-2">
                {missing.map((p) => (
                  <p key={p.id}><b className="text-text">{p.name}</b> not detected. {[...p.messages, currentLimits(p, now).length === 0 && p.limits_message].filter(Boolean).join(" ")}</p>
                ))}
              </div>
            )}
            <p className="max-w-[60ch]">Costs are API token estimates, not subscription charges. History covers recorded local activity; missing or unpriced usage stays marked unavailable. Plan limits always show the current window.</p>
          </div>
        </div>
      )}
    </Page>
  );
}

// Provider, window, scale, share used, reset: the same columns for every provider.
const PLAN = "min-[1180px]:grid min-[1180px]:grid-cols-[8.5rem_minmax(0,1fr)] min-[1180px]:gap-x-5";
const LIMIT = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-1.5 min-[1180px]:grid-flow-col min-[1180px]:grid-cols-[9.5rem_minmax(0,1fr)_7rem_16rem]";

function PlanLimits({ providers, now }: { providers: MonitorProvider[]; now: Date }) {
  const plans = providers.map((provider) => ({ provider, windows: currentLimits(provider, now) }));
  const read = plans.filter((p) => p.windows.length > 0);
  const unread = plans.filter((p) => p.windows.length === 0 && p.provider.installed);
  if (read.length + unread.length === 0) return null;
  return (
    <Section title="Plan limits">
      {read.map((p) => <Plan key={p.provider.id} {...p} now={now} />)}
      {read.length > 0 && (
        <div className={cn(PLAN, "-mt-2 max-[1179px]:hidden")} aria-hidden="true">
          <div className={cn(LIMIT, "col-start-2")}>
            <div className="limit-scale col-start-2">{[0, 25, 50, 75, 100].map((n) => <span key={n} style={{ left: `${n}%` }}>{n}{n === 100 && "%"}</span>)}</div>
          </div>
        </div>
      )}
      {unread.map((p) => <Plan key={p.provider.id} {...p} now={now} />)}
    </Section>
  );
}

function Plan({ provider, windows, now }: { provider: MonitorProvider; windows: MonitorWindow[]; now: Date }) {
  // It can come with limits too, to say that they are not live.
  const message = [windows.length === 0 && "Current plan limits unavailable.", provider.limits_message].filter(Boolean).join(" ");
  return (
    <div className={cn(PLAN, "pt-2")}>
      <h3 className="py-2">{provider.name}</h3>
      <div>
        {message && <p className="max-w-[60ch] text-muted max-[1179px]:pb-1 min-[1180px]:py-2">{message}</p>}
        {windows.length > 0 && <ul>{windows.map((w, i) => <Limit key={`${w.label}-${i}`} provider={provider} window={w} now={now} />)}</ul>}
      </div>
    </div>
  );
}

function Limit({ provider, window: w, now }: { provider: MonitorProvider; window: MonitorWindow; now: Date }) {
  const used = Math.min(100, Math.max(0, w.percent));
  const tone = w.percent >= 95 ? "bad" : w.percent >= 80 ? "warn" : undefined;
  const near = w.percent >= 100 ? "limit reached, " : tone ? "near the limit, " : "";
  const resets = w.resets_at ? `resets ${fmtWhen(new Date(w.resets_at), now)}` : "reset time unavailable";
  return (
    <li className={cn(LIMIT, "py-2")}>
      <span>{w.label}</span>
      <Status tone={tone} className={cn("justify-self-end min-[1180px]:col-start-3", !tone && "text-text")}>{w.percent.toFixed(0)}% used</Status>
      <div
        className="limit-bar max-[1179px]:col-span-2 min-[1180px]:col-start-2"
        role="meter"
        aria-label={`${provider.name} ${w.label} usage`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={used}
        aria-valuetext={`${w.percent.toFixed(0)}% used, ${near}${resets}`}
      >
        <i className={tone} style={{ width: `${used}%` }} />
        {[25, 50, 75].map((n) => <u key={n} className={cn(n < used && "over")} style={{ left: `${n}%` }} />)}
      </div>
      <span className="text-muted max-[1179px]:col-span-2 min-[1180px]:col-start-4">{near}{resets}</span>
    </li>
  );
}

function Provider({ provider: p, period, now, className }: { provider: MonitorProvider; period: MonitorPeriod; now: Date; className?: string }) {
  const usage = monitorUsage(p, period, now);
  return (
    <section className={cn("min-w-0", className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h3>{p.name}</h3>
        <span className="text-muted">{p.subtitle}{!usage.tokens_complete && ", partial coverage"}</span>
      </div>
      <p className="sums">
        <span><b>{formatCompact(usage.total)}{!usage.tokens_complete && "+"}</b> tokens</span>
        <span>{usage.cost === null ? "API cost estimate unavailable" : <><b>{formatCost(usage.cost)}</b> API cost estimate</>}</span>
      </p>
      {usage.models.length > 0 && (
        <table className="tbl mt-3 table-fixed">
          <thead><tr><th scope="col" className="w-[45%]">Model</th><th scope="col" className="num w-[24%]">Tokens</th><th scope="col" className="num w-[31%]">Cost estimate</th></tr></thead>
          <tbody>
            {usage.models.map((m) => (
              <tr key={m.model}>
                <td title={m.model}>{prettyModel(m.model)}</td>
                <td className="num">{formatCompact(m.total)}</td>
                <td className="num text-muted">{m.cost === null ? "Unavailable" : formatCost(m.cost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="mt-2 text-faint">{p.source}, last read {formatRelative(p.source_updated_at)}</p>
      {p.messages.map((message, i) => <Status key={i} tone="warn" className="mt-1.5 flex">{message}</Status>)}
    </section>
  );
}
