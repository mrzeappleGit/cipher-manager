import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { Toaster } from "../Toaster";
import { GoalBoard, sayStage, type GoalDraft, type GoalView } from "./GoalBoard";

type StageView = GoalView["stages"][number];
const stage = (n: number, over: Partial<StageView> = {}): StageView => ({
  id: `mission-${n}`, title: `Stage ${n}`, objective: `Objective ${n}`, engine: "claude", status: "waiting",
  ready: false, reason: "", complete: false, running: false, ...over,
});
const goal = (over: Partial<GoalView> = {}): GoalView => ({
  id: "goal-1", title: "Synthetic goal", due: "", progress: 0, overdue: false, archived: false, stages: [stage(1)], ...over,
});

function Where() { return <p data-testid="where">{useLocation().pathname}</p>; }
function view(props: Partial<Omit<Parameters<typeof GoalBoard>[0], "creating" | "onClose">> = {}) {
  const spies = { onCreate: vi.fn(async (_: GoalDraft) => true), onReview: vi.fn(), onArchive: vi.fn() };
  const all = { goals: [], defaultCwd: "C:/synthetic/project", busy: false, ...spies, ...props };
  // Like the page: the button that opens the form stands in its head.
  function Board() {
    const [creating, setCreating] = useState(false);
    return <>
      {!creating && <button onClick={() => setCreating(true)}>New goal</button>}
      <GoalBoard {...all} creating={creating} onClose={() => setCreating(false)} />
    </>;
  }
  render(<MemoryRouter initialEntries={["/goals"]}>
    <Routes><Route path="*" element={<><Board /><Where /><Toaster /></>} /></Routes>
  </MemoryRouter>);
  return all;
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const field = (name: string | RegExp) => screen.getByLabelText(name) as HTMLInputElement;
const type = (name: string | RegExp, value: string) => fireEvent.change(field(name), { target: { value } });
const submit = async () => { await act(async () => { fireEvent.click(button("Save draft goal")); }); };
afterEach(cleanup);

it("shows an empty state and no archived group without goals", () => {
  view();
  expect(screen.getByText("No active goals yet.")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Active goals (0)" })).toBeTruthy();
  expect(screen.queryByText(/Archived/)).toBeNull();
  expect(button("New goal")).toBeTruthy();
});

it("shows progress, due date, overdue state, engines, statuses and reasons", () => {
  view({ goals: [goal({ due: "2026-12-01", overdue: true, progress: 140, stages: [
    stage(1, { complete: true, status: "accepted", engine: "claude" }),
    stage(2, { engine: "codex", status: "blocked", reason: "Waiting on stage 1 review" }),
    stage(3, { engine: "gemini" }),
  ] })] });
  const bar = screen.getByRole("progressbar", { name: "Progress: Synthetic goal" });
  expect(bar.getAttribute("aria-valuenow")).toBe("100");
  expect(screen.getByText("1 of 3 stages accepted").title).toBe("100%");
  expect(screen.getByRole("heading", { name: "2. Stage 2" })).toBeTruthy();
  expect(screen.getByText(/^Overdue since/)).toBeTruthy();
  expect(document.querySelector("time")?.getAttribute("dateTime")).toBe("2026-12-01");
  // Reading and tab order follow the sequence of approvals.
  const steps = within(screen.getByRole("list", { name: "Stages for Synthetic goal" })).getAllByRole("listitem");
  expect(steps.map(s => s.getAttribute("data-state"))).toEqual(["complete", "blocked", "waiting"]);
  expect(steps[1].getAttribute("aria-current")).toBe("step");
  expect(steps[0].getAttribute("aria-current")).toBeNull();
  for (const t of ["Accepted, work by Claude", "Waiting on stage 1 review", "Waiting, then Gemini"]) expect(screen.getByText(t)).toBeTruthy();
});

it("says in words where a stage stands, and marks only the current one that waits for you", () => {
  const say = (over: Partial<StageView>, current = true) => sayStage(stage(1, over), current);
  expect(say({ ready: true, status: "review" })).toEqual({ words: "Ready to review, Claude is done", needs: true });
  expect(say({ ready: true, status: "blocked", run: "failed" })).toEqual({ words: "Claude's latest run failed", needs: true, failed: true });
  expect(say({ ready: true, status: "blocked", run: "interrupted" }).words).toBe("Claude's latest run was interrupted");
  expect(say({ ready: true, status: "draft", engine: "codex" })).toEqual({ words: "Ready to launch with Codex" });
  expect(say({ running: true, run: "running" })).toEqual({ words: "Claude is running" });
  expect(say({ running: true, run: "uncertain" }).needs).toBe(true);
  expect(say({ status: "draft", reason: "Waiting for acceptance of stage 2." }, false)).toEqual({ words: "Waiting for stage 2", needs: false });
  expect(say({ complete: true })).toEqual({ words: "Accepted" });
});

it("asks before it drops a goal you have started to write", () => {
  view();
  fireEvent.click(button("New goal"));
  type("Goal", "Half an idea");
  fireEvent.keyDown(field("Goal"), { key: "Escape" });
  expect(screen.getByText("Discard your changes?")).toBeTruthy();
  fireEvent.click(button("Keep editing"));
  expect(field("Goal").value).toBe("Half an idea");
});

it("clamps bad progress and keeps an unparseable due date as text", () => {
  view({ goals: [goal({ progress: NaN, due: "someday" })] });
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("0");
  expect(screen.getByText(/Due\s*someday/)).toBeTruthy();
});

it("offers Review launch only for ready stages and never launches directly", () => {
  const p = view({ goals: [goal({ stages: [
    stage(1, { ready: true, status: "ready" }), stage(2, { ready: true, complete: true }),
    stage(3, { ready: true, running: true, status: "running" }), stage(4),
  ] })] });
  expect(screen.getAllByRole("button", { name: /Review launch/ })).toHaveLength(1);
  fireEvent.click(button("Review launch: Stage 1"));
  expect(p.onReview).toHaveBeenCalledWith("mission-1");
  expect(p.onCreate).not.toHaveBeenCalled();
  expect(p.onArchive).not.toHaveBeenCalled();
});

it("has one main button: the first stage that waits, its result while there is one, or the open form", () => {
  const waiting = (first: Partial<StageView>) => [
    goal({ id: "g-old", title: "Old goal", archived: true, stages: [stage(9, { ready: true, status: "ready" })] }),
    goal({ stages: [stage(1, { ready: true, ...first })] }),
    goal({ id: "g-next", title: "Next goal", stages: [stage(2, { ready: true, status: "ready" })] }),
  ];
  const main = () => [...document.querySelectorAll(".btn-main")].map(b => b.getAttribute("aria-label") ?? b.textContent);
  view({ goals: waiting({ status: "ready" }) });
  expect(main()).toEqual(["Review launch: Stage 1"]);
  cleanup();
  view({ goals: waiting({ status: "review" }) });
  expect(main()).toEqual(["Details and results: Stage 1"]);
  fireEvent.click(button("New goal"));
  expect(main()).toEqual(["Save draft goal"]);
});

it("links each stage to its mission detail", () => {
  view({ goals: [goal({ stages: [stage(1, { id: "m/1 x" })] })] });
  fireEvent.click(screen.getByRole("link", { name: "Details and results: Stage 1" }));
  expect(screen.getByTestId("where").textContent).toBe("/missions/m%2F1%20x");
});

it("blocks archive while a stage runs, and archives or restores otherwise", () => {
  const p = view({ goals: [
    goal({ id: "g-run", title: "Running goal", stages: [stage(1, { running: true })] }),
    goal({ id: "g-idle", title: "Idle goal" }),
    goal({ id: "g-old", title: "Old goal", archived: true, progress: 50 }),
  ] });
  expect((button("Archive goal: Running goal") as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/Archive is unavailable while a stage is running/)).toBeTruthy();
  fireEvent.click(button("Archive goal: Idle goal"));
  expect(p.onArchive).toHaveBeenCalledWith("g-idle", true);
  expect(screen.getByRole("heading", { name: "Active goals (2)" })).toBeTruthy();
  expect(screen.getByText("Archived (1)")).toBeTruthy();
  fireEvent.click(button("Restore goal: Old goal"));
  expect(p.onArchive).toHaveBeenCalledWith("g-old", false);
});

it("disables review, archive and saving while busy", () => {
  view({ busy: true, goals: [goal({ stages: [stage(1, { ready: true })] })] });
  expect((button("Review launch: Stage 1") as HTMLButtonElement).disabled).toBe(true);
  expect((button("Archive goal: Synthetic goal") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(button("New goal"));
  expect((button("Save draft goal") as HTMLButtonElement).disabled).toBe(true);
});

it("explains approval and refuses to save an incomplete goal", async () => {
  const p = view({ defaultCwd: "" });
  fireEvent.click(button("New goal"));
  expect(screen.getByText(/Saving only creates a draft goal, shared with your connected Cipher clients/)).toBeTruthy();
  expect(field("Goal").maxLength).toBe(120);
  expect(field("Working folder").maxLength).toBe(2048);
  expect(field("Stage 1 objective").maxLength).toBe(4000);
  await submit();
  const alert = screen.getByRole("alert");
  for (const t of ["Goal title is required.", "Working folder is required.", "Stage 1 needs a title.", "Stage 1 needs an objective."])
    expect(within(alert).getByText(t)).toBeTruthy();
  expect(field("Goal").getAttribute("aria-invalid")).toBe("true");
  expect(p.onCreate).not.toHaveBeenCalled();
});

it("adds, reorders and removes stages within 1 to 8", () => {
  view();
  fireEvent.click(button("New goal"));
  expect((button("Remove stage 1") as HTMLButtonElement).disabled).toBe(true);
  type("Stage 1 title", "First");
  fireEvent.click(button("Add stage"));
  type("Stage 2 title", "Second");
  fireEvent.click(button("Move stage 2 up"));
  expect(field("Stage 1 title").value).toBe("Second");
  expect(field("Stage 2 title").value).toBe("First");
  fireEvent.click(button("Remove stage 1"));
  expect(field("Stage 1 title").value).toBe("First");
  expect(document.activeElement?.textContent).toBe("Stages (1 of 8)");
  for (let i = 0; i < 7; i++) fireEvent.click(button("Add stage"));
  expect(screen.getByRole("heading", { name: "Stages (8 of 8)" })).toBeTruthy();
  expect((button("Add stage") as HTMLButtonElement).disabled).toBe(true);
  expect((button("Move stage 8 down") as HTMLButtonElement).disabled).toBe(true);
});

it("fills the plan, build and review template from the goal without saving", () => {
  const p = view();
  fireEvent.click(button("New goal"));
  type("Goal", "Ship overlay editor");
  fireEvent.click(button("Use plan, build and review"));
  expect([1, 2, 3].map(i => field(`Stage ${i} title`).value)).toEqual(["Plan", "Implement", "Review"]);
  expect([1, 2, 3].map(i => (screen.getByLabelText(`Stage ${i} engine`) as HTMLSelectElement).value)).toEqual(["claude", "codex", "claude"]);
  expect(field("Stage 2 objective").value).toContain("Ship overlay editor");
  expect(p.onCreate).not.toHaveBeenCalled();
});

it("keeps the form after a failed save and resets after success", async () => {
  const onCreate = vi.fn<(d: GoalDraft) => Promise<boolean>>().mockResolvedValueOnce(false)
    .mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(true);
  view({ onCreate });
  fireEvent.click(button("New goal"));
  expect(field("Working folder").value).toBe("C:/synthetic/project");
  type("Goal", "  Ship it  ");
  type("Due date (optional)", "2027-01-15");
  type("Stage 1 title", " Plan ");
  type("Stage 1 objective", "Plan the work");
  fireEvent.change(screen.getByLabelText("Stage 1 engine"), { target: { value: "gemini" } });
  await submit();
  expect(onCreate).toHaveBeenLastCalledWith({ title: "Ship it", due: "2027-01-15", cwd: "C:/synthetic/project",
    stages: [{ title: "Plan", objective: "Plan the work", engine: "gemini" }] });
  expect(screen.getByText(/Couldn't save this goal/)).toBeTruthy();
  expect(field("Goal").value).toBe("  Ship it  ");
  await submit();
  expect(field("Stage 1 objective").value).toBe("Plan the work");
  await submit();
  expect(onCreate).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole("button", { name: "Save draft goal" })).toBeNull();
  expect(screen.getByText(/Saved “Ship it” as a draft/)).toBeTruthy();
  fireEvent.click(button("New goal"));
  expect(field("Goal").value).toBe("");
  expect(field("Due date (optional)").value).toBe("");
  expect(field("Stage 1 title").value).toBe("");
});
