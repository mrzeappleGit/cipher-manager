import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, isSnapshot } from "../api";
import { Page } from "../components/Layout";
import { Markdown } from "../components/Markdown";
import { MicButton } from "../components/MicButton";
import { Announce, Button, Choice, cn, EmptyState, ErrorState, Field, Loading, Menu, Modal, Notice, Section, Spinner, Status } from "../components/ui";
import { improveSkill, isProviderReady } from "../lib/ai";
import { generationPrompt, proposeArchitecture, type ProposedSkill } from "../lib/architect";
import { addAutomation, slugify, useAutomations } from "../lib/automations";
import { durLabel, fmtClock } from "../lib/deck";
import { formatRelative, prettyModel } from "../lib/format";
import { loadHistory, startJob, type Engine } from "../lib/jobs";
import { getSettings, useSettings } from "../lib/settings";
import { messageOf, notify, withToast } from "../lib/toast";
import { storeResult, useAsync } from "../lib/useAsync";
import type { AuditEntry, Skill } from "../types";
import { AddAutomation, AutomationTable, defaultPrompt, ModelField, Retry } from "./Automations";
import { WHOLE_ROW } from "./ProjectParts";

/** Per-skill run stats derived from the audit log. */
interface SkillStats {
  runs: number;
  failed: number;
  avgMs: number | null;
}

const FRONTMATTER = /^(---\r?\n)([\s\S]*?)(\r?\n---)/;

