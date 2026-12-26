import { api } from "../api";
import { buildInsights } from "../lib/insights";
import { useCachedAsync } from "../lib/useAsync";
import type { UsageStats } from "../types";
import { Section } from "./ui";

export function Insights({ usage }: { usage: UsageStats }) {
  const { data: projects } = useCachedAsync("projects", () => api.listProjects());
  const insights = buildInsights(usage, projects ?? []);
  return (
    <Section id="insights" title="Insights" className="after-line">
      {insights.length === 0 && <p className="py-1 text-muted">Nothing notable right now, all steady.</p>}
      <ul className="grid grid-cols-1 gap-x-16 min-[820px]:max-[1179px]:grid-cols-2">
        {insights.map((i) => (
          <li key={i.id} className="max-w-[60ch] py-1.5">
            <b>{i.title}</b>
            <p className="text-muted">{i.detail}</p>
          </li>
        ))}
      </ul>
    </Section>
  );
}
