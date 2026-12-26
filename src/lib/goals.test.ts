import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { goalViews, stageBlocker } from "./goalStatus";
import type { GoalDraft } from "./missions";

const io = vi.hoisted(() => ({
  disk: null as string | null, desktop: true, launch: vi.fn(), flush: vi.fn(), skill: "Review",
  settings: { workDir: "D:/demo", actingMode: true, claudeBin: "claude", claudeArgs: "--demo",
    codexBin: "codex", codexArgs: "exec", vaultDir: "" },
}));
vi.mock("../api", () => ({ isSnapshot: () => false, isTauri: () => io.desktop, api: {
  loadAppState: async () => io.disk,
  saveAppState: async (_key: string, raw: string) => { io.disk = raw; },
  getSkills: async () => [{ id: "sk", name: io.skill }], runSkill: io.launch,
  getLaunchReceipt: async () => null,
} }));
vi.mock("./settings", () => ({ settingsReady: Promise.resolve(), getSettings: () => io.settings, flushSettings: io.flush }));
vi.mock("./ai", () => ({ runPrompt: vi.fn() }));
vi.mock("./notify", () => ({ notifyDesktop: vi.fn() }));

const draft: GoalDraft = { title: "Launch demo", due: "2027-02-27", cwd: "D:/demo", stages: [
  { title: "Plan", engine: "claude", objective: "Find gaps" },
  { title: "Build", engine: "codex", objective: "Make demo" },
] };

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  localStorage.clear();
  io.disk = null;
  io.desktop = true;
  io.skill = "Review";
  io.flush.mockReset();
  Object.assign(io.settings, { actingMode: true, claudeArgs: "--demo" });
  io.launch.mockReset().mockResolvedValue("j1");
});
afterEach(() => vi.useRealTimers());

async function setup() {
  const m = await import("./missions");
  const e = await import("./missionExecution");
  await m.missionsReady;
  const gid = m.createGoal(draft);
  await m.flushMissions();
  const [a, b] = m.getMissions().map(s => s.id);
  return { m, e, a, b, gid };
}

it("validates the entire sequence and due date before writing any mission", async () => {
  const m = await import("./missions");
  await m.missionsReady;
  for (const stages of [[], Array(9).fill(draft.stages[0]), [...draft.stages, { ...draft.stages[0], title: " " }]]) {
    expect(() => m.createGoal({ ...draft, stages })).toThrow();
  }
  expect(() => m.createGoal({ ...draft, due: "2027-02-29" })).toThrow();
  expect(m.getMissions()).toEqual([]);
  expect(io.disk).toBeNull();
});

it("round-trips ordered goals, local due dates and archives, blocking missing predecessors", async () => {
  const { m, e, gid, a } = await setup();
  expect(goalViews(m.getMissions(), +new Date(2027, 1, 27, 23))[0].overdue).toBe(false);
  expect(goalViews(m.getMissions(), +new Date(2027, 1, 28))[0].overdue).toBe(true);
  m.updateMission(a, { goal: undefined });
  m.archiveGoal(gid, true);
  await m.flushMissions();
  await expect(e.reviewGoalStage(a)).rejects.toThrow(/Restore/);
  vi.resetModules();
  localStorage.clear();
  const store = await import("./missions");
  await store.missionsReady;
  expect(store.getMissions().every(s => s.goal?.archived)).toBe(true);
  store.archiveGoal(gid, false);
  const stages = store.getMissions();
  expect(stageBlocker(stages[1], [stages[1]])).toMatch(/sequence/);
  expect(goalViews(stages, Date.now())[0].stages.map(s => s.ready)).toEqual([true, false]);
  expect(io.launch).not.toHaveBeenCalled();
});

it("requires desktop, Acting mode and an authentic, single-use review", async () => {
  const { e, a, m } = await setup();
  io.desktop = false;
  await expect(e.reviewGoalStage(a)).rejects.toThrow(/desktop/);
  io.desktop = true;
  const r = await e.reviewGoalStage(a);
  await expect(e.startMission(a)).rejects.toThrow(/Approve/);
  await expect(e.startMission(a, r.revision, { ...r })).rejects.toThrow(/Approve/);
  io.settings.actingMode = false;
  await expect(e.startMission(a, r.revision, r)).rejects.toThrow(/Acting mode/);
  io.settings.actingMode = true;
  e.cancelGoalReview(r);
  await expect(e.startMission(a, r.revision, r)).rejects.toThrow(/Approve/);
  const stale = await e.reviewGoalStage(a);
  vi.advanceTimersByTime(300001);
  await expect(e.startMission(a, stale.revision, stale)).rejects.toThrow(/changed/);
  await expect(e.startMission(a, stale.revision, stale)).rejects.toThrow(/Approve/);
  expect(m.getMission(a)?.runs).toEqual([]);
  expect(io.launch).not.toHaveBeenCalled();
});

