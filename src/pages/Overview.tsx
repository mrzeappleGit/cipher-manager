import { X } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, dataMode, isSnapshot } from "../api";
import { MissionState } from "../components/MissionState";
import { Away } from "../components/continuity/Away";
import { Proactive } from "../components/continuity/Proactive";
import { ProjectMemory } from "../components/continuity/ProjectMemory";
import { hasLead, Resume, stepClass } from "../components/continuity/Resume";
import { AskField, Page } from "../components/Layout";
import { CartridgeJournal } from "../components/CartridgeJournal";
import { Button, cn, Facts, focusGroup, IconButton, Notice, Section, Status, TryAgain } from "../components/ui";
import { dismissAttention } from "../lib/attention";
import { nextAutomationRun } from "../lib/automationForecast";
import { automationStatus, useAutomations } from "../lib/automations";
import { tokensPerDay } from "../lib/chart";
import { projectOf, useCity } from "../lib/cityData";
import { useContinuity } from "../lib/continuity/client";
import { useDay } from "../lib/day";
import * as deck from "../lib/deck";
import { formatCompact, formatRelative } from "../lib/format";
import { isPhone, useWindowSize } from "../lib/frame";
import { goalViews } from "../lib/goalStatus";
import { openJobs, recoverJobs, useJobs } from "../lib/jobs";
import { createMission, useMissionConnection, useMissions, type Mission } from "../lib/missions";
import { useSettings } from "../lib/settings";
import { notify } from "../lib/toast";
import { useAsync, useCachedAsync } from "../lib/useAsync";
import type { Job } from "../types";

/** The last lines a run wrote, the newest bright. */
function Tail({ output }: { output: string }) {
  const lines = output.split("\n").filter((l) => l.trim()).slice(-3);
  return lines.length > 0 && <div className="tail">{lines.map((l, i) => <p key={i}>{l}</p>)}</div>;
}

