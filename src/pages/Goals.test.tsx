import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const io = vi.hoisted(() => ({
  disk: null as string | null, launch: vi.fn(), acting: true, desktop: true,
}));
vi.mock("../api", () => ({ isSnapshot: () => false, isTauri: () => io.desktop, api: {
  loadAppState: async () => io.disk,
  saveAppState: async (_key: string, raw: string) => { io.disk = raw; },
} }));
vi.mock("../components/Layout", () => ({ Page: ({ actions, children }: { actions: ReactNode; children: ReactNode }) => <main>{actions}{children}</main> }));
vi.mock("../lib/settings", () => {
  const settings = () => ({ actingMode: io.acting, workDir: "D:/example" });
  return { useSettings: settings, getSettings: settings, settingsReady: Promise.resolve() };
});
vi.mock("../lib/ai", () => ({ runPrompt: vi.fn() }));
vi.mock("../lib/jobs", () => ({
  jobCommand: () => ({ bin: "demo", cwd: "D:/example", args: "--check" }),
  launchJob: io.launch,
}));
vi.mock("../lib/continuity/client", () => ({
  useContinuity: () => ({ paused: true, away: [] }), useContinuityNotice: () => "", isContinuityDesktop: () => io.desktop,
}));

// The first test loads the whole page from cold, next to every other test file.
vi.setConfig({ testTimeout: 20_000 });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const button = (name: string) => screen.findByRole("button", { name }) as Promise<HTMLButtonElement>;
beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  io.disk = null;
  io.acting = io.desktop = true;
  io.launch.mockReset().mockResolvedValue("job1");
});
afterEach(cleanup);

async function show(route = "/goals", accepted = false) {
  const m = await import("../lib/missions");
  await m.missionsReady;
  if (accepted) {
    m.createGoal({ title: "Test goal", due: "", cwd: "D:/example", stages: [
      { title: "First", objective: "Draft a plan", engine: "claude" },
      { title: "Second", objective: "Build", engine: "codex" },
    ] });
    const id = m.getMissions()[0].id;
    m.saveMissionRun(id, { requestId: "r", jobId: "j", engine: "claude", status: "done", cwd: "D:/example",
      prompt: "Example", output: "Keep this and remove that", startedAt: new Date().toISOString() });
    m.updateMission(id, { status: "review" });
    m.updateMission(id, { status: "complete" });
    await m.flushMissions();
  }
  const Goals = (await import("./Goals")).default;
  render(<MemoryRouter initialEntries={[route]}><Routes>
    <Route path="/goals/:stageId?" element={<Goals />} />
    <Route path="/missions/:id" element={<p>Mission opened</p>} />
  </Routes></MemoryRouter>);
  return m;
}

it("saves a template without running it, hides paused suggestions, and cancels safely", async () => {
  const m = await show();
  expect(screen.queryByText("Automation ideas")).toBeNull();
  click("New goal");
  fireEvent.change(screen.getByLabelText("Goal"), { target: { value: "Example goal" } });
  click(/Use plan/);
  click("Save draft goal");
  fireEvent.click(await button("Review launch: Plan"));
  await button("Approve and start Claude");
  expect(screen.getByText("Program").nextElementSibling!.textContent).toBe("demo --check");
  click("Cancel");
  expect(m.getMissions().map(s => s.status)).toEqual(["draft", "draft", "draft"]);
  expect(io.launch).not.toHaveBeenCalled();
});

it("requires a fresh preview of handoff edits and opens the mission after approval", async () => {
  await show("/goals", true);
  click("Review launch: Second");
  await button("Approve and start Codex");
  expect(screen.queryByText(/remove that/)).toBeNull();
  click("Use result excerpt");
  expect(screen.queryByRole("button", { name: /Approve and start/ })).toBeNull();
  fireEvent.change(screen.getByLabelText("Optional handoff from stage 1", { selector: "textarea" }), { target: { value: "Keep this" } });
  click("Refresh preview");
  const approve = await button("Approve and start Codex");
  expect(document.querySelector("pre")!.textContent).toContain("Keep this");
  expect(io.launch).not.toHaveBeenCalled();
  fireEvent.click(approve);
  fireEvent.click(approve); // a second press starts nothing
  await screen.findByText("Mission opened");
  expect(io.launch).toHaveBeenCalledOnce();
  expect(io.launch.mock.calls[0][0].prompt).not.toContain("remove that");
});

it("leaves the preview readable in read-only mode", async () => {
  io.acting = false;
  await show("/goals", true);
  click("Review launch: Second");
  expect((await button("Approve and start Codex")).disabled).toBe(true);
  expect(screen.getByRole("link", { name: "Turn it on in Settings" })).toBeTruthy();
  expect(io.launch).not.toHaveBeenCalled();
});

it("does not expose an approval button when the stage is missing", async () => {
  await show("/goals/missing");
  expect(screen.getByText(/unavailable/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
});
