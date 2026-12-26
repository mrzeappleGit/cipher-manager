// Tools the AI shell can call (lib/shell.ts runs the loop). Every tool wraps a
// function the app already has — this file only maps arguments and turns
// results into plain text for the model. Tiers: "read" always runs; "act"
// needs Acting mode; "confirm" needs Acting mode and pauses for Approve/Deny.

import { api } from "../api";
import { fetchDeck } from "../components/DeckReminders";
import * as deck from "./deck";
import { addTodo, getTodos, toggleTodo } from "./deckStore";
import { closeField } from "./field";
import { startJob } from "./jobs";
import { startMeetingRecording, stopMeetingRecording } from "./meetingRec";
import { buildPrep } from "./prep";
import { notesRoot, recallAnswer } from "./recall";
import { keyRef } from "./secrets";
import { getSettings } from "./settings";
import { finderSources, rankHits, type ScopeId } from "./universal";
import { searchSources } from "./useSourceSearch";
import { SCREENS } from "./navigation";

// ponytail: in Acting mode, act-tier tools run without a question.
// Upgrade path: a setting that moves `home` to confirm.
export type Tier = "read" | "draft" | "act" | "confirm";
export type ToolInput = Record<string, unknown>;

export interface ToolOutput {
  text: string;
  /** Set when the tool started a headless job the shell should report back on. */
  jobId?: string;
}

export interface ShellTool {
  name: string;
  description: string;
  input_schema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  tier: Tier | ((input: ToolInput) => Tier);
  /** Plain words for the approval card and the spoken "Want me to …?". */
  summary?: (input: ToolInput) => string;
  run: (input: ToolInput) => Promise<string | ToolOutput>;
}

/** Pages the shell may open — the app's top-level routes. */
export const ROUTES = SCREENS.map((screen) => screen.to);

const SCOPES = ["all", "session", "note", "project", "document", "skill", "file", "app", "screenshot"];

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
/** Up to 80 characters, cut between words. */
const cut = (text: string) => (text.length > 80 ? `${text.slice(0, 80).replace(/\s+\S*$/, "")}…` : text);

