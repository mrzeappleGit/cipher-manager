import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
const backend = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock("../api", () => ({ isSnapshot: () => false, isTauri: () => true, api: { loadAppState: vi.fn(async () => null), saveAppState: vi.fn(async () => {}), listProjects: vi.fn(async () => []), getSkills: vi.fn(async () => []) } }));
vi.mock("../components/Layout", () => ({ Page: ({ title, actions, children }: { title: string; actions: React.ReactNode; children: React.ReactNode }) => <div><h1>{title}</h1>{actions}{children}</div> }));
vi.mock("../components/MissionContext", () => ({ MissionContext: () => <div /> }));
vi.mock("../components/ShellThread", () => ({ ShellInput: () => <div />, ShellThread: () => <div /> }));
vi.mock("../lib/missionExecution", () => ({ startMission: backend.start, stopMission: vi.fn(), reconcileMissions: vi.fn() }));
vi.mock("../lib/jobs", () => ({ openJobs: vi.fn() }));
vi.mock("../lib/settings", () => ({ useSettings: () => ({ actingMode: true, workDir: "" }) }));
vi.mock("../lib/ai", () => ({ runPrompt: vi.fn() }));
// The first test loads the whole page from cold, next to every other test file.
vi.setConfig({ testTimeout: 20_000 });
beforeEach(() => { vi.resetModules(); localStorage.clear(); backend.start.mockReset().mockResolvedValue("job-1"); });
afterEach(cleanup);
async function setup() {
  const store = await import("../lib/missions"); await store.missionsReady;
  const m = store.createMission("Original objective");
  const Missions = (await import("./Missions")).default;
  render(<MemoryRouter initialEntries={[`/missions/${m.id}`]}><Routes><Route path="/missions/:missionId" element={<Missions />} /></Routes></MemoryRouter>);
  return { store, m };
}
it("shows the list as you left it when you come back from a mission", async () => {
  const store = await import("../lib/missions"); await store.missionsReady;
  store.updateMission(store.createMission("Finished work").id, { status: "complete" });
  const Missions = (await import("./Missions")).default;
  render(
    <MemoryRouter initialEntries={["/missions"]}>
      <Link to="/missions">Back</Link>
      <Routes>
        <Route path="/missions" element={<Missions />} />
        <Route path="/missions/:missionId" element={<Missions />} />
      </Routes>
    </MemoryRouter>
  );
  fireEvent.click(screen.getByText(/^Done/));
  fireEvent.change(screen.getByLabelText("New mission objective"), { target: { value: "Half an idea" } });
  fireEvent.click(screen.getByText("Finished work"));
  await screen.findByLabelText("Objective");
  fireEvent.click(screen.getByText("Back"));
  expect((screen.getByLabelText("New mission objective") as HTMLInputElement).value).toBe("Half an idea");
  screen.getByText("Finished work");
});
it("leads a goal's stage to its launch review and leaves out the stages of archived goals", async () => {
  const store = await import("../lib/missions"); await store.missionsReady;
  const stage = (title: string) => ({ title, objective: "Do it", engine: "claude" as const });
  const old = store.createGoal({ title: "Old goal", due: "", cwd: "D:/example", stages: [stage("Forgotten work")] });
  store.archiveGoal(old, true);
  store.createGoal({ title: "Ship it", due: "", cwd: "D:/example", stages: [stage("Plan the work"), stage("Build it")] });
  const Missions = (await import("./Missions")).default;
  render(
    <MemoryRouter initialEntries={["/missions"]}>
      <Routes>
        <Route path="/missions/:missionId?" element={<Missions />} />
        <Route path="/goals/:stageId" element={<p>Launch review</p>} />
      </Routes>
    </MemoryRouter>
  );
  expect(screen.queryByText("Forgotten work")).toBeNull();
  fireEvent.click(screen.getByText("Build it"));
  expect((await screen.findByText(/^Stage 2 of 2 in the goal/)).textContent).toContain("Ship it");
  expect(screen.queryByRole("button", { name: "Start mission" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Review stage launch" }));
  await screen.findByText("Launch review");
  expect(backend.start).not.toHaveBeenCalled();
});
it("refreshes untouched fields after an assistant edits the saved objective", async () => {
  const { store, m } = await setup();
  act(() => { store.updateMission(m.id, { objective: "Updated assistant objective" }); });
  await waitFor(() => expect((screen.getByLabelText("Objective") as HTMLTextAreaElement).value).toBe("Updated assistant objective"));
  fireEvent.click(screen.getByRole("button", { name: "Start mission" }));
  await waitFor(() => expect(backend.start).toHaveBeenCalledOnce());
  expect(store.getMission(m.id)?.objective).toBe("Updated assistant objective");
});
it("does not overwrite a saved revision while local edits conflict", async () => {
  const { store, m } = await setup();
  fireEvent.change(screen.getByLabelText("Objective"), { target: { value: "Unsaved local objective" } });
  act(() => { store.updateMission(m.id, { objective: "New saved objective" }); });
  fireEvent.click(screen.getByRole("button", { name: "Start mission" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/changed|conflict/i));
  expect(backend.start).not.toHaveBeenCalled();
  expect(store.getMission(m.id)?.objective).toBe("New saved objective");
});
