import { ExternalLink, RefreshCw } from "lucide-react";
import { useRef, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { Page } from "../components/Layout";
import { Button, EmptyState, ErrorState, Loading, Section, Status } from "../components/ui";
import { formatDateTime, formatNumber } from "../lib/format";
import { isPatchrookDesktop, openPatchrook, patchrookOrigin, type PatchrookSummary } from "../lib/patchrook";
import { usePatchrookUrl } from "../lib/settings";
import { useAsync } from "../lib/useAsync";

const WATCHER = {
  running: ["ok", "Running"],
  paused: ["warn", "Paused"],
  offline: ["bad", "Offline"],
  degraded: ["warn", "Degraded"],
} as const;
const REVIEWER = { both: "Codex and Claude", codex: "Codex", claude: "Claude", offline: "Offline" };
const SETUP = <Link to="/settings?tab=connections" className="btn">Open connection settings</Link>;

export default function Patchrook() {
  if (!isPatchrookDesktop()) {
    return <Page title="Patchrook"><EmptyState chapter="/patchrook" title="Open the desktop app to see private reviews." /></Page>;
  }
  return <Connection />;
}

function Connection() {
  const url = usePatchrookUrl();
  if (url === null) return <Page title="Patchrook"><Loading label="Reading connection settings…" /></Page>;
  const origin = patchrookOrigin(url);
  if (!origin) {
    return (
      <Page title="Patchrook">
        <EmptyState
          chapter="/patchrook"
          title={url ? "Check the Patchrook dashboard URL in Settings." : "Connect your Patchrook dashboard to see pull request reviews."}
          hint="Sign in to Tailscale on this desktop as the owner."
        >
          {SETUP}
        </EmptyState>
      </Page>
    );
  }
  // A new origin gets a new view immediately, even if the last request is still running.
  return <Overview key={origin} origin={origin} />;
}

function failureMessage(code: string) {
  switch (code) {
    case "access_denied": return "Access denied. Sign in to Tailscale on this desktop as the owner.";
    case "invalid_response": return "Patchrook returned an unreadable or unsupported summary.";
    case "config_unavailable":
    case "invalid_url": return "Check the Patchrook dashboard URL in Settings.";
    default: return "Patchrook is offline or unreachable. Check Tailscale and the dashboard address.";
  }
}

function Overview({ origin }: { origin: string }) {
  // Share only the pending request during Strict Mode's effect replay. Never cache review data globally.
  const pending = useRef<Promise<PatchrookSummary> | null>(null);
  const { data, loading, error, reload } = useAsync(() => {
    pending.current ??= api.patchrookSummary(origin).finally(() => { pending.current = null; });
    return pending.current;
  }, [origin]);
  return (
    <Page
      title="Patchrook"
      subtitle="Manage pull request reviews in the dashboard."
      actions={
        <>
          <Button onClick={reload} disabled={loading}><RefreshCw /> Refresh</Button>
          <Button variant="primary" onClick={() => openPatchrook(origin)}><ExternalLink /> Open Patchrook dashboard</Button>
        </>
      }
    >
      {loading ? <Loading label="Loading Patchrook summary…" /> : error || !data ? (
        <ErrorState message={failureMessage(error ?? "")} onRetry={reload}>{SETUP}</ErrorState>
      ) : (
        <div className="space-y-9">
          <div className="grid grid-cols-1 gap-x-10 gap-y-8 min-[1060px]:grid-cols-2">
            <Section title="Watcher" right={<Status tone={WATCHER[data.status][0]}>{WATCHER[data.status][1]}</Status>}>
              <dl className="pairs gap-y-2 pt-3 max-[460px]:grid-cols-1 max-[460px]:gap-y-0.5 max-[460px]:[&>dd]:mb-2">
                <dt>GitHub account</dt><dd><bdi>{data.login}</bdi></dd>
                <dt>Last scan</dt><dd>{data.last_scan === null ? "Unavailable" : <When seconds={data.last_scan} />}</dd>
                <dt>Repositories</dt><dd>{formatNumber(data.enabled_repositories)} of {formatNumber(data.repositories)} enabled</dd>
                <dt>Open PRs</dt><dd className="font-mono">{formatNumber(data.open_prs)}</dd>
              </dl>
            </Section>
            <Section title="Review activity">
              <dl className="pairs gap-y-2 pt-3 max-[460px]:grid-cols-1 max-[460px]:gap-y-0.5 max-[460px]:[&>dd]:mb-2">
                <dt>Reviewer</dt><dd>{REVIEWER[data.provider]}</dd>
                <dt>Reviews in 30 days</dt><dd className="font-mono">{formatNumber(data.reviews_30d)}</dd>
                <dt>Findings in 30 days</dt><dd className="font-mono">{formatNumber(data.findings_30d)}</dd>
                <dt>AI calls today</dt><dd><Usage calls={data.calls_today} limit={data.daily_limit} /></dd>
              </dl>
            </Section>
          </div>
          <Section title="Recent reviews">
            {data.recent.length === 0 ? <EmptyState title="No recent reviews." /> : (
              <div onKeyDown={moveReviewFocus}>
                {data.recent.map((review) => (
                  <button
                    type="button"
                    key={review.id}
                    className="row group flex-wrap gap-y-1 py-2 [overflow-wrap:anywhere]"
                    onClick={() => openPatchrook(origin, review.id)}
                  >
                    <span className="min-w-0 grow basis-56 max-[980px]:basis-full">
                      <span className="sr-only">Open review for </span>
                      <bdi className="block font-semibold group-hover:underline">{review.title}</bdi>
                      <span className="text-muted"><bdi>{review.repo}</bdi> #{review.number}</span>
                    </span>
                    <bdi className="max-w-full">{review.status}</bdi>
                    <span className="min-w-24 text-right font-mono">{formatNumber(review.findings)} {review.findings === 1 ? "finding" : "findings"}</span>
                    <span className="text-muted min-[981px]:w-56 min-[981px]:text-right"><When seconds={review.timestamp} /></span>
                  </button>
                ))}
              </div>
            )}
          </Section>
        </div>
      )}
    </Page>
  );
}

function When({ seconds }: { seconds: number }) {
  const iso = new Date(seconds * 1000).toISOString();
  return <time className="font-mono" dateTime={iso}>{formatDateTime(iso)}</time>;
}

function Usage({ calls, limit }: { calls: number; limit: number }) {
  if (limit === 0) return <span className="font-mono">{formatNumber(calls)} · Unlimited</span>;
  const used = Math.min(100, calls / limit * 100);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <span className="font-mono">{formatNumber(calls)} of {formatNumber(limit)}</span>
      {calls >= limit && <Status tone="warn">Limit reached</Status>}
      <div
        className="limit-bar min-w-20 flex-1 [--provider-ink:var(--color-cyan)]"
        role="meter"
        aria-label="AI calls today"
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={Math.min(calls, limit)}
        aria-valuetext={formatNumber(calls) + " of " + formatNumber(limit)}
      >
        <i className={calls >= limit ? "warn" : undefined} style={{ width: `${used}%` }} />
      </div>
    </div>
  );
}

function moveReviewFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !(event.target instanceof HTMLButtonElement)) return;
  const row = event.target;
  const next = {
    ArrowDown: row.nextElementSibling,
    ArrowUp: row.previousElementSibling,
    Home: event.currentTarget.firstElementChild,
    End: event.currentTarget.lastElementChild,
  }[event.key];
  if (next instanceof HTMLButtonElement) {
    event.preventDefault();
    next.focus();
  }
}
