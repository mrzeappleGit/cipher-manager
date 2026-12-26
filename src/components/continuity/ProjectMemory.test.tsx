import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../../api";
import { dispatch, isContinuityDesktop, useContinuity, type Checkpoint, type ExportPreview, type Fact,
  type KnowledgeHit, type MemoryGoal, type Snapshot } from "../../lib/continuity/client";
import { memoryKey, memoryWork, projectFacts } from "../../lib/continuity/projectMemory";
import { ProjectMemory } from "./ProjectMemory";

vi.mock("../../lib/continuity/client", async original => ({
  ...await original<typeof import("../../lib/continuity/client")>(),
  dispatch: vi.fn(), isContinuityDesktop: vi.fn(() => true), useContinuity: vi.fn(),
}));
vi.mock("../../lib/missions", () => ({ useMissions: () => [] }));
const settings = vi.hoisted(() => ({ actingMode: true }));
vi.mock("../../lib/settings", () => ({ useSettings: () => settings, getSettings: () => settings }));

const now = Date.now();
const latest: Fact = { at: now, text: "Go ahead", kind: "user", localRef: "/projects/studio/sessions/one",
  source: "codex", provenance: "observed", confidence: "high" };
const c: Checkpoint = { id: "id1", projectId: "a", projectLabel: "Studio", revision: 8, latest,
  goal: latest, action: latest, unfinished: null, outcome: null, blocker: null, lastUserAt: now, laterUntil: null,
  relinked: false, pinned: false, waiting: false, done: false, dismissed: false, conflict: false };
const goal: MemoryGoal = { checkpoint: c.id, goal: { at: now - 1000, proof: "opaque" },
  text: "We chose SQLite for the database.", source: "codex" };
const state: Snapshot = { generation: 8, policyRevision: 3, paused: false, retentionDays: 7, exclusions: [],
  roots: [{ id: "a", path: "C:/Studio" }, { id: "b", path: "D:/Video" }],
  checkpoints: [c], unassigned: [], refreshedFor: null,
  sources: { codex: { enabled: true, status: "fresh", canImport: false, needsReview: false, lastAt: now } },
  recommendation: { current: null, suggested: null, alternatives: [], reason: "", warnings: [], deadlineWarning: false } };
const entry: KnowledgeHit = { id: "stored", kind: "decision", projectId: "a", text: "Use the shared renderer",
  evidence: "Discussed privately", at: now, lastKnown: false, sources: [], replaces: null };
const packet: ExportPreview = { token: "token", expiresAt: now + 300000,
  payload: { kind: "agent", agent: "Claude", text: "Reviewed packet" } };
const write = vi.fn();
const button = (name: string) => screen.getByRole("button", { name });
function mount() {
  const view = render(<ProjectMemory />);
  fireEvent.click(button("Open project memory"));
  return view;
}
beforeEach(() => {
  settings.actingMode = true;
  vi.mocked(useContinuity).mockReturnValue(state);
  vi.spyOn(api, "memoryGoals").mockResolvedValue([goal]);
  vi.spyOn(api, "continuityLookup").mockResolvedValue([entry]);
  vi.spyOn(api, "previewExport").mockResolvedValue(packet);
  vi.spyOn(api, "cancelExport").mockResolvedValue(undefined);
  vi.spyOn(api, "confirmExport").mockResolvedValue(packet.payload);
  vi.spyOn(navigator.clipboard, "writeText").mockImplementation(write);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); });

it("says on the page of a project what needs review before it is opened, and opens in the place it is given", async () => {
  vi.mocked(useContinuity).mockReturnValue({ ...state, knowledgeProjects: ["a"] });
  vi.mocked(api.continuityLookup).mockResolvedValue([entry, { ...entry, id: "old", at: now - 200 * 86_400_000 }, { ...entry, id: "other", projectId: "b", at: 1 }]);
  const panel = document.body.appendChild(document.createElement("div"));
  render(<ProjectMemory projectId="x" projectPath="C:/Studio" panel={panel} />);
  expect(await screen.findByText("1 to review")).toBeTruthy();
  expect(api.memoryGoals).not.toHaveBeenCalled();
  const link = button("Project memory");
  fireEvent.click(link);
  expect(link.getAttribute("aria-expanded")).toBe("true");
  expect(await within(panel).findByText(/Confirmed at least 180 days ago/)).toBeTruthy();
  expect(screen.queryByText("1 to review")).toBeNull();
  fireEvent.click(button("Close project memory"));
  expect(document.activeElement).toBe(link);
  expect(panel.textContent).toBe("");
  panel.remove();
});
it("does not query or suggest anything until opened on the unpaused desktop", () => {
  const view = render(<ProjectMemory />);
  expect(api.memoryGoals).not.toHaveBeenCalled();
  vi.mocked(useContinuity).mockReturnValue({ ...state, paused: true });
  view.rerender(<ProjectMemory />);
  expect(screen.queryByText("Project memory")).toBeNull();
  vi.mocked(useContinuity).mockReturnValue(state);
  vi.mocked(isContinuityDesktop).mockReturnValueOnce(false);
  view.rerender(<ProjectMemory />);
  expect(screen.queryByText("Project memory")).toBeNull();
  expect(api.continuityLookup).not.toHaveBeenCalled();
});

