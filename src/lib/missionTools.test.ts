import { beforeEach, expect, it, vi } from "vitest";
import type { ShellTool } from "./shellTools";

const backend = vi.hoisted(() => ({
  snapshot: false, loadAppState: vi.fn(), saveAppState: vi.fn(), runSkill: vi.fn(), runUserScript: vi.fn(),
}));
const config = vi.hoisted(() => ({ value: { actingMode: false, workDir: "G:\\work", provider: "anthropic", models: { anthropic: "model-a" } } }));
const execution = vi.hoisted(() => ({ startMission: vi.fn(), startJob: vi.fn() }));
const ai = vi.hoisted(() => ({ anthropicMessages: vi.fn(), isProviderReady: () => true, runPrompt: vi.fn() }));

vi.mock("../api", () => ({ api: backend, isSnapshot: () => backend.snapshot }));
vi.mock("./settings", () => ({ getSettings: () => config.value }));
vi.mock("./ai", () => ai);
vi.mock("./missionExecution", () => ({ startMission: execution.startMission }));
vi.mock("./jobs", () => ({ startJob: execution.startJob, subscribeJobs: () => () => {}, jobsSnapshot: () => ({ jobs: [] }) }));
vi.mock("./toast", () => ({ notify: { error: vi.fn() } }));
vi.mock("./deckStore", () => ({ addTodo: vi.fn(), getTodos: () => [], toggleTodo: vi.fn() }));
vi.mock("../components/DeckReminders", () => ({ fetchDeck: vi.fn() }));
vi.mock("./meetingRec", () => ({ myNames: () => [], startMeetingRecording: vi.fn(), stopMeetingRecording: vi.fn() }));
vi.mock("./prep", () => ({ buildPrep: vi.fn() }));
vi.mock("./recall", () => ({ recallAnswer: vi.fn() }));
vi.mock("./universal", () => ({ rankHits: vi.fn(), runSources: vi.fn() }));
vi.mock("./secrets", () => ({ keyRef: () => "unused" }));
vi.mock("./speech", () => ({ speak: vi.fn() }));

const reply = (stop_reason: string, ...content: Array<Record<string, unknown>>) => ({ stop_reason, content });
const text = (value: string) => ({ type: "text", text: value });
const call = (name: string, input: Record<string, unknown>) => ({ type: "tool_use", id: "call-1", name, input });
const sent = () => ai.anthropicMessages.mock.calls.at(-1)![0] as { messages: Array<{ content: Array<Record<string, unknown>> }> };
const load = async () => {
  const [tools, store, shell] = await Promise.all([import("./shellTools"), import("./missions"), import("./shell")]);
  await store.missionsReady;
  return { store, shell, tool: (name: string): ShellTool => tools.TOOLS_BY_NAME.get(name)! };
};
const expectNoExecution = () => {
  expect(execution.startMission).not.toHaveBeenCalled();
  expect(execution.startJob).not.toHaveBeenCalled();
  expect(backend.runSkill).not.toHaveBeenCalled();
  expect(backend.runUserScript).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  backend.snapshot = false;
  backend.loadAppState.mockReset().mockResolvedValue(null);
  backend.saveAppState.mockReset().mockResolvedValue(undefined);
  backend.runSkill.mockReset();
  backend.runUserScript.mockReset();
  execution.startMission.mockReset().mockResolvedValue("job-1");
  execution.startJob.mockReset();
  ai.anthropicMessages.mockReset();
  ai.runPrompt.mockReset();
  config.value.actingMode = false;
});

it("creates an editable mission through the shell while Acting mode is off without executing", async () => {
  const { store, shell, tool } = await load();
  expect(tool("create_mission").tier).toBe("draft");
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", call("create_mission", { objective: "Prepare release notes", title: "Release" })))
    .mockResolvedValueOnce(reply("end_turn", text("Draft saved for review.")));
  await shell.send("Plan release notes");
  const mission = store.getMissions()[0];
  expect(mission).toMatchObject({ objective: "Prepare release notes", title: "Release", cwd: "G:\\work", status: "draft", runs: [] });
  expect(shell.getPending()).toBeNull();
  expect(sent().messages.at(-1)!.content[0]).toMatchObject({ type: "tool_result" });
  expectNoExecution();
});

it("updates an editable checklist with Acting mode off and ignores executable/status fields", async () => {
  const { store, shell, tool } = await load();
  const mission = store.createMission("Prepare release notes");
  expect(tool("update_mission_draft").tier).toBe("draft");
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", call("update_mission_draft", {
    id: mission.id, objective: "Prepare reviewed release notes", steps: ["Read commits", "Draft changes"], status: "complete", engine: "arbitrary", prompt: "execute now",
  }))).mockResolvedValueOnce(reply("end_turn", text("Checklist ready.")));
  await shell.send("Change the plan");
  expect(store.getMission(mission.id)).toMatchObject({ objective: "Prepare reviewed release notes", status: "draft", engine: "claude", runs: [], plan: [{ text: "Read commits", done: false }, { text: "Draft changes", done: false }] });
  expectNoExecution();
});

