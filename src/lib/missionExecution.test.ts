import { beforeEach, expect, it, vi } from "vitest";
const io = vi.hoisted(() => ({ launch: vi.fn(), receipt: vi.fn(), getJob: vi.fn(), skills: vi.fn(), state: { jobs: [] as unknown[], history: [] as unknown[] }, acting: true }));
vi.mock("../api", () => ({ isSnapshot: () => false, api: { loadAppState: vi.fn(async () => null), saveAppState: vi.fn(async () => {}), getLaunchReceipt: io.receipt, getJob: io.getJob, getSkills: io.skills, stopJob: vi.fn(async () => {}) } }));
vi.mock("./jobs", () => ({ launchJob: io.launch, jobsSnapshot: () => io.state }));
vi.mock("./settings", () => ({ settingsReady: Promise.resolve(), getSettings: () => ({ actingMode: io.acting, workDir: "G:/work" }) }));
vi.mock("./ai", () => ({ runPrompt: vi.fn() }));
beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); localStorage.clear(); io.acting = true; io.state = { jobs: [], history: [] }; io.launch.mockReset().mockResolvedValue("job-1"); io.receipt.mockResolvedValue(null); io.skills.mockResolvedValue([]); });

it("does not create a run or dispatch while Acting mode is off", async () => {
  io.acting = false;
  const m = await import("./missions"); const e = await import("./missionExecution"); const mission = m.createMission("Prepare review");
  await expect(e.startMission(mission.id)).rejects.toThrow(/Acting mode/);
  expect(io.launch).not.toHaveBeenCalled(); expect(m.getMission(mission.id)?.runs).toEqual([]);
});
it("holds a duplicate-click guard while launching and records the accepted run", async () => {
  const m = await import("./missions"); const e = await import("./missionExecution"); const mission = m.createMission("Prepare review");
  let finish!: (id: string) => void; io.launch.mockImplementation(() => new Promise<string>((resolve) => { finish = resolve; }));
  const first = e.startMission(mission.id); await vi.waitFor(() => expect(io.launch).toHaveBeenCalledOnce());
  await expect(e.startMission(mission.id)).rejects.toThrow(/already/);
  finish("job-1"); await first;
  expect(m.getMission(mission.id)?.runs[0].jobId).toBe("job-1");
  expect(io.launch.mock.calls[0][0].requestId).toBe(m.getMission(mission.id)?.runs[0].requestId);
});
it("recovers an accepted lost response without launching again and awaits user review", async () => {
  const m = await import("./missions"); const e = await import("./missionExecution"); const mission = m.createMission("Prepare review");
  m.saveMissionRun(mission.id, { requestId: "request-1", status: "uncertain", error: "Earlier response was lost", prompt: "Original approved work", cwd: "", engine: "claude", startedAt: new Date().toISOString() });
  io.receipt.mockResolvedValue({ status: "accepted", jobId: "job-1" });
  io.state.jobs = [{ id: "job-1", status: "done", output: "Prepared the review", finishedAt: new Date().toISOString() }];
  await e.reconcileMissions();
  expect(io.launch).not.toHaveBeenCalled();
  expect(m.getMission(mission.id)?.status).toBe("review");
  expect(m.getMission(mission.id)?.runs[0].output).toBe("Prepared the review");
  expect(m.getMission(mission.id)?.runs[0].error).toBeUndefined();
});

it("keeps a temporarily unreachable accepted run running without inventing a terminal result", async () => {
  const m = await import("./missions"); const e = await import("./missionExecution"); const mission = m.createMission("Prepare review");
  m.saveMissionRun(mission.id, { requestId: "request-1", jobId: "job-1", status: "running", prompt: "Original", cwd: "", engine: "claude", startedAt: new Date().toISOString() });
  io.getJob.mockRejectedValueOnce(new Error("Failed to fetch"));
  await e.reconcileMissions();
  expect(m.getMission(mission.id)?.runs[0].status).toBe("running");
  expect(m.getMission(mission.id)?.runs[0].finishedAt).toBeUndefined();
  expect(io.launch).not.toHaveBeenCalled();
});
it("keeps uncertain claimed work blocked without replay", async () => {
  const m = await import("./missions"); const e = await import("./missionExecution"); const mission = m.createMission("Prepare review");
  m.saveMissionRun(mission.id, { requestId: "request-1", status: "uncertain", prompt: "Original", cwd: "", engine: "claude", startedAt: new Date().toISOString() });
  io.receipt.mockResolvedValue({ status: "claimed", jobId: null });
  await e.reconcileMissions(); await expect(e.startMission(mission.id)).rejects.toThrow(/known yet whether the last launch started/);
  expect(io.launch).not.toHaveBeenCalled(); expect(m.getMission(mission.id)?.status).toBe("blocked");
});

it("rejects a mission edited while its registered skill is loading", async () => {
  const m = await import("./missions"); const e = await import("./missionExecution"); const mission = m.createMission("Original approved task", { skill: "skill-1" });
  let finish!: (skills: unknown[]) => void; io.skills.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const launch = e.startMission(mission.id);
  await vi.waitFor(() => expect(io.skills).toHaveBeenCalledOnce());
  m.updateMission(mission.id, { objective: "Changed task" });
  finish([{ id: "skill-1", name: "review" }]);
  await expect(launch).rejects.toThrow(/changed/);
  expect(io.launch).not.toHaveBeenCalled();
});