it.each(["folder", "skill", "command", "sibling", "disk", "brief"])("rejects changed %s before recording a launch", async change => {
  const { e, m, a, b } = await setup();
  m.updateMission(a, { skill: "sk", projectId: "demo" });
  await m.flushMissions();
  const r = await e.reviewGoalStage(a);
  if (change === "folder") m.updateMission(a, { cwd: "D:/other" });
  if (change === "skill") io.skill = "New skill";
  if (change === "command") io.settings.claudeArgs = "--other";
  if (change === "sibling") m.updateMission(b, { title: "Revised build" });
  if (change === "disk") io.disk = null;
  if (change === "brief") m.saveProjectBrief("demo", "New brief");
  await m.flushMissions();
  await expect(e.startMission(a, r.revision, r)).rejects.toThrow(/changed/);
  expect(m.getMission(a)?.runs).toEqual([]);
  expect(io.launch).not.toHaveBeenCalled();
});

it("rechecks command settings after persistence at the actual job boundary", async () => {
  const { e, a } = await setup();
  const r = await e.reviewGoalStage(a);
  io.flush.mockImplementationOnce(async () => { io.settings.claudeArgs = "--changed"; });
  await expect(e.startMission(a, r.revision, r)).resolves.toBeNull();
  expect(io.launch).not.toHaveBeenCalled();
});

it("only retries the original interrupted request with an explicit new approval", async () => {
  const { m, e, a } = await setup();
  m.saveMissionRun(a, { requestId: "saved-id", status: "interrupted", engine: "claude",
    prompt: "Approved original", cwd: "D:/original", startedAt: new Date().toISOString() });
  m.updateMission(a, { objective: "An edit after interruption", engine: "codex" });
  await m.flushMissions();
  const review = await e.reviewGoalStage(a);
  expect(review).toMatchObject({ retry: true, prompt: "Approved original", command: { cwd: "D:/original" } });
  expect(io.launch).not.toHaveBeenCalled();
  await e.startMission(a, review.revision, review);
  expect(io.launch).toHaveBeenCalledWith(expect.objectContaining({
    prompt: "Approved original", requestId: "saved-id", bin: "claude", cwd: "D:/original",
  }));
  expect(m.getMission(a)!.runs).toHaveLength(1);
});

it("keeps a later stage locked if a predecessor is reopened before result acceptance", async () => {
  const { m, a, b } = await setup();
  for (const id of [a, b]) {
    m.saveMissionRun(id, { requestId: id, status: "done", engine: "claude",
      prompt: "Approved", cwd: "D:/demo", startedAt: new Date().toISOString() });
    m.updateMission(id, { status: "review" });
    if (id === a) m.updateMission(a, { status: "complete" });
  }
  m.updateMission(a, { status: "draft" });
  expect(() => m.updateMission(b, { status: "complete" })).toThrow(/Waiting/);
  expect(io.launch).not.toHaveBeenCalled();
});

it("gates progress on acceptance and passes only the selected excerpt to the second agent", async () => {
  const { m, e, a, b, gid } = await setup();
  await expect(e.reviewGoalStage(b)).rejects.toThrow(/Waiting/);
  const first = await e.reviewGoalStage(a);
  expect(first.prompt).toContain("Stage 1 of 2");
  await e.startMission(a, first.revision, first);
  expect(io.launch).toHaveBeenCalledWith(expect.objectContaining({ ...first.command, prompt: first.prompt }));
  expect(() => m.archiveGoal(gid, true)).toThrow();
  expect(() => m.updateMission(a, { status: "complete" })).toThrow();
  m.saveMissionRun(a, { ...m.getMission(a)!.runs[0], status: "done", output: "Scoped note and unrelated details" });
  m.updateMission(a, { status: "review" });
  expect(goalViews(m.getMissions(), Date.now())[0].progress).toBe(0);
  await expect(e.reviewGoalStage(b)).rejects.toThrow(/Waiting/);
  expect(() => m.updateMission(a, { status: "complete" }, "assistant")).toThrow();
  m.updateMission(a, { status: "complete" });
  await m.flushMissions();
  expect(goalViews(m.getMissions(), Date.now())[0].progress).toBe(50);
  expect((await e.reviewGoalStage(b)).prompt).not.toContain("Scoped note");
  const second = await e.reviewGoalStage(b, "Scoped note");
  expect(second.prompt).toContain("Scoped note");
  expect(second.prompt).not.toContain("unrelated details");
  await e.startMission(b, second.revision, second);
  expect(io.launch).toHaveBeenCalledTimes(2);
  expect(io.launch).toHaveBeenLastCalledWith(expect.objectContaining({ bin: "codex", prompt: second.prompt }));
});
