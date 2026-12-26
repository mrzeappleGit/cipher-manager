import { useState, type ReactNode } from "react";
import { Page } from "../components/Layout";
import { Choice, cn, Section } from "../components/ui";
import { useWindowSize } from "../lib/frame";
import { countByStatus, ROADMAP, STATUS_LABEL, type RoadmapPhase, type RoadmapStatus } from "../lib/roadmap";

const word = (status: RoadmapStatus) => STATUS_LABEL[status].toLowerCase();

export default function RoadmapPage() {
  const [project, setProject] = useState("all");
  const [status, setStatus] = useState<RoadmapStatus | "all">("all");

  const { width } = useWindowSize();
  const columns = width < 820 ? 1 : width < 1180 ? 2 : 3;

  const visible = project === "all" ? ROADMAP : ROADMAP.filter((p) => p.id === project);
  const totals = countByStatus(visible);
  const count = totals.shipped + totals["in-progress"] + totals.planned;
  const next = (["in-progress", "planned"] as const)
    .filter((s) => status === "all" || status === s)
    .flatMap((s) => visible.flatMap((p) => p.phases.flatMap((phase) => phase.items.filter((i) => i.status === s).map((item) => ({ ...item, project: p.name })))));

  return (
    <Page title="Roadmap" subtitle={`What's shipped and what's next across the Cipher suite: ${count} items, ${count ? Math.round((totals.shipped / count) * 100) : 0}% shipped`}>
      <div className="mb-8 flex flex-wrap gap-x-10 gap-y-2">
        <Choice label="Project" options={[{ value: "all", label: "All projects" }, ...ROADMAP.map((p) => ({ value: p.id, label: p.name }))]} value={project} onChange={setProject} />
        <Choice
          label="Status"
          options={[{ value: "all" as const, label: "All items" }, ...(["shipped", "in-progress", "planned"] as const).map((s) => ({ value: s, label: `${totals[s]} ${word(s)}`, disabled: totals[s] === 0 }))]}
          value={status}
          onChange={setStatus}
        />
      </div>

      <div className="space-y-10">
        {status !== "shipped" && (
          <Section title="Next" right={next.length > 0 && `${next.length} open`}>
            {next.length === 0 && <p className="py-1 text-muted">Nothing {status === "all" ? "in progress or planned" : word(status)} right now.</p>}
            {next.length > 0 && (
              <Columns count={columns} items={next} label="Next">
                {(item) => (
                  <li key={`${item.project}/${item.title}`} className="item">
                    <span className="flex justify-between gap-5"><b>{item.title}</b><span className="flex-none text-muted">{word(item.status)}</span></span>
                    {item.detail && <span className="block text-muted">{item.detail}</span>}
                    <span className="block text-sm text-faint">{item.project}</span>
                  </li>
                )}
              </Columns>
            )}
          </Section>
        )}

        {(status === "all" || status === "shipped") &&
          visible.map((p) => {
            const { shipped, planned, "in-progress": open } = countByStatus([p]);
            return (
              <Section key={p.id} title={p.name} right={`${shipped} of ${shipped + planned + open} shipped`}>
                <p className="pt-1 pb-3 text-muted">{p.tagline}</p>
                {/* One without anything shipped is all in Next. */}
                <Columns count={columns} items={p.phases.filter((phase) => countPhase(phase) > 0)} label={`Phases of ${p.name}`}>
                  {(phase) => <Phase key={phase.name} phase={phase} all={status === "all"} />}
                </Columns>
              </Section>
            );
          })}
      </div>
    </Page>
  );
}

const countPhase = (phase: RoadmapPhase) => phase.items.filter((i) => i.status === "shipped").length;

/** Down the first column, then down the next. Each grows on its own, so what is opened in one moves nothing in the others. */
function Columns<T>({ items, count, label, children }: { items: T[]; count: number; label: string; children: (item: T) => ReactNode }) {
  const each = Math.ceil(items.length / count);
  return (
    <div className="roadmap" role="group" aria-label={label}>
      {Array.from({ length: Math.ceil(items.length / each) || 0 }, (_, c) => <ul key={c} className={cn(c > 0 && "after-line early")}>{items.slice(c * each, (c + 1) * each).map(children)}</ul>)}
    </div>
  );
}

/** A phase as its name, what it is about and how much of it is done, until it is opened. */
function Phase({ phase, all }: { phase: RoadmapPhase; all: boolean }) {
  const shipped = countPhase(phase);
  return (
    <li className="phase">
      <details>
        <summary>
          <span>
            <span className="name">{phase.name}</span>
            <span className="flex-none text-muted">{shipped < phase.items.length && `${shipped} of `}{phase.items.length} shipped</span>
            {phase.note && phase.note !== "shipped" && <span className="note">{phase.note}</span>}
          </span>
        </summary>
        <ul>
          {phase.items.filter((i) => all || i.status === "shipped").map((item) => (
            <li key={item.title} className="py-1.5">
              <span className="flex justify-between gap-5"><span className="font-medium">{item.title}</span>{item.status !== "shipped" && <span className="flex-none text-muted">{word(item.status)}</span>}</span>
              {item.detail && <span className="block text-muted">{item.detail}</span>}
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}