export default function Overview() {
  const navigate = useNavigate();
  const settings = useSettings();
  const missions = useMissions();
  const continuity = useContinuity();
  const connectionError = useMissionConnection();
  const { jobs, history, recovering, error: jobsError } = useJobs();
  const day = useDay();
  const { now } = day;
  const city = useCity();
  const { needs, running, projects } = city;
  const usage = useCachedAsync("usageStats", () => api.getUsageStats());
  const mode = useAsync(dataMode, []);
  const automations = useAutomations();
  const [allNeeds, setAllNeeds] = useState(false);
  const phone = isPhone(useWindowSize());
  const locked = isSnapshot() || !!connectionError;

  const active = missions.filter((m) => !m.goal?.archived && !["complete", "archived"].includes(m.status)); // what belongs to an archived goal rests with it
  // Without a private history that knows more, the mission you are on leads the page.
  const saved = hasLead(continuity);
  const focused = saved ? undefined : active.find((m) => m.status === "active") ?? active[0];
  const goals = continuity ? goalViews(missions, now.getTime()).filter((g) => !g.archived && g.progress < 100) : [];
  const urgent = allNeeds ? needs : needs.slice(0, 3);
  // What already stands under "Needs you" is not said again further down.
  const said = (href: string) => urgent.some((i) => i.href === href);
  const others = active.filter((m) => m !== focused && !said(`/missions/${m.id}`));
  const upcoming = automations
    .map((a) => ({ a, at: nextAutomationRun(a, now) }))
    .sort((x, y) => (x.at?.getTime() ?? Infinity) - (y.at?.getTime() ?? Infinity));
  const finished = jobs.filter((j) => j.status !== "running");
  const results = finished.filter((j) => !said(`/jobs/${encodeURIComponent(j.id)}`));
  const { tokens } = useMemo(() => tokensPerDay(usage.data?.byDay ?? [], 7, now), [usage.data, now.toDateString()]); // eslint-disable-line react-hooks/exhaustive-deps
  const meeting = day.next ?? day.current ?? day.later;

  function prepare(e: deck.ParsedEvent) {
    try {
      navigate(`/missions/${createMission(`Prepare for ${e.title}`, { cwd: settings.workDir }).id}`);
    } catch (err) {
      notify.error(String(err));
    }
  }

  const needsYou = (
    <Section small title={<span id="needs-you" tabIndex={-1}>Needs you{needs.length > 0 && <span className="needs ml-2.5">{needs.length}</span>}</span>}>
      {needs.length === 0 && <p className="text-muted">Nothing right now.</p>}
      <ul className="waits">
        {urgent.map((i) => (
          <li key={i.id}>
            <div>
              <p className="line-clamp-2 font-medium" title={i.title}>{i.title}</p>
              <p className="text-xs">
                <Status tone={i.tone === "ok" ? undefined : i.tone}>{i.detail}</Status>
                <IconButton title={`Dismiss ${i.title}`} onClick={(e) => { focusGroup(e.currentTarget); dismissAttention(i.id); }}><X /></IconButton>
              </p>
            </div>
            <Button className="min-w-22" onClick={() => (i.href.startsWith("/jobs/") ? openJobs(decodeURIComponent(i.href.slice(6))) : navigate(i.href))}>{i.action}</Button>
          </li>
        ))}
      </ul>
      {needs.length > 3 && <button type="button" className="link mt-2" aria-expanded={allNeeds} onClick={() => setAllNeeds(!allNeeds)}>{allNeeds ? "Show fewer" : `${needs.length - 3} more`}</button>}
    </Section>
  );

  const left = (
    <Resume otherwise={<MissionLead mission={focused} any={missions.length > 0} locked={locked} />}>
      {continuity && <Proactive s={continuity} now={now.getTime()} />}
    </Resume>
  );

  const work = (
    <>
      {continuity && <Away small snapshot={continuity} />}
      {goals.length > 0 && (
        <Section small title="Goals in progress" right={<Link to="/goals" className="link">All goals</Link>}>
          <ul>
            {goals.slice(0, 3).map((g) => {
              const next = g.stages.find((s) => !s.complete);
              const done = g.stages.filter((s) => s.complete).length;
              return (
                <li key={g.id}>
                  <Link to="/goals" className="row items-start">
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <span className="font-medium">{g.title}</span>
                      <span className="flex flex-wrap items-center gap-x-3 text-xs text-muted">
                        <span className="panes" aria-hidden="true">{g.stages.map((s) => <i key={s.id} className={cn(s.complete && "on")} />)}</span>
                        {g.progress}%, {done} of {g.stages.length} {g.stages.length === 1 ? "stage" : "stages"}
                        {g.overdue && <Status tone="bad">Overdue</Status>}
                      </span>
                      {next && <span className="block text-xs text-muted">Next: {next.title}. {next.reason}</span>}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Section>
      )}
      {(saved || focused) && (
        <Section small title={saved ? "Open missions" : "Other missions"} right={<Link to="/missions" className="link">All missions</Link>}>
          {others.length === 0 && <p className="text-muted">{active.length > (saved ? 0 : 1) ? `${saved ? "Already" : "Any others are"} listed above.` : `No ${saved ? "" : "other "}open missions.`}</p>}
          <ul>
            {others.slice(0, 3).map((m) => (
              <li key={m.id}>
                <Link to={`/missions/${m.id}`} className="row two">
                  <span title={m.title}>{m.title}</span>
                  <MissionState status={m.status} />
                </Link>
              </li>
            ))}
          </ul>
          {!locked && <Link to="/missions" state={{ create: true }} className="link">Create a mission</Link>}
        </Section>
      )}
    </>
  );

  const runningNow = running.length > 0 && (
    <Section small title="Running now">
      <ul className="grid gap-3.5">
        {running.slice(0, 3).map((j, i) => (
          <li key={j.id} className="min-w-0">
            <button type="button" className="row-link line-clamp-2 font-medium" title="Show it in Jobs" onClick={() => openJobs(j.id)}>{j.label}</button>
            <p className="text-xs text-muted">{since(j, now, projectOf(projects ?? [], j.cwd)?.name)}</p>
            {i === 0 && <Tail output={j.output} />}
          </li>
        ))}
      </ul>
      {running.length > 3 && <button type="button" className="link mt-2" onClick={() => openJobs()}>{running.length - 3} more</button>}
    </Section>
  );

  const rest = (
    <>
      {meeting && (
        <Section small title={meeting === day.current ? "On now" : "Next meeting"}>
          <p className="line-clamp-3 font-medium" title={meeting.title}>{meeting.title}</p>
          <p className="text-xs text-muted">
            {meeting === day.current ? `Until ${deck.fmtTime(meeting.end)}` : meeting === day.next ? `${deck.fmtRange(meeting.start, meeting.end)}, ${deck.relLabel(meeting.start, now)}` : deck.dueLabel(meeting.start, now)}
            {deck.whereOf(meeting) && <span className="block truncate" title={deck.whereOf(meeting)}>{deck.whereOf(meeting)}</span>}
          </p>
          {meeting.kind !== "Block" && <Button className="mt-2.5" disabled={locked} onClick={() => prepare(meeting)}>Prepare for meeting</Button>}
        </Section>
      )}
      {day.allDay.length > 0 && (
        <Section small title="All day">
          {day.allDay.map((e, i) => <p key={i} className="py-0.5">{e.title}</p>)}
        </Section>
      )}
      <Section small title="Automations" right={<Link to="/automations" className="link">All automations</Link>}>
        {upcoming.length === 0 && <p className="text-muted">Nothing scheduled.</p>}
        <ul>
          {upcoming.slice(0, 3).map(({ a, at }) => {
            const last = automationStatus(a, history, jobs, { now });
            const paused = !a.enabled || !settings.actingMode;
            const state = paused ? "Paused" : !last ? "Scheduled" : last.text === "running" && "Running";
            return (
              <li key={a.id} className="py-1.5">
                <p className="flex justify-between gap-3">
                  <span className="min-w-0 truncate font-medium" title={a.name}>{a.name}</span>
                  <span className={cn("flex-none text-sm", paused && "text-muted")}>{at ? deck.fmtWhen(at, now) : deck.fmtClock(a.time)}</span>
                </p>
                <p className="text-xs text-muted">
                  {state || <Status tone={last?.tone === "bad" || last?.tone === "warn" ? last.tone : undefined} title={last?.title ?? last?.text}><span className="line-clamp-1">{last?.text}</span></Status>}
                </p>
              </li>
            );
          })}
        </ul>
      </Section>
      <Section small title="Recent results" right={<button type="button" className="link" onClick={() => openJobs()}>All jobs</button>}>
        {jobsError && <Notice tone="bad" className="!mb-1">Couldn't reconnect to runs. <TryAgain onRetry={() => void recoverJobs()} /></Notice>}
        {results.length === 0 && !jobsError && <p className="text-muted">{recovering ? "Reading your runs…" : finished.length ? "Nothing else has finished." : "Nothing has finished yet."}</p>}
        <ul>
          {results.slice(0, 3).map((j) => {
            const at = new Date(j.finishedAt ?? j.startedAt);
            return (
              <li key={j.id}>
                <button type="button" className="row two" onClick={() => openJobs(j.id)}>
                  <span title={j.label}>{j.label}</span>
                  <Status tone={j.status === "failed" ? "bad" : j.status === "interrupted" ? "warn" : undefined}>
                    {j.status}, {deck.sameDay(at, now) ? deck.fmtTime(at) : formatRelative(at.toISOString())}
                  </Status>
                </button>
              </li>
            );
          })}
        </ul>
      </Section>
      <Section small title={usage.updatedAt ? `Tokens until ${deck.fmtTime(new Date(usage.updatedAt))}` : "Tokens"} right={<Link to="/usage" className="link">Usage</Link>}>
        {usage.data ? <Facts className="text-sm" items={[[formatCompact(tokens[6]), "today"], [formatCompact(tokens.reduce((a, b) => a + b, 0)), "in the last 7 days"]]} />
          : usage.error ? <Status tone="bad">Token use couldn't load. <TryAgain onRetry={usage.reload} /></Status>
          : <p className="text-muted">{usage.loading ? "Counting tokens…" : "No tokens counted yet."}</p>}
      </Section>
    </>
  );

  return (
    <Page>
      <CartridgeJournal city={city} day={day} locked={locked} />
      {(mode.data === "mock" || isSnapshot()) && (
        <Notice>{isSnapshot() ? "This is a saved snapshot. Open the desktop app to edit or start work." : "This is a preview with sample data. Your calendar and running work are only in the app."}</Notice>
      )}
      {phone ? (
        <div className="today">{needsYou}<AskField />{runningNow}{left}{work}{rest}</div>
      ) : (
        <div className="today">
          <div>{left}</div>
          <div>{needsYou}{work}</div>
          <div>{runningNow}{rest}</div>
        </div>
      )}
      {continuity && <ProjectMemory />}
      <p className="mt-8 flex flex-wrap gap-x-6 gap-y-2">
        <Link to="/daily" className="link">Daily recaps</Link>
        <Link to="/chat" className="link">Ask Cipher</Link>
        {continuity && !continuity.paused && <Link to="/chat/work" className="link">Ask about my work</Link>}
        {continuity && <Link to="/map" className="link">Project map</Link>}
      </p>
    </Page>
  );
}

const since = (job: Job, now: Date, project?: string) => {
  const mins = deck.minutesBetween(new Date(job.startedAt), now);
  return `${project ? `in ${project}, ` : ""}${mins < 1 ? "just started" : `${deck.durLabel(mins)} so far`}`;
};

/** What leads while no private history does: the mission you are on and its next step. */
function MissionLead({ mission: m, any, locked }: { mission?: Mission; any: boolean; locked: boolean }) {
  const step = m?.status !== "review" && m?.plan.find((s) => !s.done)?.text;
  let about: ReactNode = "A mission keeps an objective, its steps, its sources and its results together.";
  if (m) about = <>{step && `${m.title}, `}<MissionState status={m.status} />{m.plan.length ? `, ${m.plan.filter((s) => s.done).length} of ${m.plan.length} steps done` : ", no steps yet"}</>;
  const text = m ? step || m.title : "No open mission";
  return (
    <Section small title={m ? "Where you left off" : "Missions"}>
      <article className="lead">
        <div className="about">{about}</div>
        <p className={stepClass(text)}>{step && <span className="text-muted">Next: </span>}{text}</p>
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
          {m ? <Link to={`/missions/${m.id}`} className="btn btn-main btn-lg">{m.status === "review" ? "Review result" : "Open mission"}</Link> : (
            <>
              {!locked && <Link to="/missions" state={{ create: true }} className="btn btn-main btn-lg">Create a mission</Link>}
              {any && <Link to="/missions" className="link">All missions</Link>}
            </>
          )}
        </div>
      </article>
    </Section>
  );
}