it("validates malformed checklist edits without partially changing the draft", async () => {
  const { store, tool } = await load();
  const mission = store.createMission("Keep this objective");
  await expect(tool("update_mission_draft").run({ id: mission.id, objective: "Replacement", steps: ["good", { command: "bad" }] })).rejects.toThrow(/text/i);
  expect(store.getMission(mission.id)).toEqual(mission);
  expectNoExecution();
});

it.each(["launching", "running", "uncertain"] as const)("refuses draft changes while a run is %s", async (status) => {
  const { store, tool } = await load();
  const mission = store.createMission("Prepare notes");
  store.saveMissionRun(mission.id, { requestId: "mr-test", status, startedAt: new Date().toISOString(), prompt: "Original prompt", engine: "claude", cwd: "G:\\work" });
  await expect(tool("update_mission_draft").run({ id: mission.id, objective: "Changed" })).rejects.toThrow(/active run/i);
  expect(store.getMission(mission.id)?.objective).toBe("Prepare notes");
  expectNoExecution();
});

it("returns a source-linked revision covering the mission and shared brief", async () => {
  const { store, tool } = await load();
  const mission = store.createMission("Prepare notes", { projectId: "project-1" });
  store.saveProjectBrief("project-1", "Current project goal");
  const result = JSON.parse(String(await tool("get_mission").run({ id: mission.id })));
  expect(result).toMatchObject({ id: mission.id, revision: `${mission.updatedAt}:1`, href: `/missions/${mission.id}` });
  expectNoExecution();
});

it.each(["", "arbitrary", "2026-01-01T00:00:00.000Z:0"])("rejects invalid launch revision %s before dispatch", async (revision) => {
  const { store, tool } = await load();
  const mission = store.createMission("Prepare notes");
  await expect(tool("start_mission").run({ id: mission.id, revision })).rejects.toThrow(/revision|changed/i);
  expectNoExecution();
});

it("starts only the exact reviewed revision through the confirmation path", async () => {
  config.value.actingMode = true;
  const { store, shell, tool } = await load();
  const mission = store.createMission("Prepare notes");
  const { revision } = JSON.parse(String(await tool("get_mission").run({ id: mission.id })));
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", call("start_mission", { id: mission.id, revision })))
    .mockResolvedValueOnce(reply("end_turn", text("Started.")));
  await shell.send("Start this reviewed mission");
  expect(shell.getPending()?.name).toBe("start_mission");
  expectNoExecution();
  await shell.approve();
  expect(execution.startMission.mock.calls[0]?.[0]).toBe(mission.id);
  expect(execution.startMission.mock.calls[0]?.[1]).toBe(revision);
  expect(shell.shellState().jobs).toEqual([{ id: "job-1", voice: false }]);
});

it.each(["mission", "brief"] as const)("rejects a pending approval after its %s revision changes", async (changed) => {
  config.value.actingMode = true;
  const { store, shell, tool } = await load();
  const mission = store.createMission("Prepare notes", { projectId: "project-1" });
  store.saveProjectBrief("project-1", "Original brief");
  const { revision } = JSON.parse(String(await tool("get_mission").run({ id: mission.id })));
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", call("start_mission", { id: mission.id, revision })))
    .mockResolvedValueOnce(reply("end_turn", text("Review the changed mission first.")));
  await shell.send("Start mission");
  if (changed === "mission") store.updateMission(mission.id, { objective: "Changed objective" });
  else store.saveProjectBrief("project-1", "Changed brief");
  await shell.approve();
  expectNoExecution();
  expect(sent().messages.at(-1)!.content[0]).toMatchObject({ type: "tool_result", is_error: true, content: expect.stringMatching(/changed/i) });
});

it("rechecks Acting mode immediately before an approved launch", async () => {
  config.value.actingMode = true;
  const { store, shell, tool } = await load();
  const mission = store.createMission("Prepare notes");
  const { revision } = JSON.parse(String(await tool("get_mission").run({ id: mission.id })));
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", call("start_mission", { id: mission.id, revision })))
    .mockResolvedValueOnce(reply("end_turn", text("Acting mode is off.")));
  await shell.send("Start mission");
  config.value.actingMode = false;
  await shell.approve();
  expectNoExecution();
  expect(sent().messages.at(-1)!.content[0]).toMatchObject({ is_error: true, content: expect.stringMatching(/Acting mode is off/) });
});

it("keeps snapshot mission drafts read-only and never dispatches a shell launch", async () => {
  const { store, shell, tool } = await load();
  const mission = store.createMission("Prepare notes");
  await store.flushMissions();
  backend.snapshot = true;
  config.value.actingMode = true;
  await expect(tool("create_mission").run({ objective: "New work" })).rejects.toThrow(/read.only/i);
  await expect(tool("update_mission_draft").run({ id: mission.id, objective: "Changed" })).rejects.toThrow(/read.only/i);
  const beforeWrites = backend.saveAppState.mock.calls.length;
  expect((await shell.send("Start work")).text).toMatch(/read.only/i);
  expect(ai.anthropicMessages).not.toHaveBeenCalled();
  expect(backend.saveAppState).toHaveBeenCalledTimes(beforeWrites);
  expectNoExecution();
});
