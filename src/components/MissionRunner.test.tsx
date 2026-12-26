import { useContext } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter, useNavigate } from "react-router-dom";

const io = vi.hoisted(() => ({
  snapshot: false,
  failKey: null as string | null,
  flush: vi.fn(async (_key: string) => {}),
  request: vi.fn(),
  launch: vi.fn(async () => "started"),
  recoverJobs: vi.fn(async () => {}),
  loadHistory: vi.fn(async () => {}),
  reconcile: vi.fn(async () => {}),
}));

vi.mock("../api", () => ({
  isSnapshot: () => io.snapshot,
  api: { loadAppState: vi.fn(async () => null), saveAppState: vi.fn(async () => {}) },
}));
vi.mock("../lib/appState", () => ({
  mirrorAppState: (key: string) => ({
    ready: Promise.resolve(),
    onPersist: () => {},
    flush: () => io.flush(key),
  }),
}));
vi.mock("../lib/ai", () => ({ anthropicMessages: io.request, isProviderReady: () => true, runPrompt: vi.fn() }));
vi.mock("../lib/settings", () => ({
  getSettings: () => ({ provider: "anthropic", models: { anthropic: "test-model" }, actingMode: true }),
}));
vi.mock("../lib/jobs", () => ({
  jobsSnapshot: () => ({ jobs: [] }), subscribeJobs: () => () => {},
  recoverJobs: io.recoverJobs, loadHistory: io.loadHistory,
}));
vi.mock("../lib/missionExecution", () => ({ reconcileMissions: io.reconcile }));
vi.mock("../lib/meetingRec", () => ({ myNames: () => [] }));
vi.mock("../lib/speech", () => ({ speak: vi.fn(async () => {}) }));
vi.mock("../lib/shellTools", () => {
  const tools = [
    {
      name: "draft", description: "Update the active mission draft", tier: "draft",
      input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      run: async ({ id }: { id: string }) => {
        const store = await import("../lib/missions");
        store.updateMission(id, { objective: "Updated assistant objective" }, "assistant");
        return "Draft saved.";
      },
    },
    {
      name: "launch", description: "Run approved work", tier: "confirm",
      input_schema: { type: "object", properties: {} }, summary: () => "run approved work", run: io.launch,
    },
  ];
  return { SHELL_TOOLS: tools, TOOLS_BY_NAME: new Map(tools.map((tool) => [tool.name, tool])), tierOf: (tool: { tier: string }) => tool.tier };
});

const reply = (stop_reason: string, ...content: Array<Record<string, unknown>>) => ({ stop_reason, content });
const text = (value: string) => ({ type: "text", text: value });
const call = (name: string, input: Record<string, unknown> = {}) => ({ type: "tool_use", id: `call-${name}`, name, input });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  io.snapshot = false;
  io.failKey = null;
  io.flush.mockReset().mockImplementation(async (key) => { if (key === io.failKey) throw new Error("disk full"); });
  io.request.mockReset();
  io.launch.mockClear();
  io.recoverJobs.mockClear(); io.loadHistory.mockClear(); io.reconcile.mockClear();
});
afterEach(cleanup);

async function setup(missionRoute = true) {
  const store = await import("../lib/missions");
  await store.missionsReady;
  const mission = store.createMission("Original objective", { projectId: "project-1" });
  const shell = await import("../lib/shell");
  const { ConversationReady } = await import("../lib/conversationStatus");
  const { ConversationRouter } = await import("./MissionRunner");
  function Controls() {
    const ready = useContext(ConversationReady);
    const navigate = useNavigate();
    return <>
      <output aria-label="Conversation readiness">{ready ? "ready" : "loading"}</output>
      <button onClick={() => navigate(`/missions/${mission.id}`)}>Open mission</button>
      <button onClick={() => navigate("/chat")}>General conversation</button>
    </>;
  }
  render(<MemoryRouter initialEntries={[missionRoute ? `/missions/${mission.id}` : "/chat"]}>
    <ConversationRouter><Controls /></ConversationRouter>
  </MemoryRouter>);
  await waitFor(() => expect(screen.getByLabelText("Conversation readiness").textContent).toBe("ready"));
  return { store, mission, shell };
}