/** Read the `model:` value from a SKILL.md's frontmatter ("" when unset). */
function getFrontModel(text: string): string {
  const fm = FRONTMATTER.exec(text);
  const line = fm?.[2].split(/\r?\n/).find((l) => /^model\s*:/i.test(l));
  if (!line) return "";
  return line.slice(line.indexOf(":") + 1).trim().replace(/^["']|["']$/g, "");
}

/** Set/replace/remove the `model:` line in a SKILL.md's frontmatter. */
function setFrontModel(text: string, model: string): string {
  const v = model.trim();
  const fm = FRONTMATTER.exec(text);
  if (!fm) return v ? `---\nmodel: ${v}\n---\n\n${text}` : text;
  const lines = fm[2].split(/\r?\n/).filter((l) => !/^model\s*:/i.test(l));
  if (v) lines.push(`model: ${v}`);
  return fm[1] + lines.join("\n") + fm[3] + text.slice(fm[0].length);
}

export default function SkillsPage() {
  const { data, error, reload } = useAsync(() => api.getSkills().then((all) => { storeResult("skills", all); return all; }), []);
  const audit = useAsync(() => api.getAudit(500), []);
  const { actingMode } = useSettings();
  const automations = useAutomations();

  const stats = useMemo(() => {
    const m = new Map<string, { runs: number; failed: number; totalMs: number; timed: number }>();
    for (const e of audit.data ?? []) {
      const cur = m.get(e.skill) ?? { runs: 0, failed: 0, totalMs: 0, timed: 0 };
      cur.runs++;
      if (e.status === "failed") cur.failed++;
      if (e.finishedAt) {
        cur.totalMs += new Date(e.finishedAt).getTime() - new Date(e.startedAt).getTime();
        cur.timed++;
      }
      m.set(e.skill, cur);
    }
    const out = new Map<string, SkillStats>();
    for (const [k, v] of m) {
      out.set(k, { runs: v.runs, failed: v.failed, avgMs: v.timed ? v.totalMs / v.timed : null });
    }
    return out;
  }, [audit.data]);
  const [reading, setReading] = useState<Skill | null>(null);
  const [runTarget, setRunTarget] = useState<Skill | null>(null);
  const [actingWarn, setActingWarn] = useState(false);
  const [freeRun, setFreeRun] = useState(false);
  const [creator, setCreator] = useState(false);
  const [architect, setArchitect] = useState(false);
  const [adding, setAdding] = useState(false);

  /** Gate an action behind acting mode. */
  function gated(fn: () => void) {
    if (!getSettings().actingMode) setActingWarn(true);
    else fn();
  }
  const add = () => gated(() => setAdding(true));

  // A dozen fit on the screen; with more there is a field to find one.
  const many = (data?.length ?? 0) > 12;
  const [query, setQuery] = useState("");
  const found = useMemo(() => {
    const words = many ? query.toLowerCase().split(/\s+/).filter(Boolean) : [];
    return (data ?? []).filter((sk) => { const text = `${sk.name} ${sk.domain ?? ""} ${sk.description}`.toLowerCase(); return words.every((w) => text.includes(w)); });
  }, [data, many, query]);

  const groups = useMemo(() => {
    const map = new Map<string, Skill[]>();
    for (const sk of found) {
      const key = sk.domain?.trim() ?? "";
      (map.get(key) ?? map.set(key, []).get(key)!).push(sk);
    }
    // Skills without a domain come last; sort the rest alphabetically.
    return [...map].sort(([a], [b]) => (!a ? 1 : !b ? -1 : a.localeCompare(b)));
  }, [found]);

  return (
    <Page
      title="Skills"
      subtitle="Saved workflows from ~/.claude/skills"
      actions={
        <>
          <Button onClick={() => gated(() => setFreeRun(true))}>Run a prompt</Button>
          <Button title="Describe your routine and get skills proposed for it" onClick={() => setArchitect(true)}>OS architect</Button>
          <Button variant="primary" onClick={() => gated(() => setCreator(true))}>New skill</Button>
        </>
      }
    >
      {!actingMode && (
        <Notice tone="warn">
          Acting mode is off, so skills and automations don't run. <Link to="/settings?tab=ai" className="link">Turn it on in Settings</Link>
        </Notice>
      )}
      {audit.error && <Retry onRetry={() => { audit.reload(); void loadHistory(); }}>Run history unavailable: {audit.error}</Retry>}
      {many && (
        <div className="find-skill">
          <input type="search" className="field" aria-label="Find a skill" placeholder="Find a skill" title="By name, group or what it does" value={query} onChange={(e) => setQuery(e.target.value)} />
          <Announce>{query.trim() && `${found.length} of ${data!.length} skills`}</Announce>
          {query.trim() && <span aria-hidden="true">{found.length} of {data!.length}</span>}
        </div>
      )}
      <div className="space-y-7 max-md:space-y-6">
        {error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : !data ? (
          <Loading label="Finding skills…" />
        ) : data.length === 0 ? (
          <EmptyState chapter="/skills" title="No skills yet." hint="A skill is a Markdown file with a name and a description, saved as ~/.claude/skills/<name>/SKILL.md. Each one shows up here, ready to run.">
            <Button onClick={() => gated(() => setCreator(true))}>New skill</Button>
          </EmptyState>
        ) : found.length === 0 ? (
          <EmptyState title={`No skill matches “${query.trim()}”.`} />
        ) : (
          groups.map(([domain, list], i) => (
            <Section
              key={domain}
              title={
                <>
                  <span className="inline-block first-letter:uppercase">{domain || (groups.length > 1 ? "Other" : "All skills")}</span>{" "}
                  <span className="font-normal text-muted">{list.length}</span>
                </>
              }
            >
              <SkillTable heads={i === 0} brief={many} label={domain || "Skills"} skills={list} stats={stats} onRead={setReading} onRun={(sk) => gated(() => setRunTarget(sk))} />
            </Section>
          ))
        )}

        <Section
          title={<>Automations {automations.length > 0 && <span className="font-normal text-muted">{automations.length}</span>}</>}
          right={automations.length > 0 && <Button size="sm" disabled={isSnapshot()} onClick={add}>Add automation</Button>}
        >
          <AutomationTable history={audit} onGate={gated} onAdd={add} />
        </Section>
      </div>

      {reading && (
        <SkillReader
          key={reading.id}
          skill={reading}
          runs={(audit.data ?? []).filter((e) => e.skill === reading.id).slice(0, 5)}
          onSaved={reload}
          onClose={() => setReading(null)}
        />
      )}
      {runTarget && <RunModal skill={runTarget} onClose={() => setRunTarget(null)} />}
      {freeRun && <FreePromptModal onClose={() => setFreeRun(false)} />}
      {creator && <CreateSkillModal onClose={() => setCreator(false)} />}
      {architect && <ArchitectModal skills={data ?? []} onGate={gated} onClose={() => setArchitect(false)} />}
      {adding && <AddAutomation skills={data ?? []} onClose={() => setAdding(false)} />}

      <Modal
        open={actingWarn}
        title="Acting mode is off"
        onClose={() => setActingWarn(false)}
        actions={<Link to="/settings?tab=ai" className="btn btn-main" onClick={() => setActingWarn(false)}>Open Settings</Link>}
      >
        <p>
          Running a skill starts a real <code className="font-mono text-xs">claude -p</code> process on the PC. Turn on
          Acting mode in Settings first. It is off by default, so nothing runs without your say.
        </p>
      </Modal>
    </Page>
  );
}

/** One table for each group, all with the same columns. Only the first says what they are. */
function SkillTable({ heads, brief, label, skills, stats, onRead, onRun }: { heads: boolean; brief: boolean; label: string; skills: Skill[]; stats: Map<string, SkillStats>; onRead: (sk: Skill) => void; onRun: (sk: Skill) => void }) {
  return (
    <table className={cn("tbl full skills", heads && "md:on-head")} aria-label={label}>
      <colgroup className="max-md:hidden"><col className="w-[24%]" /><col /><col className="w-48" /><col className="w-24" /><col className="w-19" /><col className="w-10.5" /></colgroup>
      {heads && (
        <thead className="max-md:hidden">
          <tr>
            <th><span className="sr-only">Skill</span></th>
            <th>What it does</th>
            <th>History</th>
            <th>Changed</th>
            <th><span className="sr-only">Run</span></th>
            <th><span className="sr-only">More</span></th>
          </tr>
        </thead>
      )}
      <tbody>
        {skills.map((sk) => {
          const history = <RunHistory stats={stats.get(sk.id)} />;
          return (
            <tr key={sk.id}>
              <td className="wrap-anywhere max-md:w-full">
                <button type="button" className={WHOLE_ROW} onClick={() => onRead(sk)}>{sk.name}</button>
                {sk.model && <span className="ml-2 text-muted">{prettyModel(sk.model)}</span>}
                <p className="line-clamp-2 text-muted md:hidden">{sk.description || "No description."}</p>
                <div className="md:hidden">{history}</div>
              </td>
              <td className="wrap-anywhere max-md:hidden"><p className={cn("max-w-[90ch] text-muted", brief ? "line-clamp-1" : "line-clamp-2")} title={sk.description}>{sk.description || "No description."}</p></td>
              <td className="max-md:hidden">{history}</td>
              <td className="text-muted max-md:hidden">{sk.modified && formatRelative(sk.modified)}</td>
              <td className="does"><Button size="sm" aria-label={`Run ${sk.name}`} onClick={() => onRun(sk)}>Run</Button></td>
              <td className="does">
                <Menu title={`More for ${sk.name}`}>
                  <button type="button" onClick={() => onRead(sk)}>View skill</button>
                  <button type="button" onClick={() => withToast(api.revealPath(sk.path), { error: "Couldn't show the file" })}>Show in folder</button>
                </Menu>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function RunHistory({ stats }: { stats?: SkillStats }) {
  if (!stats) return null;
  const { runs, failed, avgMs } = stats;
  const took = avgMs !== null && (avgMs < 90_000 ? `${Math.round(avgMs / 1000)} sec` : durLabel(avgMs / 60_000));
  return (
    <div className="flex flex-wrap gap-x-3 text-muted">
      <span>{runs === 1 ? "1 run" : `${runs} runs`}{took && `, about ${took}${runs > 1 ? " each" : ""}`}</span>
      {failed > 0 && <Status tone="bad">{failed} failed</Status>}
    </div>
  );
}

/** One skill's file: to read, to edit, or to have rewritten as a draft. Nothing is saved until you say so. */
function SkillReader({ skill, runs, onSaved, onClose }: { skill: Skill; runs: AuditEntry[]; onSaved: () => void; onClose: () => void }) {
  const settings = useSettings();
  const file = useAsync(() => api.readDocument(skill.path), [skill.path]);
  const [saved, setSaved] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const text = saved ?? file.data;

  function improve(current: string) {
    setBusy(true);
    improveSkill(current, runs.map((e) => ({ status: e.status, excerpt: e.outputExcerpt })))
      .then(setDraft)
      .catch((e) => notify.error(`Couldn't improve: ${messageOf(e)}`))
      .finally(() => setBusy(false));
  }

  function save(next: string) {
    setBusy(true);
    api
      .writeSkill(skill.path, next)
      .then(() => {
        setSaved(next);
        setDraft(null);
        onSaved(); // frontmatter (name/description/model) may have changed
      })
      .catch((e) => notify.error(`Couldn't save: ${messageOf(e)}`))
      .finally(() => setBusy(false));
  }

  return (
    <Modal
      open
      size="lg"
      title={skill.name}
      unsaved={draft !== null && draft !== text}
      onClose={onClose}
      actions={
        draft !== null ? (
          <>
            <Button disabled={busy} onClick={() => setDraft(null)}>Cancel</Button>
            <Button variant="primary" disabled={busy || !draft.trim()} onClick={() => save(draft)}>{busy ? "Saving…" : "Save"}</Button>
          </>
        ) : text !== null && (
          <>
            {isProviderReady(settings) && (
              <Button disabled={busy} title="Improve with AI (uses recent run outputs; you review before saving)" onClick={() => improve(text)}>
                {busy ? <><Spinner /> Drafting…</> : "Draft improvements"}
              </Button>
            )}
            <Button disabled={busy} onClick={() => setDraft(text)}>Edit skill</Button>
          </>
        )
      }
    >
      <div className="mb-5 flex flex-wrap gap-x-4 text-muted">
        <span className="wrap-anywhere">{skill.path}</span>
        <button type="button" className="link" onClick={() => withToast(api.revealPath(skill.path), { error: "Couldn't show the file" })}>Show in folder</button>
      </div>
      {draft !== null ? (
        <>
          <ModelField value={getFrontModel(draft)} onChange={(v) => setDraft(setFrontModel(draft, v))} />
          <textarea
            className="field mt-4 h-[calc(100dvh-370px)] min-h-60 resize-none md:h-[calc(100dvh-340px)] font-mono text-xs leading-relaxed"
            aria-label="Skill text"
            autoFocus
            spellCheck={false}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
        </>
      ) : text !== null ? (
        <Markdown text={text} />
      ) : file.error ? (
        <ErrorState message={`Failed to read skill: ${file.error}`} onRetry={file.reload} />
      ) : (
        <Loading label="Reading…" />
      )}
    </Modal>
  );
}

const ENGINES = [
  { value: "claude", label: "Claude" },
  { value: "codex", label: "Codex" },
  { value: "gemini", label: "Gemini" },
] as const;

/** Claude / Codex / Gemini for headless runs, and the command the choice comes down to. */
function EngineField({ value, onChange, model = "", cwd }: { value: Engine; onChange: (e: Engine) => void; model?: string; cwd: string }) {
  const s = getSettings();
  const m = model.trim();
  const command = {
    claude: [s.claudeBin || "claude", '-p "…"', m && `--model ${m}`, s.claudeArgs],
    codex: [s.codexBin || "codex", 'exec "…"', m && `-m ${m}`],
    gemini: [s.geminiBin || "gemini", '--yolo "…"', m && `-m ${m}`],
  }[value];
  return (
    <>
      <div>
        <span className="text-muted">Engine</span>
        <Choice label="Engine" options={ENGINES} value={value} onChange={onChange} />
      </div>
      <p className="text-muted wrap-anywhere">
        Starts a real run of <code className="font-mono text-xs">{command.filter(Boolean).join(" ")}</code> in{" "}
        {cwd.trim() || s.workDir || "~/.claude"} on the PC. The output goes to Jobs.
      </p>
    </>
  );
}

function RunModal({ skill, onClose }: { skill: Skill; onClose: () => void }) {
  const [prompt, setPrompt] = useState(defaultPrompt(skill));
  const [model, setModel] = useState(skill.model ?? "");
  const [engine, setEngine] = useState<Engine>("claude");

  function run() {
    void startJob({ skill: skill.id, label: skill.name, prompt, model, engine });
    onClose();
  }

  return (
    <Modal
      open
      title={`Run ${skill.name}`}
      unsaved={prompt !== defaultPrompt(skill)}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={run} disabled={!prompt.trim()}>Run</Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Prompt">
          <textarea className="field resize-y" rows={6} autoFocus placeholder='Use the "…" skill.' value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        </Field>
        <ModelField value={model} onChange={setModel} />
        <EngineField value={engine} onChange={setEngine} model={model} cwd="" />
      </div>
    </Modal>
  );
}

function FreePromptModal({ onClose }: { onClose: () => void }) {
  const [prompt, setPrompt] = useState("");
  const [cwd, setCwd] = useState(getSettings().workDir);
  const [engine, setEngine] = useState<Engine>("claude");

  function run() {
    const t = prompt.trim();
    void startJob({
      skill: "adhoc",
      label: t.length > 48 ? `${t.slice(0, 48)}…` : t,
      prompt: t,
      cwd,
      engine,
    });
    onClose();
  }

  return (
    <Modal
      open
      title="Run a prompt"
      unsaved={!!prompt.trim()}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={run} disabled={!prompt.trim()}>Run</Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Prompt">
          <textarea className="field resize-y" rows={6} autoFocus placeholder="Summarize a repo, write a report, fix a file…" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        </Field>
        <Field label="Working folder">
          <input className="field" placeholder="~/.claude" value={cwd} onChange={(e) => setCwd(e.target.value)} />
        </Field>
        <EngineField value={engine} onChange={setEngine} cwd={cwd} />
      </div>
    </Modal>
  );
}

function CreateSkillModal({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const slug = slugify(name);

  function create() {
    void startJob({
      skill: "skill-creator",
      label: `New skill: ${slug}`,
      prompt: `Create a new Claude Code skill file at ~/.claude/skills/${slug}/SKILL.md.

It must start with YAML frontmatter:
---
name: ${slug}
description: <one line saying what the skill does and when to use it>
---

followed by clear, step-by-step markdown instructions for carrying out the skill.

What the skill should do:
${desc.trim()}

Write the file, then print its full path and final contents.`,
    });
    onClose();
  }

  return (
    <Modal
      open
      title="New skill"
      unsaved={!!(name + desc).trim()}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={create} disabled={!slug || !desc.trim()}>Create skill</Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Name" hint={slug && `Saved as ~/.claude/skills/${slug}/SKILL.md`}>
          <input className="field" autoFocus placeholder="Weekly report" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="What should it do?">
          <textarea className="field resize-y" rows={5} placeholder="Describe the workflow. Claude writes the skill file for you." value={desc} onChange={(e) => setDesc(e.target.value)} />
        </Field>
        <p className="text-muted">Claude writes the file in a run of its own. The skill is listed here once that run has finished and you reload the page.</p>
      </div>
    </Modal>
  );
}

function ArchitectModal({ skills, onGate, onClose }: { skills: Skill[]; onGate: (fn: () => void) => void; onClose: () => void }) {
  const settings = useSettings();
  const [dump, setDump] = useState("");
  const [busy, setBusy] = useState(false);
  const [proposal, setProposal] = useState<ProposedSkill[] | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());

  function propose() {
    setBusy(true);
    proposeArchitecture(dump, skills)
      .then((p) => {
        if (p.length === 0) {
          notify.info("Nothing repeatable found. Describe your recurring tasks in more detail.");
          return;
        }
        setProposal(p);
        setChecked(new Set(p.map((s) => s.slug)));
      })
      .catch((e) => notify.error(`Couldn't propose: ${messageOf(e)}`))
      .finally(() => setBusy(false));
  }

  function generate() {
    const selected = (proposal ?? []).filter((s) => checked.has(s.slug));
    if (selected.length === 0) return;
    onGate(() => {
      void startJob({
        skill: "skill-creator",
        label: `OS architect: ${selected.length} skill${selected.length === 1 ? "" : "s"}`,
        prompt: generationPrompt(selected, settings.vaultDir),
      });
      let autos = 0;
      for (const s of selected) {
        if (s.automation?.time) {
          addAutomation({
            name: s.name,
            time: s.automation.time,
            prompt: `Use the "${s.name}" skill.\n\n`,
            model: s.model ?? undefined,
            enabled: false, // opt in from the Automations list once the skill exists
          });
          autos++;
        }
      }
      if (autos > 0) notify.info(`${autos} suggested automation${autos === 1 ? "" : "s"} added, switched off. Turn ${autos === 1 ? "it" : "them"} on below when ready.`);
      onClose();
    });
  }

  const domains = useMemo(() => {
    const m = new Map<string, ProposedSkill[]>();
    for (const s of proposal ?? []) (m.get(s.domain) ?? m.set(s.domain, []).get(s.domain)!).push(s);
    return [...m.entries()];
  }, [proposal]);

  return (
    <Modal
      open
      size="lg"
      title="OS architect"
      unsaved={!!dump.trim()}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          {proposal === null ? (
            <Button variant="primary" onClick={propose} disabled={busy || dump.trim().length < 40}>
              {busy ? <><Spinner /> Proposing…</> : "Propose skills"}
            </Button>
          ) : (
            <Button variant="primary" onClick={generate} disabled={checked.size === 0}>
              Generate {checked.size} skill{checked.size === 1 ? "" : "s"}
            </Button>
          )}
        </>
      }
    >
      {proposal === null ? (
        <>
          <p className="mb-3 text-muted">
            What do you do day to day, at work and in your own time? Which tasks repeat? Type or talk, just as it comes to mind. The
            more concrete you are, the better the proposed skills.
          </p>
          <div className="field-box [&>button]:self-end">
            <textarea
              aria-label="What you do day to day"
              rows={9}
              autoFocus
              placeholder="Every morning I check the news and my competitors, each week I have to report on…"
              value={dump}
              onChange={(e) => setDump(e.target.value)}
            />
            <MicButton label="Say what you do" onText={(t) => setDump((d) => (d ? `${d} ${t}` : t))} />
          </div>
        </>
      ) : (
        <div className="space-y-6">
          {domains.map(([domain, list]) => (
            <Section key={domain} small title={<span className="inline-block first-letter:uppercase">{domain}</span>}>
              {list.map((s) => (
                <label key={s.slug} className="row items-start py-2">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={checked.has(s.slug)}
                    onChange={() =>
                      setChecked((c) => {
                        const n = new Set(c);
                        n.has(s.slug) ? n.delete(s.slug) : n.add(s.slug);
                        return n;
                      })
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <b>{s.name}</b>
                    <span className="ml-2 text-muted">{[s.model && prettyModel(s.model), s.automation && `every day ${fmtClock(s.automation.time)}`].filter(Boolean).join(", ")}</span>
                    <span className="block text-muted">{s.description}</span>
                  </span>
                </label>
              ))}
            </Section>
          ))}
          <p className="text-muted">
            One run writes the file of every ticked skill, and it needs Acting mode. Suggested automations are added switched off.
            Turn them on in the Automations list once the skills exist. Reload the page when the run has finished.
          </p>
        </div>
      )}
    </Modal>
  );
}