function vaultDir(): string {
  const dir = getSettings().vaultDir.trim();
  if (!dir) throw new Error("The vault folder isn't set in Settings.");
  return dir;
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Door, lock, garage, gate and alarm commands can't be taken back — always ask. */
export function homeTier(command: string): Tier {
  return /\b(un)?lock\w*|\b(garage|doors?|gates?|alarms?|deadbolts?|security|siren)\b/i.test(command)
    ? "confirm"
    : "act";
}

export function tierOf(tool: ShellTool, input: ToolInput): Tier {
  return typeof tool.tier === "function" ? tool.tier(input) : tool.tier;
}

// Home Assistant keeps a conversation for two minutes, so "and the kitchen
// too" lands in the same HA conversation.
let haConv: { id: string; at: number } | null = null;

async function agendaText(): Promise<string> {
  const s = getSettings();
  const d = await fetchDeck();
  const now = new Date();
  const hidden = new Set(s.hiddenTags.map((t) => t.toLowerCase()));
  const all = deck.parseEvents(d);
  const events = deck.todaysEvents(all, now).filter((e) => e.kind !== "Block");
  const tasks = deck.parseTasks(d).filter((t) => !t.tags.some((tag) => hidden.has(tag.toLowerCase())));
  const by = (b: deck.Bucket) => tasks.filter((t) => deck.taskBucket(t.due, now) === b);
  const fmt = (t: deck.ParsedTask) => `- ${t.name} (${deck.dueLabel(t.due, now)}${t.proj ? `, ${t.proj}` : ""})`;

  const lines = [`Now: ${now.toLocaleString()}${d.live ? "" : " (sample data — the calendar feeds are unreachable)"}`];
  lines.push(events.length ? "Meetings today:" : "No meetings today.");
  for (const e of events) {
    const when = e.end <= now ? "done" : e.start <= now ? "happening now" : deck.relLabel(e.start, now);
    lines.push(`- ${deck.fmtTime(e.start)}–${deck.fmtTime(e.end)} ${e.title} (${when})`);
  }
  const next = deck.currentOrNext(all, now);
  if (next && !deck.sameDay(next.event.start, now)) {
    lines.push(`Next meeting: ${next.event.title}, ${next.event.start.toLocaleString()}`);
  }
  const overdue = by("Overdue");
  const dueToday = by("Today");
  lines.push(overdue.length ? `Overdue (${overdue.length}):` : "Nothing overdue.", ...overdue.slice(0, 10).map(fmt));
  lines.push(dueToday.length ? `Due today (${dueToday.length}):` : "Nothing due today.", ...dueToday.map(fmt));
  return lines.join("\n");
}

function startedJob(id: string | null, label: string): ToolOutput {
  if (!id) throw new Error("The job didn't start — the notification says why.");
  return { text: `Started job ${id} (${label}). Its result will arrive in this thread when it finishes.`, jobId: id };
}

export const SHELL_TOOLS: ShellTool[] = [
  {
    name: "open_mission", description: "Open an existing mission in the workspace by its saved ID.",
    input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, tier: "read",
    run: async (i) => { const store = await import("./missions"); await store.missionsReady; const m = store.getMission(str(i.id)); if (!m) throw new Error("Mission not found."); window.location.hash = `#/missions/${m.id}`; return `Opened ${m.title}.`; },
  },
  {
    name: "list_missions", description: "List saved mission objectives, states and next steps. Does not start work.",
    input_schema: { type: "object", properties: {} }, tier: "read",
    run: async () => {
      const store = await import("./missions"); await store.missionsReady;
      return JSON.stringify(store.getMissions().filter((m) => m.status !== "archived" && !m.goal?.archived).slice(0, 30).map((m) => ({ id: m.id, title: m.title, status: m.status, objective: m.objective.slice(0, 600), href: `/missions/${m.id}` })));
    },
  },
  {
    name: "get_mission", description: "Read a mission's saved plan, selected context, runs, and revision. Read this before requesting a mission launch.",
    input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, tier: "read",
    run: async (i) => {
      const store = await import("./missions"); await store.missionsReady;
      const m = store.getMission(str(i.id)); if (!m) throw new Error("Mission not found.");
      const brief = m.projectId ? store.getProjectBrief(m.projectId) : undefined;
      return JSON.stringify({ id: m.id, title: m.title, objective: m.objective, status: m.status, engine: m.engine, cwd: m.cwd, skill: m.skill, revision: `${m.updatedAt}:${brief?.version ?? 0}`, plan: m.plan, sources: m.sources.map((s) => ({ title: s.title, href: s.href })), runs: m.runs.map((r) => ({ jobId: r.jobId, status: r.status, error: r.error })), href: `/missions/${m.id}` });
    },
  },
  {
    name: "create_mission", description: "Create a local mission draft from an objective; no job starts. Use for substantial work the user wants planned and tracked.",
    input_schema: { type: "object", properties: { objective: { type: "string" }, title: { type: "string" } }, required: ["objective"] }, tier: "draft",
    run: async (i) => { const store = await import("./missions"); await store.missionsReady; const m = store.createMission(str(i.objective), { cwd: getSettings().workDir, ...(str(i.title) ? { title: str(i.title) } : {}) }); return JSON.stringify({ id: m.id, title: m.title, status: m.status, href: `/missions/${m.id}`, message: "Draft saved. Review its plan and context before starting." }); },
  },
  {
    name: "update_mission_draft", description: "Propose a mission's objective or checklist as a local editable draft. Does not execute or mark results verified.",
    input_schema: { type: "object", properties: { id: { type: "string" }, objective: { type: "string" }, steps: { type: "array", items: { type: "string" }, maxItems: 30 } }, required: ["id"] }, tier: "draft",
    run: async (i) => {
      const store = await import("./missions"); await store.missionsReady;
      const m = store.getMission(str(i.id)); if (!m) throw new Error("Mission not found.");
      if (m.runs.some((r) => ["launching", "running", "uncertain"].includes(r.status))) throw new Error("Review the active run before changing its draft.");
      const patch: Partial<typeof m> = {};
      if (typeof i.objective === "string") patch.objective = i.objective;
      if (i.steps !== undefined) {
        if (!Array.isArray(i.steps) || !i.steps.every((s) => typeof s === "string")) throw new Error("Checklist steps must be text.");
        patch.plan = i.steps.map((text, n) => ({ id: `assistant-step-${n}`, text: String(text), done: false }));
      }
      store.updateMission(m.id, patch); return `Saved editable draft for ${m.title}. Open /missions/${m.id} to review it.`;
    },
  },
  {
    name: "start_mission", description: "Start a reviewed saved mission using its configured engine and context. Requires the exact revision returned by get_mission and user approval.",
    input_schema: { type: "object", properties: { id: { type: "string" }, revision: { type: "string" } }, required: ["id", "revision"] }, tier: "confirm",
    summary: (i) => `start mission ${str(i.id)} at the reviewed revision ${str(i.revision)}`,
    run: async (i) => {
      const store = await import("./missions"); await store.missionsReady;
      const m = store.getMission(str(i.id)); if (!m) throw new Error("Mission not found.");
      const brief = m.projectId ? store.getProjectBrief(m.projectId) : undefined;
      if (str(i.revision) !== `${m.updatedAt}:${brief?.version ?? 0}`) throw new Error("Mission or shared brief changed. Read and review its current revision before starting.");
      const { startMission } = await import("./missionExecution");
      return startedJob(await startMission(m.id, str(i.revision)), m.title);
    },
  },
  {
    name: "get_agenda",
    description:
      "Today's meetings (times, done or upcoming), the next meeting, and overdue / due-today tasks from the user's calendar and Asana.",
    input_schema: { type: "object", properties: {} },
    tier: "read",
    run: agendaText,
  },
  {
    name: "get_brief",
    description: "Today's morning brief from the vault, if one has been written.",
    input_schema: { type: "object", properties: {} },
    tier: "read",
    run: async () => {
      const dir = vaultDir();
      const files = await api.listVault(dir);
      const brief = files.find((f) =>
        f.name.toLowerCase().replace(/\\/g, "/").includes(`output/briefs/brief-${today()}`)
      );
      if (!brief) return "There's no brief for today yet. The morning-brief skill writes one (run_skill).";
      return api.readVaultFile(dir, brief.path);
    },
  },
  {
    name: "get_todos",
    description: "The user's personal to-do list with ids, open items first.",
    input_schema: { type: "object", properties: {} },
    tier: "read",
    run: async () => {
      const all = getTodos();
      if (!all.length) return "No to-dos.";
      const open = all.filter((t) => !t.done).map((t) => `- [ ] ${t.text} (id ${t.id})`);
      const done = all.filter((t) => t.done).slice(0, 10).map((t) => `- [x] ${t.text} (id ${t.id})`);
      return [...open, ...done].join("\n");
    },
  },
  {
    name: "search",
    description:
      "Search everything the user has: Claude/Codex sessions, vault notes, projects, documents, skills, local files, apps and screenshots. Returns names, locations and snippets.",
    input_schema: {
      type: "object",
      properties: { query: { type: "string" }, scope: { type: "string", enum: SCOPES } },
      required: ["query"],
    },
    tier: "read",
    run: async (i) => {
      const q = str(i.query);
      if (q.length < 2) return "Enter at least two characters to search.";
      const scope = (SCOPES.includes(str(i.scope)) ? str(i.scope) : "all") as ScopeId;
      const { hits, issues } = await searchSources(finderSources(q, scope));
      const lines = rankHits(hits, q).slice(0, 12).map(
        (h) =>
          `- [${h.kind}] ${h.name} — ${h.where}${h.snippet ? `: ${h.snippet.slice(0, 160)}` : ""} (${h.via === "app" ? "route" : "path"}: ${h.target})`
      );
      if (issues.length) {
        const labels = issues.map(({ label, state }) => `${label} (${state})`);
        lines.unshift(`Search incomplete — ${labels.join(", ")}.`);
      }
      return lines.join("\n") || `Nothing found for "${q}".`;
    },
  },
  {
    name: "recall",
    description:
      "Answer a question from the user's own history — past sessions, meeting notes and vault notes. Use for 'how did I…', 'what did we decide…', 'when did we…'.",
    input_schema: { type: "object", properties: { question: { type: "string" } }, required: ["question"] },
    tier: "read",
    run: async (i) => (await recallAnswer(str(i.question))) ?? "Nothing relevant in the user's history.",
  },
  {
    name: "read_note",
    description:
      "Read a markdown note from the vault. Pass a vault-relative path (e.g. output/briefs/brief-2026-09-30.md) or the absolute path from a search result.",
    input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    tier: "read",
    run: async (i) => {
      const dir = vaultDir();
      const p = str(i.path);
      if (!p) throw new Error("path is required.");
      const abs = /^([a-zA-Z]:)?[\\/]/.test(p) ? p : `${dir.replace(/[\\/]+$/, "")}\\${p.replace(/\//g, "\\")}`;
      // Search hits can sit in the wider notes folder; the backend confines the read to whichever root we name.
      const notes = notesRoot();
      const inNotes = notes !== "" && abs.toLowerCase().startsWith(notes.toLowerCase());
      return api.readVaultFile(inNotes ? notes : dir, abs);
    },
  },
  {
    name: "meeting_prep",
    description:
      "Prep for a meeting by its title: open action items for the people in it, the last related meeting's summary, and related notes.",
    input_schema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
    tier: "read",
    run: async (i) => {
      const p = await buildPrep(str(i.title));
      const out: string[] = [];
      for (const action of p.followUps.slice(0, 24)) {
        out.push("Open action from " + action.source.title + " — " + action.text);
      }
      if (p.lastMeeting) {
        out.push(`Last meeting (${p.lastMeeting.date ?? "undated"}) "${p.lastMeeting.title}": ${p.lastMeeting.summary}`);
      }
      if (p.related.length) out.push(`Related notes: ${p.related.map((r) => r.name).join(", ")}`);
      return out.join("\n") || "Nothing on file for that meeting.";
    },
  },
  {
    name: "list_jobs",
    description: "Recent headless jobs (skills, Claude runs) with status and the end of their output.",
    input_schema: { type: "object", properties: {} },
    tier: "read",
    run: async () => {
      const jobs = (await api.listJobs()).slice(0, 10);
      if (!jobs.length) return "No jobs.";
      return jobs
        .map((j) => {
          const tail = j.status === "running" ? "" : ` — ${j.output.replace(/\s+/g, " ").trim().slice(-300)}`;
          return `- ${j.id} "${j.label}": ${j.status}, started ${j.startedAt}${tail}`;
        })
        .join("\n");
    },
  },
  {
    name: "list_skills",
    description: "Installed skills (id and description) that run_skill can start.",
    input_schema: { type: "object", properties: {} },
    tier: "read",
    run: async () =>
      (await api.getSkills()).map((s) => `- ${s.id}: ${s.description || s.name}`).join("\n") || "No skills installed.",
  },
  {
    name: "list_scripts",
    description: "The user's quick scripts that run_script can run.",
    input_schema: { type: "object", properties: {} },
    tier: "read",
    run: async () => (await api.listUserScripts()).join("\n") || "No scripts.",
  },
  {
    name: "navigate",
    description: "Open a page of the app for the user.",
    input_schema: { type: "object", properties: { route: { type: "string", enum: [...ROUTES] } }, required: ["route"] },
    tier: "read",
    run: async (i) => {
      const r = str(i.route);
      if (!(ROUTES as readonly string[]).includes(r)) throw new Error(`Unknown page ${r}.`);
      window.location.hash = `#${r}`;
      closeField(); // it lies over the page
      return `Opened ${r}.`;
    },
  },
  {
    name: "add_todo",
    description: "Add an item to the user's personal to-do list.",
    input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    tier: "act",
    run: async (i) => {
      const text = str(i.text);
      if (!text) throw new Error("text is required.");
      addTodo(text);
      return `Added to-do: ${text}`;
    },
  },
  {
    name: "save_note",
    description:
      "Save a note to the user's vault so recall can find it later: a thought, idea, decision or fact, kept in their own words. Use for 'note that…', 'remember that…', 'jot this down'. Not for tasks — use add_todo.",
    input_schema: {
      type: "object",
      properties: {
        text: { type: "string", description: "The note, as the user said it." },
        title: { type: "string", description: "Optional short title; defaults to the first words." },
      },
      required: ["text"],
    },
    tier: "act",
    run: async (i) => {
      const text = str(i.text);
      if (!text) throw new Error("text is required.");
      const title = (str(i.title) || text.split(/\s+/).slice(0, 8).join(" ")).replace(/[\r\n]+/g, " ");
      const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "note";
      const now = new Date();
      const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, "0")).join("");
      // One file per note (never appended or overwritten); output/<kind>/ is the vault contract for app-written files.
      const rel = `output/notes/${today()}-${time}-${slug}.md`;
      await api.writeVaultFile(vaultDir(), rel, `---\ntype: note\ncreated: ${now.toISOString()}\n---\n# ${title}\n\n${text}\n`);
      return `Saved note: ${rel}`;
    },
  },
  {
    name: "complete_todo",
    description: "Mark a to-do done by its id (from get_todos).",
    input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    tier: "act",
    run: async (i) => {
      const id = str(i.id);
      const t = getTodos().find((x) => x.id === id);
      if (!t) throw new Error(`No to-do with id ${id} — call get_todos for ids.`);
      if (t.done) return `"${t.text}" is already done.`;
      toggleTodo(id);
      return `Marked done: ${t.text}`;
    },
  },
  {
    name: "start_recording",
    description: "Start the meeting recorder (mic + system audio). Optional title for the note.",
    input_schema: { type: "object", properties: { title: { type: "string" } } },
    tier: "act",
    run: async (i) => {
      await startMeetingRecording(str(i.title) || undefined);
      return "Started the meeting recorder.";
    },
  },
  {
    name: "stop_recording",
    description: "Stop the meeting recorder; the note is transcribed and filed automatically.",
    input_schema: { type: "object", properties: {} },
    tier: "act",
    run: async () => {
      await stopMeetingRecording();
      return "Stopped the recording — the note will be transcribed and filed.";
    },
  },
  {
    name: "home",
    description:
      "Control the smart home through Home Assistant in plain language (lights, scenes, climate, locks…). Pass the user's command as-is; follow-ups within two minutes stay in the same HA conversation.",
    input_schema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
    tier: (i) => homeTier(str(i.command)),
    summary: (i) => `tell Home Assistant: "${str(i.command)}"`,
    run: async (i) => {
      const s = getSettings();
      if (!s.haUrl.trim()) throw new Error("Home Assistant isn't set up in Settings.");
      const convId = haConv && Date.now() - haConv.at < 120_000 ? haConv.id : null;
      const r = await api.haConversation(s.haUrl.trim(), keyRef("ha-token", s.haToken), str(i.command), convId);
      if (r.conversationId) haConv = { id: r.conversationId, at: Date.now() };
      return r.speech || "Done.";
    },
  },
  {
    name: "run_skill",
    description:
      "Start one of the user's skills (id from list_skills) as a background job. The result comes back into this thread when it finishes.",
    input_schema: {
      type: "object",
      properties: { skill: { type: "string" }, instruction: { type: "string" } },
      required: ["skill"],
    },
    tier: "confirm",
    summary: (i) => `run the ${str(i.skill)} skill`,
    run: async (i) => {
      const skills = await api.getSkills();
      const sk = skills.find((x) => x.id === str(i.skill));
      if (!sk) throw new Error(`No skill "${str(i.skill)}". Known: ${skills.map((x) => x.id).join(", ") || "none"}.`);
      const id = await startJob({
        skill: sk.id,
        label: sk.name,
        prompt: `Use the "${sk.name}" skill.\n\n${str(i.instruction)}`,
        model: sk.model ?? undefined,
        reveal: false,
      });
      return startedJob(id, sk.name);
    },
  },
  {
    name: "run_claude",
    description:
      "Hand work to Claude Code as a background job — anything needing code, files, or long research. Write a complete, self-contained prompt. The result comes back into this thread when it finishes.",
    input_schema: {
      type: "object",
      properties: { prompt: { type: "string" }, cwd: { type: "string" } },
      required: ["prompt"],
    },
    tier: "confirm",
    summary: (i) => `start a Claude Code job: "${cut(str(i.prompt))}"`,
    run: async (i) => {
      const prompt = str(i.prompt);
      if (!prompt) throw new Error("prompt is required.");
      const label = `Shell: ${prompt.slice(0, 60)}`;
      const id = await startJob({ skill: "shell", label, prompt, cwd: str(i.cwd) || undefined, reveal: false });
      return startedJob(id, label);
    },
  },
  {
    name: "run_script",
    description: "Run one of the user's quick scripts on the PC. Use the exact name from list_scripts.",
    input_schema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    tier: "confirm",
    summary: (i) => `run the script ${str(i.name)}`,
    run: async (i) => {
      const want = str(i.name);
      const norm = (x: string) => x.replace(/\.(bat|cmd|ps1)$/i, "").replace(/[^a-z0-9]/gi, "").toLowerCase();
      if (!norm(want)) throw new Error("name is required.");
      const scripts = await api.listUserScripts();
      const exact = scripts.filter((x) => norm(x) === norm(want));
      const hits = exact.length ? exact : scripts.filter((x) => norm(x).includes(norm(want)));
      if (!hits.length) throw new Error(`No script called ${want}. Available: ${scripts.join(", ") || "none"}.`);
      if (hits.length > 1) throw new Error(`"${want}" matches several scripts: ${hits.join(", ")}. Ask again with the exact name.`);
      // A partial match never runs: the model must name the real file first.
      if (!exact.length) throw new Error(`Did you mean ${hits[0]}? Call run_script again with that exact name.`);
      const out = (await api.runUserScript(hits[0])).trim();
      return `Ran ${hits[0]}.${out ? ` Output:\n${out}` : ""}`;
    },
  },
];

export const TOOLS_BY_NAME = new Map(SHELL_TOOLS.map((t) => [t.name, t]));
