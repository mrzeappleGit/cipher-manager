import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

const backend = vi.hoisted(() => ({ loadAppState: vi.fn(), saveAppState: vi.fn(), snapshot: false }));
const ai = vi.hoisted(() => ({ runPrompt: vi.fn() }));
vi.mock("../api", () => ({ api: backend, isSnapshot: () => backend.snapshot }));
vi.mock("./ai", () => ai);
vi.mock("./toast", () => ({ notify: { error: vi.fn() } }));

const KEY = "cipher-manager.missions";
const stamp = "2026-11-01T12:00:00.000Z";
const fixture = () => ({
  id: "mfixture", title: "Prepare meeting", objective: "Prepare the release meeting", cwd: "G:\\work", engine: "claude",
  plan: [], sources: [], status: "draft", reviewNote: "", createdAt: stamp, updatedAt: stamp, runs: [],
});
const stored = (missions: unknown[] = [fixture()]) => JSON.stringify({ version: 1, missions, briefs: [] });
const load = () => import("./missions");

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  backend.snapshot = false;
  backend.loadAppState.mockReset().mockResolvedValue(null);
  backend.saveAppState.mockReset().mockResolvedValue(undefined);
  ai.runPrompt.mockReset();
});

describe("mission persistence", () => {
  it("keeps the valid local copy when disk contains an invalid record without rewriting disk", async () => {
    localStorage.setItem(KEY, stored());
    backend.loadAppState.mockResolvedValue(stored([{ ...fixture(), engine: "unknown" }]));
    const missions = await load();
    await missions.missionsReady;
    expect(missions.getMissions()).toHaveLength(1);
    expect(missions.getMission("mfixture")?.objective).toBe("Prepare the release meeting");
    expect(localStorage.getItem(KEY)).toBe(stored());
    await expect(missions.flushMissions()).rejects.toThrow(/read|connect|synchron/i);
    expect(backend.saveAppState).not.toHaveBeenCalled();
  });

  it("blocks every write after an initial read failure until validated disk recovery restores the shared collection", async () => {
    const local = { ...fixture(), id: "mlocal", objective: "Cached local objective" };
    localStorage.setItem(KEY, stored([local]));
    let sharedDisk = stored();
    backend.loadAppState.mockRejectedValueOnce(new Error("Temporary connection failure")).mockImplementation(async () => sharedDisk);
    backend.saveAppState.mockImplementation(async (_key: string, raw: string) => { sharedDisk = raw; });
    const missions = await load();
    await missions.missionsReady;
    const hook = renderHook(() => ({ connection: missions.useMissionConnection(), items: missions.useMissions() }));
    expect(hook.result.current.connection).toMatch(/Temporary connection failure/);
    expect(hook.result.current.items[0].id).toBe("mlocal");
    expect(() => missions.createMission("Would erase the shared collection")).toThrow(/read|connect|synchron/i);
    expect(() => missions.updateMission("mlocal", { objective: "Changed" })).toThrow(/read|connect|synchron/i);
    expect(() => missions.saveMissionRun("mlocal", { requestId: "r1", status: "done", startedAt: stamp, prompt: "Do work", engine: "claude", cwd: "" })).toThrow(/read|connect|synchron/i);
    expect(() => missions.saveProjectBrief("project-1", "Changed")).toThrow(/read|connect|synchron/i);
    await expect(missions.proposeMissionPlan("mlocal")).rejects.toThrow(/read|connect|synchron/i);
    await expect(missions.flushMissions()).rejects.toThrow(/read|connect|synchron/i);
    expect(backend.saveAppState).not.toHaveBeenCalled();
    expect(sharedDisk).toBe(stored());
    expect(localStorage.getItem(KEY)).toBe(stored([local]));
    expect(ai.runPrompt).not.toHaveBeenCalled();

    await act(async () => { await missions.retryMissionHydration(); });
    expect(hook.result.current.connection).toBeNull();
    expect(hook.result.current.items.map((mission) => mission.id)).toEqual(["mfixture"]);
    expect(backend.saveAppState).not.toHaveBeenCalled();
    let created!: ReturnType<typeof missions.createMission>;
    act(() => { created = missions.createMission("New safe objective"); });
    await missions.flushMissions();
    expect(JSON.parse(sharedDisk).missions.map((mission: { id: string }) => mission.id)).toEqual([created.id, "mfixture"]);
    hook.unmount();
  });

  it("never flushes an early local edit after initial hydration fails", async () => {
    let reject!: (error: Error) => void;
    backend.loadAppState.mockReturnValue(new Promise<string>((_resolve, fail) => { reject = fail; }));
    const missions = await load();
    const local = missions.createMission("Edited while loading");
    reject(new Error("Connection dropped"));
    await missions.missionsReady;
    await expect(missions.flushMissions()).rejects.toThrow(/read|connect|synchron/i);
    expect(missions.getMission(local.id)?.objective).toBe("Edited while loading");
    expect(backend.saveAppState).not.toHaveBeenCalled();
  });

  it("does not call the planner when a pending boot read fails", async () => {
    localStorage.setItem(KEY, stored());
    let reject!: (error: Error) => void;
    backend.loadAppState.mockReturnValue(new Promise<string>((_resolve, fail) => { reject = fail; }));
    const missions = await load();
    const planning = missions.proposeMissionPlan("mfixture");
    reject(new Error("Connection dropped"));
    await expect(planning).rejects.toThrow(/read|connect|synchron/i);
    expect(ai.runPrompt).not.toHaveBeenCalled();
  });

  it("keeps readable local state and the write block when hydration retries fail or return invalid records", async () => {
    localStorage.setItem(KEY, stored());
    backend.loadAppState.mockRejectedValueOnce(new Error("Offline"));
    const missions = await load();
    await missions.missionsReady;
    backend.loadAppState.mockRejectedValueOnce(new Error("Still offline"));
    await expect(missions.retryMissionHydration()).rejects.toThrow(/Still offline/);
    backend.loadAppState.mockResolvedValueOnce(stored([{ ...fixture(), engine: "invalid" }]));
    await expect(missions.retryMissionHydration()).rejects.toThrow(/Invalid mission option/);
    expect(missions.getMission("mfixture")?.objective).toBe("Prepare the release meeting");
    expect(localStorage.getItem(KEY)).toBe(stored());
    expect(() => missions.createMission("Still unsafe")).toThrow(/read|connect|synchron/i);
    expect(backend.saveAppState).not.toHaveBeenCalled();
  });

  it("deduplicates concurrent hydration retries and preserves local records when disk is confirmed absent", async () => {
    localStorage.setItem(KEY, stored());
    backend.loadAppState.mockRejectedValueOnce(new Error("Offline"));
    const missions = await load();
    await missions.missionsReady;
    let resolve!: (raw: null) => void;
    backend.loadAppState.mockReturnValue(new Promise<null>((done) => { resolve = done; }));
    const first = missions.retryMissionHydration();
    const second = missions.retryMissionHydration();
    await Promise.resolve();
    expect(backend.loadAppState).toHaveBeenCalledTimes(2);
    expect(() => missions.createMission("Still loading")).toThrow(/read|connect|synchron/i);
    resolve(null);
    await Promise.all([first, second]);
    expect(missions.getMission("mfixture")).toBeDefined();
    missions.createMission("Now safe");
    await missions.flushMissions();
    expect(JSON.parse(backend.saveAppState.mock.calls.at(-1)![1]).missions).toHaveLength(2);
  });

  it.each([
    "not json",
    stored([{ ...fixture(), runs: [{ requestId: "bad", status: "running" }] }]),
    stored([{ ...fixture(), sources: [{ id: "s", kind: "document", title: "Bad link", href: "javascript:alert(1)", text: "" }] }]),
    stored([fixture(), fixture()]),
  ])("refuses malformed saved records (%#)", async (raw) => {
    backend.loadAppState.mockResolvedValue(raw);
    const missions = await load();
    await missions.missionsReady;
    expect(missions.getMissions()).toEqual([]);
    expect(backend.saveAppState).not.toHaveBeenCalled();
  });

  it("restores valid disk state and keeps independent objectives through edits and reload", async () => {
    backend.loadAppState.mockResolvedValue(stored());
    const missions = await load();
    await missions.missionsReady;
    const first = missions.createMission("  Research the API  ");
    const second = missions.createMission("Ship the update");
    expect(first.id).toMatch(/^m[a-z0-9-]{1,26}$/);
    expect(first.id).not.toBe(second.id);
    expect(first.engine).toBe("claude");
    expect(first.status).toBe("draft");
    missions.updateMission(first.id, { objective: "Research API limits", plan: [{ id: "p1", text: "Read docs", done: true }] });
    expect(missions.getMission(second.id)?.objective).toBe("Ship the update");
    expect(missions.getMission(first.id)?.objective).toBe("Research API limits");
    await missions.flushMissions();
    const disk = backend.saveAppState.mock.calls.at(-1)!;
    expect(disk[0]).toBe("missions");
    backend.loadAppState.mockResolvedValue(disk[1]);
    vi.resetModules();
    const reloaded = await load();
    await reloaded.missionsReady;
    expect(reloaded.getMission(first.id)?.plan).toEqual([{ id: "p1", text: "Read docs", done: true }]);
  });

  it("preserves edits made while disk hydration is pending", async () => {
    let resolve!: (raw: string) => void;
    backend.loadAppState.mockReturnValue(new Promise<string>((r) => { resolve = r; }));
    const missions = await load();
    const mine = missions.createMission("My new objective");
    resolve(stored());
    await missions.flushMissions();
    expect(missions.getMissions().map((m) => m.id)).toEqual([mine.id]);
    expect(JSON.parse(backend.saveAppState.mock.calls.at(-1)![1]).missions[0].objective).toBe("My new objective");
  });

  it("rejects invalid updates atomically and reports persistence failures", async () => {
    const missions = await load();
    await missions.missionsReady;
    const mission = missions.createMission("Keep this objective");
    expect(() => missions.updateMission(mission.id, { objective: "  " })).toThrow();
    expect(() => missions.updateMission(mission.id, { engine: "invalid" as never })).toThrow();
    expect(missions.getMission(mission.id)?.objective).toBe("Keep this objective");
    backend.saveAppState.mockRejectedValue(new Error("disk full"));
    await expect(missions.flushMissions()).rejects.toThrow("disk full");
  });

  it("prevents static snapshots from creating, editing, planning, or saving briefs", async () => {
    backend.loadAppState.mockResolvedValue(stored());
    const missions = await load();
    await missions.missionsReady;
    backend.snapshot = true;
    expect(() => missions.createMission("New objective")).toThrow(/read.only/i);
    expect(() => missions.updateMission("mfixture", { title: "Changed" })).toThrow(/read.only/i);
    expect(() => missions.saveProjectBrief("project", "Changed")).toThrow(/read.only/i);
    await expect(missions.proposeMissionPlan("mfixture")).rejects.toThrow(/read.only/i);
    expect(ai.runPrompt).not.toHaveBeenCalled();
  });
});

