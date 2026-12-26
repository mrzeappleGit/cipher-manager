import { ChevronLeft, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "react-router-dom";
import { api, snapshotGeneratedAt } from "../api";
import { useAutomations } from "../lib/automations";
import { useBookmarkStore } from "../lib/bookmarkStore";
import { useCity, useDailyCount } from "../lib/cityData";
import { useClipCount } from "../lib/clips";
import { checkConnection } from "../lib/connection";
import { sayDay, sayNext, useDay } from "../lib/day";
import { fmtTime } from "../lib/deck";
import { openField } from "../lib/field";
import { formatCompact, formatRelative } from "../lib/format";
import { cityScale, FrameContext, isPhone, marginOf, railOf, useFrame, useWindowSize, type Size } from "../lib/frame";
import { openJobs, useJobs } from "../lib/jobs";
import { useMissions } from "../lib/missions";
import { placeOf, PLACES } from "../lib/navigation";
import { useNoteCount } from "../lib/noteCount";
import { useSettings } from "../lib/settings";
import { useCachedAsync } from "../lib/useAsync";
import { tokenTotal } from "../types";
import { ThinTrack } from "./City";
import { useConnection } from "./ConnectionGate";
import { JobsPanel } from "./JobsPanel";
import { RecordingPill } from "./MeetingRecorder";
import { Rundown } from "./Rundown";
import { ConnectionStatus } from "./SourceHealth";
import { Toaster } from "./Toaster";
import { Button, cn, Spinner } from "./ui";
import { VoicePill } from "./VoicePill";

/** The pages with a city on top. A phone has room for one. */
const CITY = ["/", "/deck", "/map"];

const retry = () => void checkConnection();

/** While a lost connection is tried again it still counts as lost, or its message and the focus would go. */
function useKnownMode() {
  const mode = useConnection();
  const known = useRef(mode);
  if (mode !== "checking") known.current = mode;
  return { mode, known: known.current };
}

/** Asks Cipher, or jumps to a page, a project, a file. The same field stands in the head and on Today. */
export const AskField = ({ className }: { className?: string }) => (
  <button type="button" className={cn("ask", className)} aria-haspopup="dialog" aria-keyshortcuts="Control+k Meta+k" onClick={openField}>
    <span>Ask Cipher<span> or jump to anything</span></span>
    <kbd>Ctrl+K</kbd>
  </button>
);

/** Acting mode in a few words, and the way to its switch. */
export function ActingLink() {
  const { actingMode } = useSettings();
  return (
    <Link to="/settings?tab=ai" className="link text-muted" title={actingMode ? "Cipher may run skills and change things. Turn this off in Settings." : "Cipher can look things up but not run or change anything. Turn acting on in Settings."}>
      {actingMode ? "Acting mode on" : "Acting mode off"}
    </Link>
  );
}

/** Opens the Jobs panel. `idle` is what it says while nothing runs, without it the link is only there during a run. */
function JobsLink({ idle }: { idle?: string }) {
  const { jobs } = useJobs();
  const running = jobs.filter((j) => j.status === "running").length;
  const label = running > 0 ? `${running} ${running === 1 ? "job" : "jobs"} running` : jobs.length > 0 && idle;
  return label && <button type="button" className="link" onClick={() => openJobs()}>{label}</button>;
}

/** Only what is true right now: where samples or a saved copy come from, a lost connection, a recording, voice, jobs. */
function States({ phone, status }: { phone: boolean; status?: ReactNode }) {
  const { mode, known } = useKnownMode();
  const saved = snapshotGeneratedAt();
  return (
    <div className="states">
      {known !== "tauri" && known !== "web" && known !== "checking" && (
        <span className="flex text-muted">
          <ConnectionStatus short={phone} mode={mode} onRetry={retry} />
          {known === "snapshot" && saved ? `, ${formatRelative(new Date(saved).toISOString())}` : ""}
        </span>
      )}
      <RecordingPill />
      <VoicePill />
      {!phone && status}
      <JobsLink />
      {!phone && <ActingLink />}
    </div>
  );
}

function Head({ phone, size, status }: { phone: boolean; size: Size; status?: ReactNode }) {
  const day = useDay();
  const [what, left] = phone && day.state === "ready" && !day.timed.length ? ["Nothing on", "today"] : sayDay(day);
  const next = sayNext(day);
  return (
    <header className="top">
      <div className="words">
        {!phone && <span className="name">cipherManager</span>}
        {!phone && <AskField />}
        <time className="clock">{fmtTime(day.now)}</time>
        <p className="day">
          <span className={day.current && "text-cyan"}><span className="truncate">{what}</span> {left}</span>
          {next && !phone && <span className="text-muted"><span className="truncate">{next[0]}</span> {next[1]}</span>}
        </p>
        {phone && <button type="button" className="link cipher" aria-haspopup="dialog" onClick={openField}>Cipher</button>}
        <States phone={phone} status={status} />
      </div>
      {!phone && <ThinTrack day={day} width={size.width} margin={marginOf(size)} />}
    </header>
  );
}

/** The eight places as signs that hang from the track. A phone has four, and More. */
function Signs({ phone, menu, onMenu }: { phone: boolean; menu: boolean; onMenu: () => void }) {
  const { pathname } = useLocation();
  const here = placeOf(pathname);
  const needs = useCity().lots.reduce((n, l) => n + l.needs, 0);
  return (
    <nav className="signs" aria-label="Places">
      <ul onClick={(e) => menu && (e.target as Element).closest("a") && onMenu()}>
        {PLACES.filter((p) => !phone || p.phone).map((p) => (
          <li key={p.label}>
            <Link to={p.pages[0].to} aria-current={p === here && !menu ? (pathname === p.pages[0].to ? "page" : "true") : undefined}>
              {(phone && p.phone) || p.label}
              {p.label === "Projects" && needs > 0 && <span className="needs"><span className="sr-only">, </span>{needs}<span className="sr-only"> waiting for you</span></span>}
            </Link>
          </li>
        ))}
        {phone && (
          <li>
            <button type="button" id="more" aria-expanded={menu} className={cn((menu || (here && !here.phone)) && "on")} onClick={onMenu}>More</button>
          </li>
        )}
      </ul>
    </nav>
  );
}

/** How many a page lists, for the pages that read it themselves. Nothing while it isn't known. */
const LISTS: Record<string, [name: string, read: () => Promise<unknown[]>]> = { "/agents": ["agents", () => api.agentList()], "/skills": ["skills", () => api.getSkills()] };
const ListCount = ({ of }: { of: string }) => {
  const { data, updatedAt, refresh } = useCachedAsync(...LISTS[of]);
  useEffect(() => { if (updatedAt) void refresh(); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- counted again each time you come to the place
  const n = data?.length;
  return !!n && <small> {n}</small>;
};

/** The pages of the place you are in. The open one is the title of the page. */
export function PlacePages({ className }: { className?: string }) {
  const { pathname } = useLocation();
  // How many there are, where that says something before you go there.
  const missions = useMissions().filter((m) => !m.goal?.archived);
  const counts: Record<string, number | undefined> = {
    "/projects": useCity().projects?.length, "/automations": useAutomations().length, "/highlights": useClipCount(),
    "/documents": useNoteCount(), "/bookmarks": useBookmarkStore().items.length,
    "/goals": new Set(missions.flatMap((m) => m.goal?.id ?? [])).size, "/missions": missions.filter((m) => !["complete", "archived"].includes(m.status)).length,
  };
  const open = useRef<HTMLAnchorElement>(null);
  // On a phone they can be wider than the screen.
  useEffect(() => { open.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" }); }, [pathname]); // no return: newer browsers answer a scroll with a promise
  const place = placeOf(pathname);
  return place && (
    <nav className={cn("names", className)} aria-label={`Pages of ${place.label}`}>
      {place.pages.map(({ to, label, tab }) => (
        <Link key={to} to={to} ref={to === pathname ? open : undefined} aria-current={to === pathname ? "page" : undefined}>{tab ?? label}{!!counts[to] && <small> {counts[to]}</small>}{to in LISTS && <ListCount of={to} />}</Link>
      ))}
    </nav>
  );
}

/** Where the data comes from, how much there is unless the page says so itself, and the button that reads it again. */
export function DataSource({ counts = true }: { counts?: boolean }) {
  const { mode, known } = useKnownMode();
  const connected = known !== "offline" && known !== "auth" && known !== "checking";
  const { data, error, reload } = useCachedAsync("usageStats", () => api.getUsageStats());
  // What could not be counted while the connection was lost is counted once it is back.
  useEffect(() => {
    if (connected && error) reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);
  const [refreshing, setRefreshing] = useState(false);
  const saved = snapshotGeneratedAt();

  async function refresh() {
    setRefreshing(true);
    try {
      await api.refresh();
    } catch {
      /* the reload below shows what went wrong */
    }
    window.location.reload();
  }

  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-muted">
      <span className="flex">
        <ConnectionStatus mode={mode} onRetry={retry} />
        {known === "snapshot" && saved ? `, ${formatRelative(new Date(saved).toISOString())}` : ""}
      </span>
      {counts && connected && data && (
        <>
          <span>{data.projectCount} projects</span>
          <span>{formatCompact(data.sessionCount)} sessions</span>
          <span>{formatCompact(tokenTotal(data.tokens))} tokens</span>
        </>
      )}
      <JobsLink idle="Jobs" />
      {connected && (
        <Button size="sm" onClick={refresh} disabled={refreshing}>
          {refreshing ? <Spinner /> : <RefreshCw />}
          Refresh data
        </Button>
      )}
    </div>
  );
}

/** What More opens on a phone: every page by its place, and what stands in the head elsewhere. */
function AllPages({ onClose }: { onClose: () => void }) {
  const { pathname } = useLocation();
  return (
    <div className="all" onClick={(e) => (e.target as Element).closest("a") && onClose()}>
      <nav aria-label="All pages">
        {PLACES.map((place) => (
          <section key={place.label}>
            <h2>{place.label}</h2>
            <ul>
              {place.pages.map(({ to, label }) => (
                <li key={to}><Link to={to} aria-current={to === pathname ? "page" : undefined}>{label}</Link></li>
              ))}
            </ul>
          </section>
        ))}
      </nav>
      <p><ActingLink /></p>
      <DataSource />
    </div>
  );
}

/** What a page hangs up between the head and the signs: its city. The element with `data-track` in it becomes the head's thin track when it gets there. */
export function Hero({ children }: { children: ReactNode }) {
  const frame = useFrame();
  if (!frame) return children;
  return frame.hero && createPortal(children, frame.hero);
}

/**
 * A page: its title, one line about it, buttons, then the content. The page's name among those of its place is its title;
 * a page below a page (one project, one session) has a title of its own and a way back.
 * A page with a city has it in its picture, so it gives none here.
 * `fill` runs the content down to the window's edge, and `fixed` gives it exactly the window's height for pages that scroll inside themselves.
 */
export function Page({ title, subtitle, actions, back, children, fill, fixed }: { title?: ReactNode; subtitle?: ReactNode; actions?: ReactNode; back?: { to: string; label: string }; children: ReactNode; fill?: boolean; fixed?: boolean }) {
  const frame = useFrame();
  return (
    <div className={cn("page", fill && "fill", fixed && "fill exact")}>
      {frame?.named ? (
        <>
          <h1 className="sr-only">{title}</h1>
          {actions && (frame.acts === undefined ? <div className="acts">{actions}</div> : frame.acts && createPortal(actions, frame.acts))}
          {subtitle && <div className="about">{subtitle}</div>}
        </>
      ) : title && (
        <header className="head">
          <h1 title={typeof title === "string" && title.length > 40 ? title : undefined}>{title}</h1>
          {back && <span className="flex items-center gap-1"><ChevronLeft className="!w-3.5" /><Link to={back.to} className="link">{back.label}</Link></span>}
          {subtitle && <div className="sub">{subtitle}</div>}
          {actions && <div className="acts">{actions}</div>}
        </header>
      )}
      {children}
    </div>
  );
}

/** `status` is one more state in the head, for what only the desktop app has. */
export default function Layout({ children, status }: { children: ReactNode; status?: ReactNode }) {
  const { pathname } = useLocation();
  const size = useWindowSize();
  const phone = isPhone(size);
  const [opened, setMenu] = useState(false);
  const menu = opened && phone;
  const city = phone ? pathname === "/" : CITY.includes(pathname);
  const named = !city && !!placeOf(pathname)?.pages.some((p) => p.to === pathname);

  useDailyCount();

  const app = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLElement>(null);
  const shown = useRef(pathname);
  const [hero, setHero] = useState<HTMLElement | null>(null);
  const [acts, setActs] = useState<HTMLElement | null>(null);
  const frame = useMemo(() => ({ hero: city ? hero : null, named, acts: phone ? undefined : acts }), [city, hero, named, phone, acts]);

  // The city scrolls away with the page. Its track is the head's from the moment it gets there.
  const [docked, setDocked] = useState(false);
  const rail = railOf(size);
  const dock = useCallback(() => {
    const track = hero?.querySelector("[data-track]");
    setDocked(!!track && !!app.current && track.getBoundingClientRect().top - app.current.getBoundingClientRect().top <= rail);
  }, [hero, rail]);
  useEffect(() => {
    setMenu(false);
    main.current?.scrollTo(0, 0);
    app.current?.scrollTo(0, 0);
    setDocked(false);
    // What led here can be gone with the page it was on. A screen reader goes on at the new one.
    if (shown.current !== pathname && document.activeElement === document.body) main.current?.focus({ preventScroll: true });
    shown.current = pathname;
  }, [pathname]);

  // More takes the picture away, and with it what says where the track is.
  useEffect(() => {
    if (menu) app.current?.scrollTo(0, 0);
    dock();
  }, [dock, menu]);
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector(".overlay")) return;
      setMenu(false);
      document.getElementById("more")?.focus();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [menu]);

  return (
    <FrameContext.Provider value={frame}>
      <div ref={app} className={cn("app", city && "city-page", pathname === "/" && "home", city && docked && !menu && "docked", menu && "menu-open")} style={{ "--k": cityScale(size) } as CSSProperties} onScroll={city ? dock : undefined}>
        <Head phone={phone} size={size} status={status} />
        <div className="hero" ref={setHero} />
        <Signs phone={phone} menu={menu} onMenu={() => setMenu(!menu)} />
        {named && !menu && (
          <div className="tabs">
            <PlacePages />
            {!phone && <div className="acts" ref={setActs} />}
          </div>
        )}
        {menu && <AllPages onClose={() => setMenu(false)} />}
        <main ref={main} tabIndex={-1}>{children}</main>
      </div>
      <Toaster />
      <Rundown />
      <JobsPanel />
    </FrameContext.Provider>
  );
}