it("says on one line what is kept, and opens under its own name", () => {
  const view = render(<ProjectMemory />);
  expect(screen.getByText(/Nothing kept yet/)).toBeTruthy();
  vi.mocked(useContinuity).mockReturnValue({ ...state, knowledgeProjects: ["a", "b"], hasGlobalKnowledge: true });
  view.rerender(<ProjectMemory />);
  expect(screen.getByText("Memories for 2 projects, and some that hold for all projects.")).toBeTruthy();
  view.rerender(<ProjectMemory projectId="route" />);
  expect(screen.queryByRole("heading")).toBeNull();
  fireEvent.click(button("Project memory"));
  expect(screen.getByRole("heading", { name: "Project memory" })).toBeTruthy();
});

it("learns an earlier decision from its exact goal, preserving the edited draft on failure", async () => {
  mount();
  const edit = await screen.findByRole("button", { name: `Edit ${goal.text}` });
  expect(api.memoryGoals).toHaveBeenCalledWith("a", 3);
  expect(dispatch).not.toHaveBeenCalled();
  fireEvent.click(edit);
  fireEvent.change(screen.getByDisplayValue(goal.text), { target: { value: "Use SQLite locally." } });
  vi.mocked(dispatch).mockRejectedValueOnce(new Error("conflict"));
  fireEvent.click(button("Save memory"));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByDisplayValue("Use SQLite locally.")).toBeTruthy();
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "confirmKnowledge", replaces: null,
    entry: expect.objectContaining({ confirmed: true, kind: "decision", projectId: "a", text: "Use SQLite locally.",
      sources: [{ id: c.id, revision: c.revision, goal: goal.goal }] }) }));
  expect(api.previewExport).not.toHaveBeenCalled();
});

it("dismisses using only a digest, supports restoring and clears on pause", async () => {
  const view = mount();
  const dismiss = await screen.findByRole("button", { name: `Not this: ${goal.text}` });
  dismiss.focus();
  fireEvent.click(dismiss);
  await waitFor(() => expect(dispatch).toHaveBeenCalled());
  const payload = vi.mocked(dispatch).mock.calls[0][0];
  if (payload.type !== "dismissMemory") throw new Error("unexpected control");
  expect(payload.key).toMatch(/^[a-f0-9]{64}$/);
  expect(payload.key).not.toEqual(await memoryKey("different"));
  vi.mocked(useContinuity).mockReturnValue({ ...state, dismissedMemories: [payload.key] });
  view.rerender(<ProjectMemory />);
  expect(screen.queryByRole("button", { name: `Not this: ${goal.text}` })).toBeNull();
  // The dismissed one had the focus.
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Project memory" })));
  fireEvent.click(button("Restore dismissed suggestions in all projects"));
  await waitFor(() => expect(dispatch).toHaveBeenLastCalledWith({ type: "restoreMemories" }));
  vi.mocked(useContinuity).mockReturnValue({ ...state, paused: true });
  view.rerender(<ProjectMemory />);
  expect(screen.queryByText(entry.text)).toBeNull();
});

it("rejects late results when switching projects and saves global entries only in explicit global scope", async () => {
  let resolve!: (entries: KnowledgeHit[]) => void;
  vi.mocked(api.continuityLookup).mockReturnValueOnce(new Promise(r => { resolve = r; }));
  mount();
  fireEvent.change(screen.getByLabelText("Memory scope"), { target: { value: "b" } });
  await act(async () => resolve([entry]));
  expect(screen.queryByText(entry.text)).toBeNull();
  fireEvent.change(screen.getByLabelText("Memory scope"), { target: { value: "" } });
  fireEvent.click(await screen.findByText("Add a memory"));
  fireEvent.change(screen.getByLabelText("Memory"), { target: { value: "Keep neutral backgrounds" } });
  fireEvent.change(screen.getByLabelText("Evidence"), { target: { value: "Design brief" } });
  fireEvent.click(button("Save confirmed memory"));
  await waitFor(() => expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
    entry: expect.objectContaining({ projectId: null, sources: [] }) })));
});