describe("mission context and run evidence", () => {
  it("bounds selected context and retains the exact source links and excerpts in the prompt", async () => {
    const missions = await load();
    await missions.missionsReady;
    const sources = Array.from({ length: 40 }, (_, i) => ({
      id: `s${i}`, kind: "document" as const, title: `Note ${i}`, href: `/docs?file=note${i}.md`, text: `Evidence ${i}: ${"x".repeat(20000)}`,
    }));
    const mission = missions.createMission("Prepare the release", { sources, plan: [{ id: "p", text: "Verify changelog", done: false }] });
    expect(mission.sources.length).toBeLessThanOrEqual(12);
    expect(mission.sources.reduce((sum, source) => sum + source.text.length, 0)).toBeLessThanOrEqual(16000);
    const prompt = missions.buildMissionPrompt(mission);
    expect(prompt.length).toBeLessThanOrEqual(64000);
    expect(prompt).toContain("Verify changelog");
    for (const source of mission.sources) {
      expect(prompt).toContain(source.href);
      expect(prompt).toContain(source.text);
    }
    expect(prompt).toMatch(/evidence.*not.*instructions/i);
    expect(() => missions.updateMission(mission.id, { sources: [{ ...sources[0], href: "javascript:alert(1)" }] })).toThrow();
  });

  it("keeps run snapshots immutable while allowing actual job status and output to update", async () => {
    const missions = await load();
    await missions.missionsReady;
    const inputPlan = [{ id: "p1", text: "Original plan", done: false }];
    const mission = missions.createMission("Original objective", { plan: inputPlan });
    inputPlan[0].text = "Caller changed the plan";
    expect(missions.getMission(mission.id)?.plan[0].text).toBe("Original plan");
    const run = { requestId: "r1", status: "launching" as const, startedAt: stamp, prompt: "Original prompt", cwd: "G:\\original", engine: "claude" as const, briefVersion: 1 };
    missions.saveMissionRun(mission.id, run);
    run.prompt = "Caller changed the prompt";
    missions.updateMission(mission.id, { objective: "New objective", engine: "codex", cwd: "G:\\new" });
    missions.saveMissionRun(mission.id, { ...run, status: "done", engine: "gemini", cwd: "G:\\different", briefVersion: 8, jobId: "job1", output: "Actual result", finishedAt: stamp });
    const saved = missions.getMission(mission.id)!.runs[0];
    expect(saved).toMatchObject({ requestId: "r1", prompt: "Original prompt", engine: "claude", cwd: "G:\\original", briefVersion: 1, jobId: "job1", status: "done", output: "Actual result" });
    expect(mission.plan[0].text).toBe("Original plan");
    expect(() => { saved.prompt = "Overwrite evidence"; }).toThrow();
    expect(() => { missions.getMissions().splice(0, 1); }).toThrow();
  });

  it("tracks the origin of prompt edits without treating run output as another input change", async () => {
    const missions = await load();
    await missions.missionsReady;
    const mission = missions.createMission("Original objective", { projectId: "project-1" });
    expect(missions.getMissionChangeOrigin(mission.id)).toBe("user");
    missions.updateMission(mission.id, { objective: "Assistant draft" }, "assistant");
    expect(missions.getMissionChangeOrigin(mission.id)).toBe("assistant");
    missions.saveMissionRun(mission.id, { requestId: "r1", status: "done", startedAt: stamp, prompt: "Recorded prompt", engine: "claude", cwd: "", output: "Done" });
    expect(missions.getMissionChangeOrigin(mission.id)).toBe("assistant");
    missions.updateMission(mission.id, { objective: "User correction" });
    expect(missions.getMissionChangeOrigin(mission.id)).toBe("user");
    missions.updateMission(mission.id, { title: "Assistant title" }, "assistant");
    missions.saveProjectBrief("project-1", "New user brief");
    expect(missions.getMissionChangeOrigin(mission.id)).toBe("user");
    await missions.flushMissions();
    expect(backend.saveAppState.mock.calls.at(-1)![1]).not.toContain("changeOrigin");
  });

  it("clears a stale launch error only when recovered job evidence explicitly clears it", async () => {
    const missions = await load();
    await missions.missionsReady;
    const mission = missions.createMission("Recover the accepted job");
    const run = { requestId: "r1", status: "uncertain" as const, startedAt: stamp, prompt: "Recorded prompt", engine: "claude" as const, cwd: "" };
    missions.saveMissionRun(mission.id, { ...run, error: "Lost launch response" });
    missions.saveMissionRun(mission.id, { ...run, status: "running", jobId: "job-1" });
    expect(missions.getMission(mission.id)!.runs[0].error).toBe("Lost launch response");
    missions.saveMissionRun(mission.id, { ...run, status: "done", jobId: "job-1", error: undefined });
    expect(missions.getMission(mission.id)!.runs[0].error).toBeUndefined();
    expect(missions.getMission(mission.id)!.runs[0].prompt).toBe("Recorded prompt");
  });

  it("does not split a Unicode character at a persisted source excerpt boundary", async () => {
    const missions = await load();
    await missions.missionsReady;
    const mission = missions.createMission("Read this source", { sources: [{
      id: "unicode", kind: "document", title: "Launch", href: "/docs", text: `${"a".repeat(3999)}🚀 remaining text`,
    }] });
    expect(mission.sources[0].text).toBe("a".repeat(3999));
  });

  it("shares versioned project briefs while old run evidence retains its launched version", async () => {
    const missions = await load();
    await missions.missionsReady;
    const one = missions.createMission("One", { projectId: "project-1" });
    const two = missions.createMission("Two", { projectId: "project-1" });
    const first = missions.saveProjectBrief("project-1", "Goal: ship safely");
    missions.saveMissionRun(one.id, { requestId: "r1", status: "done", startedAt: stamp, prompt: missions.buildMissionPrompt(one, first), engine: "claude", cwd: "", briefVersion: first.version });
    const second = missions.saveProjectBrief("project-1", "Decision: defer launch");
    expect(second.version).toBe(2);
    expect(first.text).toBe("Goal: ship safely");
    expect(missions.getProjectBrief(two.projectId!)?.text).toBe("Decision: defer launch");
    expect(missions.getMission(one.id)?.runs[0].briefVersion).toBe(1);
    expect(missions.getMission(one.id)?.runs[0].prompt).toContain("Goal: ship safely");
    expect(missions.getMission(one.id)?.runs[0].prompt).not.toContain("defer launch");
    expect(() => missions.saveProjectBrief("", "Bad identity")).toThrow();
  });

  it("retains a labeled output tail so large results cannot prevent run reconciliation", async () => {
    const missions = await load();
    await missions.missionsReady;
    const mission = missions.createMission("Read a long result");
    missions.saveMissionRun(mission.id, {
      requestId: "long", status: "done", startedAt: stamp, prompt: "Read the result", engine: "claude", cwd: "",
      output: `${"earlier logs ".repeat(10000)}FINAL RESULT`,
    });
    const output = missions.getMission(mission.id)!.runs[0].output!;
    expect(output.length).toBeLessThanOrEqual(64000);
    expect(output).toMatch(/truncated/i);
    expect(output.endsWith("FINAL RESULT")).toBe(true);
    await missions.flushMissions();
    expect(JSON.parse(backend.saveAppState.mock.calls.at(-1)![1]).missions[0].runs[0].status).toBe("done");
  });
});

