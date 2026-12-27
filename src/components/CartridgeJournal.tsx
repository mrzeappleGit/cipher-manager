import { BookOpen, ChevronLeft, ChevronRight, CircleAlert, Clock3, Layers3, Terminal } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import { useCity } from "../lib/cityData";
import { useDay } from "../lib/day";
import { dueLabel, fmtTime, relLabel } from "../lib/deck";
import { openJobs } from "../lib/jobs";
import { CartridgeArt, cartridgeStyle } from "./CartridgeArt";
import { JournalPages } from "./JournalPages";
import { cn, TryAgain } from "./ui";
import "../journal.css";

type Props = { city: ReturnType<typeof useCity>; day: ReturnType<typeof useDay>; locked: boolean };
const PER_SHELF = 6;

function tabName(name: string) {
  const words = name.replace(/([a-z])([A-Z])/g, "$1 $2").split(/[\s._-]+/).filter(Boolean);
  const letters = words.length > 1 ? words.map(word => Array.from(word)[0]) : Array.from(name);
  return letters.slice(0, 2).join("").toUpperCase();
}

function DayStrip({ city: { needs, running }, day }: Pick<Props, "day" | "city">) {
  const { current, next, later, now, state } = day;
  const meeting = current ?? next ?? later;
  const when = current ? "until " + fmtTime(current.end) : next ? relLabel(next.start, now) : later ? dueLabel(later.start, now) : "";
  return (
    <footer className="journal-status">
      {state === "off" ? <span>Connect your calendar to see your day here. <Link className="link" to="/settings?tab=calendar">Calendar settings</Link></span>
        : state === "down" ? <span>Your calendar couldn't load. <TryAgain label="Try again to load the calendar" onRetry={day.reload} /></span>
        : <Link to="/deck"><Clock3 /><span className="truncate">{meeting?.title ?? (state === "loading" ? "Reading your calendar…" : "Calendar & tasks")}</span> {when}</Link>}
      {needs.length > 0 && <button type="button" className="attention" onClick={() => {
        const target = document.getElementById("needs-you");
        target?.scrollIntoView({ block: "start" });
        target?.focus({ preventScroll: true });
      }}><CircleAlert />{needs.length} waiting for you</button>}
      {running.length > 0 && <button type="button" onClick={() => openJobs()}><Terminal />{running.length} {running.length === 1 ? "job" : "jobs"} running</button>}
    </footer>
  );
}

