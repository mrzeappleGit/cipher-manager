import { X } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { newLocalId } from "../lib/id";
import { getMission, updateMission, type Mission, type MissionSource } from "../lib/missions";
import { useSettings } from "../lib/settings";
import { useAsync } from "../lib/useAsync";
import type { DocFile } from "../types";
import { useDeckData } from "./DeckReminders";
import { Button, focusGroup, IconButton, Loading, Notice, Section, TryAgain } from "./ui";

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

/** The sources of a mission: what is in its prompt, and what can be added to it. */
export function MissionContext({ mission, locked }: { mission: Mission; locked: boolean }) {
  const settings = useSettings();
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const calendar = useDeckData();
  const sources = useAsync(async () => {
    const results = await Promise.allSettled([api.getDocuments(), settings.vaultDir ? api.listVault(settings.vaultDir) : Promise.resolve([])]);
    const docs = results[0].status === "fulfilled" ? [...results[0].value.plans, ...results[0].value.memory.flatMap((g) => g.docs)] : [];
    const vault = results[1].status === "fulfilled" ? results[1].value : [];
    return { docs: [...docs, ...vault], errors: results.flatMap((r) => r.status === "rejected" ? [errorText(r.reason)] : []) };
  }, [settings.vaultDir]);

  async function add(doc: DocFile) {
    setBusy(true);
    setError("");
    try {
      const vault = doc.kind === "vault";
      const text = await (vault ? api.readVaultFile(settings.vaultDir, doc.path) : api.readDocument(doc.path));
      attach({ id: newLocalId("s-"), kind: vault ? "vault" : "document", title: doc.name.slice(0, 200), href: `/documents?file=${encodeURIComponent(doc.path)}&kind=${vault ? "vault" : "document"}`, text });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  function attach(source: MissionSource) {
    const current = getMission(mission.id);
    if (!current || locked || current.runs.some((r) => ["launching", "running"].includes(r.status)) || current.sources.some((s) => s.href === source.href && s.title === source.title)) return;
    try {
      updateMission(mission.id, { sources: [...current.sources, source] });
    } catch (e) {
      setError(errorText(e));
    }
  }

  const option = (key: string, name: string, onClick: () => void) => (
    <li key={key}>
      <button type="button" className="row min-h-8 disabled:text-muted max-md:min-h-10" title={`Add ${name}`} onClick={onClick}><span className="line-clamp-2 [overflow-wrap:anywhere]">{name}</span></button>
    </li>
  );

  return (
    <Section small title="Sources" right={`${mission.sources.length} of 12`}>
      {mission.sources.length > 0 ? (
        <p className="py-1 text-muted">Cipher gets only these excerpts. Open one to read exactly what is sent.</p>
      ) : (
        <p className="py-1 text-muted">None yet. Add a note, document, meeting or task that this mission should build on.</p>
      )}
      <ul>
        {mission.sources.map((s) => (
          <li key={s.id} className="flex items-start gap-1.5">
            <details className="min-w-0 flex-1">
              <summary className="py-1.5 max-md:py-2.5 [overflow-wrap:anywhere]">{s.title}</summary>
              <div className="pb-3 pl-4">
                <p className="selectable max-h-56 overflow-auto whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">{s.text}</p>
                <Link to={s.href} className="link mt-2.5 inline-block">Open source</Link>
              </div>
            </details>
            <IconButton title={`Remove ${s.title}`} disabled={locked} onClick={(e) => { focusGroup(e.currentTarget); updateMission(mission.id, { sources: mission.sources.filter((item) => item.id !== s.id) }); }}><X /></IconButton>
          </li>
        ))}
      </ul>
      <details>
        <summary className="py-1.5 max-md:py-2.5">Add a source</summary>
        <fieldset disabled={locked || busy || mission.sources.length >= 12} className="min-w-0 space-y-2 pt-1 pb-2">
          <input aria-label="Find context sources" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a document or note…" className="field" />
          {sources.loading && <Loading label="Reading your documents and notes…" />}
          {sources.data && sources.data.errors.length > 0 && (
            <Notice tone="warn" className="mb-0 [overflow-wrap:anywhere]">
              Some sources couldn't be read. <TryAgain onRetry={sources.reload} />
              {sources.data.errors.map((e) => <p key={e} className="selectable">{e}</p>)}
            </Notice>
          )}
          <ul className="-mx-2 max-h-52 overflow-y-auto px-2">
            {sources.data?.docs.filter((d) => d.name.toLowerCase().includes(filter.toLowerCase())).slice(0, 30).map((d) => option(`${d.kind}-${d.path}`, d.name, () => void add(d)))}
          </ul>
          {calendar.data?.live && (
            <details>
              <summary className="py-1.5 max-md:py-2.5">Calendar & tasks</summary>
              <ul className="-mx-2 max-h-52 overflow-y-auto px-2">
                {calendar.data.events.filter((e) => new Date(e.end).getTime() > Date.now()).slice(0, 8).map((e) => option(`${e.start}-${e.title}`, e.title, () => attach({ id: newLocalId("s-"), kind: "calendar", title: e.title.slice(0, 200), href: "/deck", text: `${e.title}\n${e.start}–${e.end}\n${e.location}\n${e.who}\n${e.description ?? ""}` })))}
                {calendar.data.tasks.slice(0, 15).map((t) => option(t.id, t.name, () => attach({ id: newLocalId("s-"), kind: "task", title: t.name.slice(0, 200), href: "/deck", text: `${t.name}\nProject: ${t.proj}\nDue: ${t.due}\nAssigned to: ${t.assignee ?? "Unassigned"}` })))}
              </ul>
            </details>
          )}
          <Button size="sm" onClick={sources.reload}>Refresh sources</Button>
        </fieldset>
      </details>
      {error && <Notice tone="bad" className="mt-2 mb-0">{error}</Notice>}
    </Section>
  );
}