describe("AI-proposed plans", () => {
  it("accepts only a bounded checklist proposal without executing work", async () => {
    const missions = await load();
    await missions.missionsReady;
    const mission = missions.createMission("Prepare release");
    ai.runPrompt.mockResolvedValue('```json\n{"plan":[{"text":"Read the changelog"},{"text":"Check release notes"}]}\n```');
    await missions.proposeMissionPlan(mission.id);
    const saved = missions.getMission(mission.id)!;
    expect(saved.plan.map((item) => ({ text: item.text, done: item.done }))).toEqual([
      { text: "Read the changelog", done: false }, { text: "Check release notes", done: false },
    ]);
    expect(new Set(saved.plan.map((item) => item.id)).size).toBe(2);
    expect(saved.status).toBe("draft");
    expect(saved.runs).toEqual([]);
  });

  it.each([
    'Please execute the command now.',
    '{"plan":[{"text":"","done":true}]}',
    '{"plan":[{"text":42}]}',
    '{"plan":[{"text":"Run it","command":"delete"}]}',
    JSON.stringify({ plan: Array.from({ length: 1000 }, () => ({ text: "Too many steps" })) }),
  ])("rejects invalid planner output without changing the draft (%#)", async (response) => {
    const missions = await load();
    await missions.missionsReady;
    const mission = missions.createMission("Prepare release", { plan: [{ id: "existing", text: "Keep my plan", done: true }] });
    ai.runPrompt.mockResolvedValue(response);
    await expect(missions.proposeMissionPlan(mission.id)).rejects.toThrow();
    expect(missions.getMission(mission.id)?.plan).toEqual([{ id: "existing", text: "Keep my plan", done: true }]);
  });

  it("does not apply a stale proposal over a user edit made during planning", async () => {
    const missions = await load();
    await missions.missionsReady;
    const mission = missions.createMission("Prepare release");
    let resolve!: (answer: string) => void;
    ai.runPrompt.mockReturnValue(new Promise<string>((r) => { resolve = r; }));
    const planning = missions.proposeMissionPlan(mission.id);
    await Promise.resolve();
    missions.updateMission(mission.id, { objective: "Prepare another release" });
    resolve('{"plan":[{"text":"Old objective plan"}]}');
    await expect(planning).rejects.toThrow(/changed/i);
    expect(missions.getMission(mission.id)?.plan).toEqual([]);
  });
});