/** Every project stays reachable. Only paint the six cartridges on the current shelf. */
export function CartridgeJournal({ city, day, locked }: Props) {
  const { projects, lots, loading, error, reload } = city;
  const [selected, select] = useState<string>();
  const [reading, setReading] = useState(false);
  const [right, setRight] = useState(false);
  const current = useRef<HTMLButtonElement>(null);
  const order = useMemo(() => [...(projects ?? [])].sort((a, b) =>
    (Date.parse(b.lastActivity ?? "") || 0) - (Date.parse(a.lastActivity ?? "") || 0)), [projects]);
  const index = Math.max(0, order.findIndex(p => p.id === selected));
  const project = order[index];
  const start = Math.floor(index / PER_SHELF) * PER_SHELF;
  const shelf = order.slice(start, start + PER_SHELF);
  const pages = Math.ceil(order.length / PER_SHELF);
  const page = start / PER_SHELF;
  const shouldFocus = useRef(false);

  useEffect(() => {
    const button = current.current;
    if (shouldFocus.current) button?.focus({ preventScroll: true });
    shouldFocus.current = false;
    // Only move the horizontal shelf. A refresh must never scroll the rest of Today.
    const rack = button?.parentElement;
    if (button && rack && !reading) {
      const center = () => {
        if (rack.scrollWidth > rack.clientWidth) rack.scrollLeft = button.offsetLeft - (rack.clientWidth - button.offsetWidth) / 2;
      };
      center();
      const observer = new ResizeObserver(center);
      observer.observe(rack);
      return () => observer.disconnect();
    }
  }, [project?.id, reading]);

  function choose(i: number, keyboard = false) {
    shouldFocus.current = keyboard;
    select(order[(i + order.length) % order.length].id);
    setRight(false);
  }

  function turn(direction: number) {
    choose(((page + direction + pages) % pages) * PER_SHELF);
  }

  function cartridge(p: typeof project, i: number, tab: boolean) {
    const { color, art } = cartridgeStyle(p.name);
    const lot = lots.find(l => l.id === p.id);
    const count = lot?.lit ?? 0;
    const selected = index === start + i;
    const title = [p.name, count + (count === 1 ? " session" : " sessions") + " in the last 7 days",
      lot?.needs && lot.needs + " waiting for you", lot?.running && "Job running"].filter(Boolean).join(" · ");
    return (
      <button key={p.id} type="button" ref={selected ? current : null} title={[title, p.path].filter(Boolean).join("\n")} aria-label={title}
        aria-pressed={selected} className={tab ? "journal-tab" : "journal-case"}
        style={{ "--tab-color": color } as CSSProperties} onClick={() => choose(start + i)}>
        {tab ? <span>{tabName(p.name)}</span> : <CartridgeArt name={p.name} count={count} selected={selected} art={art} color={color} />}
        {!tab && !!lot?.needs && <span className="needs">{lot.needs}</span>}
        {!tab && lot?.running && <span className="case-running"><Terminal /></span>}
      </button>
    );
  }

  return (
    <section className={cn("journal", reading && "journal-folded")} aria-label="Project journal"
      onKeyDown={e => {
        if (!project || e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey ||
          (e.target as HTMLElement).closest("input, textarea, select, [contenteditable], [role=dialog]")) return;
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          choose(index + (e.key === "ArrowRight" ? 1 : -1), true);
        } else if (!e.repeat && e.key.toLowerCase() === "r") {
          e.preventDefault();
          shouldFocus.current = true;
          setReading(!reading);
        }
      }}>
      <div className="project-shelf">
        <div className="shelf-heading">
          <h1><span className="sr-only">Today · </span>{reading ? "Project journal" : "Project shelf"}</h1>
          {pages > 1 && <div className="shelf-turn">
            <button type="button" aria-label="Previous shelf" onClick={() => turn(-1)}><ChevronLeft /></button>
            <span>{page + 1} / {pages}</span>
            <button type="button" aria-label="Next shelf" onClick={() => turn(1)}><ChevronRight /></button>
          </div>}
          <div className="shelf-tools">
            <span>{city.sessions} {city.sessions === 1 ? "session" : "sessions"} in the last 7 days</span>
            {project && <button type="button" aria-keyshortcuts="R" aria-pressed={reading} onClick={() => setReading(!reading)}>
              {reading ? <><Layers3 />Show shelf</> : <><BookOpen />Reading view</>}
            </button>}
          </div>
        </div>
        {!project ? <div className="shelf-empty">{error ? <>Projects couldn't load. <TryAgain onRetry={reload} /></> :
          loading ? "Reading your projects…" : <>Your projects will appear here after the first session. <Link to="/projects" className="link">All projects</Link></>}</div>
          : !reading && <div className="shelf-stage">
            <div className="journal-rack" role="group" aria-label="Choose a project">{shelf.map((p, i) => cartridge(p, i, false))}</div>
          </div>}
      </div>
      {project && <div className="journal-desk">
        <div className="journal-switch">{["Journal", "Next session"].map((label, i) =>
          <button key={label} type="button" aria-pressed={right === !!i} onClick={() => setRight(!!i)}>{label}</button>)}</div>
        <div className="journal-book">
          <div className={cn("journal-pages", right && "flipped")}>
            <JournalPages key={project.id} project={project} projects={order} number={index * 2 + 1} locked={locked} />
          </div>
          {reading && <div className="journal-tabs" role="group" aria-label="Choose a project">{shelf.map((p, i) => cartridge(p, i, true))}</div>}
        </div>
      </div>}
      <DayStrip city={city} day={day} />
    </section>
  );
}