it("keeps confirmed memories usable on lookup error and retries local evidence", async () => {
  vi.mocked(api.memoryGoals).mockRejectedValueOnce(new Error("private"));
  mount();
  expect(await screen.findByText(/Couldn't read recent activity/)).toBeTruthy();
  expect(screen.getByRole("list", { name: "Confirmed memories" })).toBeTruthy();
  fireEvent.click(button("Try again"));
  expect(await screen.findByRole("button", { name: `Edit ${goal.text}` })).toBeTruthy();
});

async function selectEntry() {
  mount();
  fireEvent.click(await screen.findByText("Share approved context"));
  fireEvent.click(screen.getByRole("checkbox", { name: /Use the shared renderer/ }));
  fireEvent.click(button("Preview for Claude"));
  await screen.findByText("Reviewed packet");
}
it("exports only the exact reviewed selection with a second explicit action", async () => {
  await selectEntry();
  expect(write).not.toHaveBeenCalled();
  expect(api.previewExport).toHaveBeenCalledWith({ kind: "agentMemory", projectId: "a",
    entries: [{ id: entry.id, at: entry.at }], policyRevision: 3 }, { kind: "agent", agent: "Claude" });
  fireEvent.click(button("Approve and copy for Claude"));
  await screen.findByText(/Copied. Paste into Claude/);
  expect(write).toHaveBeenCalledWith("Reviewed packet");
  expect(write).toHaveBeenCalledTimes(1);
});
it("invalidates preview on recipient change and exposes all three supported agents", async () => {
  await selectEntry();
  const target = screen.getByLabelText("Prepare for");
  expect(within(target).getAllByRole("option").map(o => o.textContent)).toEqual(["Claude", "Codex", "Antigravity"]);
  fireEvent.change(target, { target: { value: "Antigravity" } });
  expect(button("Preview for Antigravity")).toBeTruthy();
  expect(screen.queryByText("Reviewed packet")).toBeNull();
  expect(api.cancelExport).toHaveBeenCalledWith("token");
  expect(write).not.toHaveBeenCalled();
});
it("rejects a changed native payload", async () => {
  vi.mocked(api.confirmExport).mockResolvedValueOnce({ kind: "agent", agent: "Claude", text: "Changed" });
  await selectEntry();
  fireEvent.click(button("Approve and copy for Claude"));
  await screen.findByText(/Couldn't copy/);
  expect(write).not.toHaveBeenCalled();
});
it("requires acting mode to copy, even when permission changes after the preview", async () => {
  await selectEntry();
  settings.actingMode = false;
  fireEvent.click(button("Approve and copy for Claude"));
  await screen.findByText(/Couldn't copy/);
  expect(api.confirmExport).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});
it("does not copy an in-flight confirmation after pausing or closing the panel", async () => {
  let finish!: (p: ExportPreview["payload"]) => void;
  vi.mocked(api.confirmExport).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await selectEntry();
  fireEvent.click(button("Approve and copy for Claude"));
  fireEvent.click(button("Close project memory"));
  await act(async () => finish(packet.payload));
  expect(write).not.toHaveBeenCalled();
});
it("keeps a disabled citation out of the sharing choices", async () => {
  vi.mocked(api.continuityLookup).mockResolvedValue([{ ...entry,
    sources: [{ id: "old", revision: 1, projectId: "a", source: "disabled", at: now - 1 }] }]);
  mount();
  expect(await screen.findByText(/can't be shared/)).toBeTruthy();
  expect(screen.queryByText("Share approved context")).toBeNull();
  expect(api.previewExport).not.toHaveBeenCalled();
});
it("global habits map their distinct proofs back to the exact project checkpoints", async () => {
  const checkpoints = [c, { ...c, id: "id2", projectId: "b" }, { ...c, id: "id3" }].map((item, i) =>
    ({ ...item, latest: { ...item.latest, localRef: "/projects/view/sessions/" + i } }));
  const rows = checkpoints.map((item, i) => ({ checkpoint: item.id, source: "codex", text: "Please run the tests",
    goal: { at: now - 1000 - i, proof: "proof-" + i } }));
  vi.mocked(useContinuity).mockReturnValue({ ...state, checkpoints });
  vi.mocked(api.memoryGoals).mockResolvedValue(rows);
  mount();
  fireEvent.change(screen.getByLabelText("Memory scope"), { target: { value: "" } });
  fireEvent.click(await screen.findByRole("button", { name: /^Save Often requests/ }));
  expect(api.memoryGoals).toHaveBeenLastCalledWith(null, 3);
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ entry: expect.objectContaining({
    kind: "preference", projectId: null,
    sources: rows.map(row => ({ id: row.checkpoint, revision: 8, goal: row.goal })),
  }) }));
});
it("keeps facts on a single objective, rejects hidden work and prefers updated confirmed steps", () => {
  const newer = { ...c, id: "other", latest: { ...latest, text: "Background save" }, goal: null };
  const updated = { ...c, waiting: true, blocker: { ...latest, at: now - 1, text: "Old blocker" },
    unfinished: { ...latest, text: "Check the export" }, action: { ...latest, provenance: "userConfirmed" as const } };
  const work = memoryWork({ ...state, checkpoints: [newer, updated, { ...c, dismissed: true }, { ...c, conflict: true },
    { ...c, relinked: true }, { ...c, laterUntil: now + 1 }] }, "a", now);
  expect(work).toHaveLength(2);
  expect(projectFacts(work, "id1").map(f => f.text)).toEqual(["Check the export"]);
  expect(projectFacts(work, "id1", [goal])[0]).toMatchObject({ label: "Earlier request", text: goal.text });
  expect(memoryWork({ ...state, sources: {} }, "a", now)).toEqual([]);
  expect(memoryWork({ ...state, paused: true }, "a", now)).toEqual([]);
});
