import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../../api";
import { continuity, type KnowledgeHit, type Snapshot } from "../../lib/continuity/client";
import { Knowledge } from "./Knowledge";
import { MemoryRouter } from "react-router-dom";

vi.mock("../../api", () => ({
  isTauri: () => true, isSnapshot: () => false,
  api: { continuityRead: vi.fn(), continuityLookup: vi.fn(), continuityControl: vi.fn(), saveAppState: vi.fn(),
    previewExport: vi.fn(), confirmExport: vi.fn(), cancelExport: vi.fn(async () => {}) },
}));
vi.mock("../../lib/missions", () => ({ useMissions: () => [] }));
vi.mock("../../lib/settings", () => ({ useSettings: () => ({ actingMode: false }), getSettings: () => ({ vaultDir: "vault" }) }));

const at = 1_800_000_000_000;
const state: Snapshot = {
  generation: 2, policyRevision: 1, paused: false, retentionDays: 7, exclusions: [], sources: {},
  roots: [{ id: "studio", path: "C:/fixture/studio" }, { id: "other", path: "C:/fixture/other" }],
  checkpoints: [], unassigned: [], refreshedFor: null,
  recommendation: { current: null, suggested: null, alternatives: [], reason: "", warnings: [], deadlineWarning: false },
};
const hit: KnowledgeHit = {
  id: "v1", projectId: "studio", kind: "decision", text: "CPU render", evidence: "Synthetic review",
  sources: [], at, replaces: null, lastKnown: true,
};