it("keeps an assistant-authored active mission edit and its final reply in the same turn", async () => {
  const { store, mission, shell } = await setup();
  const answer = deferred<ReturnType<typeof reply>>();
  io.request.mockResolvedValueOnce(reply("tool_use", call("draft", { id: mission.id })))
    .mockReturnValueOnce(answer.promise)
    .mockResolvedValueOnce(reply("end_turn", text("Follow-up answer.")));
  let turn!: ReturnType<typeof shell.send>;
  act(() => { turn = shell.send("Revise the objective"); });
  await waitFor(() => expect(io.request).toHaveBeenCalledTimes(2));
  expect(store.getMission(mission.id)?.objective).toBe("Updated assistant objective");
  await act(async () => { answer.resolve(reply("end_turn", text("Draft ready to review."))); await turn; });
  expect(shell.shellState().error).toBeNull();
  expect(shell.textOf(shell.shellState().messages.at(-1)!)).toBe("Draft ready to review.");
  await act(async () => { await shell.send("Continue with that objective"); });
  expect(io.request.mock.calls[2][0].system).toContain("Updated assistant objective");
});

it("still invalidates a provider response when the user edits mission context", async () => {
  const { store, mission, shell } = await setup();
  const response = deferred<ReturnType<typeof reply>>();
  io.request.mockReturnValueOnce(response.promise);
  let turn!: ReturnType<typeof shell.send>;
  act(() => { turn = shell.send("Start this work"); });
  await waitFor(() => expect(io.request).toHaveBeenCalledOnce());
  act(() => { store.updateMission(mission.id, { objective: "User changed the task" }); });
  await act(async () => { response.resolve(reply("tool_use", call("launch"))); await turn; });
  expect(shell.shellState().error).toMatch(/context.*changed/i);
  expect(shell.getPending()).toBeNull();
  expect(io.launch).not.toHaveBeenCalled();
});

it("invalidates an approval after a user brief edit even when the previous mission edit was assistant-authored", async () => {
  const { store, mission, shell } = await setup();
  act(() => { store.updateMission(mission.id, { objective: "Assistant objective" }, "assistant"); });
  io.request.mockResolvedValueOnce(reply("tool_use", call("launch")));
  await act(async () => { await shell.send("Run this plan"); });
  expect(shell.getPending()?.name).toBe("launch");
  act(() => { store.saveProjectBrief("project-1", "User changed the project decision"); });
  await act(async () => { await shell.approve(); });
  expect(shell.getPending()).toBeNull();
  expect(io.launch).not.toHaveBeenCalled();
});

it("shows a failed conversation save once and retries switching only after the user requests it", async () => {
  await setup(false);
  io.flush.mockClear();
  io.failKey = "shell-thread";
  fireEvent.click(screen.getByRole("button", { name: "Open mission" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("disk full"));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
  expect(io.flush).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Conversation readiness").textContent).toBe("loading");
  io.failKey = null;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.getByLabelText("Conversation readiness").textContent).toBe("ready"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(io.flush).toHaveBeenCalledTimes(2);
});

it("keeps retry available after leaving and revisiting a destination whose conversation failed to save", async () => {
  await setup(false);
  io.failKey = "shell-thread";
  fireEvent.click(screen.getByRole("button", { name: "Open mission" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "General conversation" }));
  await waitFor(() => expect(screen.getByLabelText("Conversation readiness").textContent).toBe("ready"));
  io.failKey = null;
  fireEvent.click(screen.getByRole("button", { name: "Open mission" }));
  await waitFor(() => {
    const ready = screen.getByLabelText("Conversation readiness").textContent === "ready";
    expect(ready || !!screen.queryByRole("button", { name: "Try again" })).toBe(true);
  });
});

it("does not recover jobs or reconcile missions in a saved snapshot", async () => {
  io.snapshot = true;
  const { MissionRunner } = await import("./MissionRunner");
  render(<MissionRunner />);
  fireEvent.focus(window);
  expect(io.recoverJobs).not.toHaveBeenCalled();
  expect(io.loadHistory).not.toHaveBeenCalled();
  expect(io.reconcile).not.toHaveBeenCalled();
});
