import { RefreshCw, Twitch, Youtube } from "lucide-react";
import { creatorConfigured, fetchCreatorStats } from "../lib/creator";
import { formatCompact } from "../lib/format";
import { useSettings } from "../lib/settings";
import { useCachedAsync } from "../lib/useAsync";
import { Button, cn, Facts, focusGroup, IconButton, Loading, Section, Spinner, Status } from "./ui";

// Name, figures and videos share their rows, so both channels line up.
const CHANNEL = "row-span-3 grid grid-cols-1 grid-rows-subgrid content-start";

function Videos({ title, items }: { title: string; items: { id: string; title: string; views: number }[] }) {
  if (items.length === 0) return null;
  return (
    <div className="mt-4">
      <p className="text-xs text-muted">{title}</p>
      <ul>
        {items.map((v) => (
          <li key={v.id} className="flex justify-between gap-5 py-1">
            <span className="min-w-0 truncate" title={v.title}>{v.title}</span>
            <span className="flex-none text-muted">{formatCompact(v.views)} views</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Twitch and YouTube numbers. Only there once the channels are set up in Settings. */
export function CreatorCard() {
  useSettings(); // re-render when credentials get added/removed
  const configured = creatorConfigured();
  const { data, error, loading, reload } = useCachedAsync("creatorStats", fetchCreatorStats);

  if (!configured) return null;
  const { twitch, youtube } = data ?? {};
  const problems = error ? [error] : data?.errors ?? [];

  return (
    <Section id="channel-stats" title="Channel stats" right={<IconButton title="Refresh stats" onClick={reload} disabled={loading}>{loading ? <Spinner /> : <RefreshCw />}</IconButton>}>
      {loading && !data && <Loading label="Reading your channels…" />}
      {(twitch || youtube) && (
        <div className="grid grid-cols-1 gap-x-16 pt-2 md:grid-cols-2">
          {twitch && (
            <div className={CHANNEL}>
              <div className="flex flex-wrap items-center gap-x-4">
                <h3 className="flex items-center gap-2"><Twitch className="text-[#a970ff]" aria-label="Twitch" />{twitch.displayName}</h3>
                {twitch.live ? <Status tone="ok">Live, {formatCompact(twitch.viewers ?? 0)} watching</Status> : <span className="text-muted">Offline</span>}
              </div>
              <div className="pt-1.5">
                {twitch.live && <p className="mb-1.5">{twitch.title}{twitch.game && <span className="text-muted">, {twitch.game}</span>}</p>}
                <Facts
                  items={[
                    twitch.followers !== undefined && [formatCompact(twitch.followers), "followers"],
                    twitch.subs !== undefined && [formatCompact(twitch.subs), `subscribers${twitch.subPoints ? `, ${formatCompact(twitch.subPoints)} points` : ""}`],
                  ]}
                />
              </div>
              <Videos title="Recent broadcasts" items={twitch.vods} />
            </div>
          )}
          {youtube && (
            <div className={cn(CHANNEL, twitch && "max-md:mt-8 after-line early")}>
              <h3 className="flex items-center gap-2"><Youtube className="text-[#ff4d4d]" aria-hidden="true" />YouTube</h3>
              <Facts
                className="pt-1.5"
                items={[
                  [formatCompact(youtube.subs), "subscribers"],
                  [formatCompact(youtube.views), "views in all"],
                  [formatCompact(youtube.videos), "videos"],
                  youtube.analytics && [formatCompact(youtube.analytics.views), `views in ${youtube.analytics.days} days`],
                  youtube.analytics && [formatCompact(Math.round(youtube.analytics.minutes / 60)), `watch hours in ${youtube.analytics.days} days`],
                ]}
              />
              <Videos title="Latest videos" items={youtube.latest} />
            </div>
          )}
        </div>
      )}
      {problems.length > 0 && (
        <div role="alert" className="flex flex-col items-start gap-1.5 pt-3">
          {problems.map((p) => <Status key={p} tone="bad" className="selectable">{p}</Status>)}
          <Button className="mt-1.5" onClick={(e) => { focusGroup(e.currentTarget); reload(); }} disabled={loading}>Try again</Button>
        </div>
      )}
    </Section>
  );
}