async function publish(snapshot: Snapshot) {
  vi.mocked(api.continuityRead).mockResolvedValue(snapshot);
  await act(() => continuity.read());
}
beforeEach(async () => {
  await publish(state);
  vi.mocked(api.continuityLookup).mockResolvedValue([hit]);
  render(<MemoryRouter><Knowledge projectId="route" projectPath="C:/fixture/studio" /></MemoryRouter>);
  fireEvent.click(screen.getByText("Private knowledge"));
  await screen.findByText("CPU render");
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("reviews just the selected entry for inbox export", async () => {
  vi.mocked(api.previewExport).mockResolvedValueOnce({ token: "one", expiresAt: Date.now() + 300000,
    payload: { kind: "inbox", proposal: { body: "CPU render" } } });
  fireEvent.click(screen.getByText("Review inbox export"));
  await act(async () => { fireEvent.click(screen.getByText("Preview")); });
  expect(api.previewExport).toHaveBeenCalledWith({ kind: "knowledge", id: hit.id, at, policyRevision: 1 },
    { kind: "inbox", dir: "vault" });
  expect(api.confirmExport).not.toHaveBeenCalled();
  expect(screen.getByText(/auto-approved/)).toBeTruthy();
});

it("confirms an explicit same-project replacement and clears the private editor", async () => {
  expect(api.continuityLookup).toHaveBeenCalledWith("", { projectId: "studio", crossProject: false, history: false }, 1);
  expect(screen.getByText("Source may be out of date")).toBeTruthy();
  expect(screen.getByText(/^Decision, for studio,/)).toBeTruthy(); // the folder's name, not its whole path
  fireEvent.click(screen.getByText("Edit"));
  fireEvent.change(screen.getByLabelText("Confirmed knowledge"), { target: { value: "GPU render" } });
  fireEvent.change(screen.getByLabelText("Evidence description"), { target: { value: "Review 2" } });
  expect(api.continuityControl).not.toHaveBeenCalled();
  vi.mocked(api.continuityControl).mockResolvedValue({ ...state, generation: 3, policyRevision: 2 });
  vi.mocked(api.continuityLookup).mockResolvedValue([]);
  fireEvent.click(screen.getByText("Confirm replacement"));
  await screen.findByText("No matching entries.");
  expect(api.continuityControl).toHaveBeenCalledWith({
    type: "confirmKnowledge", generation: 2, replaces: "v1",
    entry: { id: expect.any(String), kind: "decision", projectId: "studio", text: "GPU render",
      evidence: "Review 2", confirmed: true, sources: [] },
  });
  expect(api.saveAppState).not.toHaveBeenCalled();
});

it("discards a late cross-project reply and clears drafts on forget or close", async () => {
  let finish!: (hits: KnowledgeHit[]) => void;
  vi.mocked(api.continuityLookup).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const all = screen.getByLabelText("Search all projects");
  fireEvent.click(all);
  expect(api.continuityLookup).toHaveBeenLastCalledWith("", { projectId: "studio", crossProject: true, history: false }, 1);
  fireEvent.click(all);
  await act(async () => finish([{ ...hit, projectId: "other", text: "Other studio" }]));
  expect(screen.queryByText("Other studio")).toBeNull();
  fireEvent.click(screen.getByText("Add entry"));
  fireEvent.change(screen.getByLabelText("Confirmed knowledge"), { target: { value: "Private draft" } });
  vi.mocked(api.continuityLookup).mockResolvedValue([]);
  await publish({ ...state, generation: 3, policyRevision: 2 });
  expect(screen.queryByDisplayValue("Private draft")).toBeNull();
  expect(screen.queryByText("CPU render")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close private knowledge" }));
  expect(screen.queryByLabelText("Search private knowledge")).toBeNull();
});

it("searches again after a failure and erases only after a confirmation", async () => {
  vi.mocked(api.continuityLookup).mockRejectedValueOnce(new Error("locked"));
  fireEvent.change(screen.getByLabelText("Search private knowledge"), { target: { value: "render" } });
  await screen.findByText(/Couldn't search/);
  fireEvent.click(screen.getByText("Try again"));
  await screen.findByText("CPU render");
  fireEvent.click(screen.getByText("Forget"));
  expect(document.activeElement).toBe(screen.getByRole("group", { name: "Confirm forget" }));
  expect(screen.queryByText("Review inbox export")).toBeNull(); // not while its entry may be erased
  expect(api.continuityControl).not.toHaveBeenCalled();
  vi.mocked(api.continuityControl).mockRejectedValue(new Error("busy"));
  await act(async () => { fireEvent.click(screen.getByText("Erase")); });
  expect(api.continuityControl).toHaveBeenCalledWith({ type: "forgetKnowledge", generation: expect.any(Number), id: "v1" });
  expect(screen.getByText(/Couldn't forget the entry/)).toBeTruthy();
});

it("lets you search while a question is open, and Cancel gives the focus back to its button", async () => {
  fireEvent.click(screen.getByText("Forget"));
  const question = await screen.findByRole("group", { name: "Confirm forget" });
  expect(question.getAttribute("aria-describedby")).toBe(screen.getByText(/^Erase this entry/).id);
  const search = screen.getByLabelText("Search private knowledge");
  search.focus();
  fireEvent.change(search, { target: { value: "c" } });
  await screen.findByRole("group", { name: "Confirm forget" });
  expect(document.activeElement).toBe(search);
  fireEvent.click(screen.getByText("Cancel"));
  await act(() => new Promise(done => requestAnimationFrame(() => done(undefined))));
  expect(document.activeElement).toBe(screen.getByText("Forget"));
});

it("opens the editor without an old error, and tells two folders of the same name apart", async () => {
  await publish({ ...state, generation: 4, policyRevision: 3, roots: [state.roots[0], { id: "clients-studio", path: "D:/clients/studio" }] });
  await screen.findByText(/^Decision, for studio \(studio\),/);
  vi.mocked(api.continuityControl).mockRejectedValue(new Error("no"));
  fireEvent.click(screen.getByText("Forget"));
  await act(async () => { fireEvent.click(screen.getByText("Erase")); });
  screen.getByText(/^Couldn't forget the entry/);
  fireEvent.click(screen.getByText("Cancel"));
  fireEvent.click(screen.getByText("Add entry"));
  expect(screen.queryByText(/^Couldn't save/)).toBeNull();
  expect(screen.getByRole("option", { name: "studio (studio)" })).toBeTruthy();
});
