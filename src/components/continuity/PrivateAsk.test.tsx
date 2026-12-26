import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { aiRequest, api } from "../../api";
import type { Answer, Snapshot } from "../../lib/continuity/client";
import { PrivateAsk } from "./PrivateAsk";
import { Resume } from "./Resume";
import { continuity } from "../../lib/continuity/client";

vi.mock("../../api", () => ({
  isTauri: () => true, isSnapshot: () => false, aiRequest: vi.fn(),
  api: { askLocal: vi.fn(), openTerminal: vi.fn(), saveAppState: vi.fn(), continuityRead: vi.fn() },
}));
vi.mock("../../lib/missions", () => ({ useMissions: () => [] }));
vi.mock("../../lib/settings", () => ({ useSettings: () => ({ actingMode: false }) }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const snapshot = { policyRevision: 2, generation: 2, checkpoints: [], sources: {},
  localSummaries: true, recommendation: {} } as unknown as Snapshot;
/** On the page of a project the field is always there and opens the rest. */
const openAsk = () => fireEvent.focus(screen.getByLabelText("Private question"));
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
function search(secret: string) {
  openAsk();
  fireEvent.change(screen.getByLabelText("Private question"), { target: { value: secret } });
  click("Ask");
}

it("unsupported questions stay private and disappear on close", async () => {
  const secret = "Private mystery";
  const sendToShell = api.openTerminal;
  vi.mocked(api.askLocal).mockResolvedValueOnce({ generation: 2, sourceIds: [], evidence: [], allowed: [] });
  render(<PrivateAsk snapshot={snapshot} projectId="studio" />);
  search(secret);
  await screen.findByText(/No matching local evidence/);
  expect(api.askLocal).toHaveBeenCalledWith(secret, { projectId: "studio", policyRevision: 2, crossProject: false });
  expect(sendToShell).not.toHaveBeenCalled();
  expect(aiRequest).not.toHaveBeenCalled();
  expect(api.saveAppState).not.toHaveBeenCalled();
  click("Close private questions");
  openAsk();
  expect(screen.queryByText(secret)).toBeNull();
});

const result: Answer = {
  generation: 2, sourceIds: ["E1"], preview: "bound-to-evidence",
  allowed: [{ sourceId: "E1", text: "Render on CPU" }],
  evidence: [{ sourceId: "E1", sources: [], projectId: "studio", kind: "Decision", lastKnown: true,
    at: 1_800_000_000_000, text: "Render on CPU", evidence: "Review meeting" }],
};

it("relabels a recent decision when its cited source disconnects during a conversation", async () => {
  const source = { enabled: true, canImport: false, needsReview: false, status: "fresh" as const, lastAt: 1_800_000_000_000 };
  const sources = [{ id: "checkpoint123", projectId: "studio", revision: 4, source: "codex", at: source.lastAt }];
  vi.mocked(api.askLocal).mockResolvedValueOnce({
    ...result, preview: null, allowed: [], evidence: [{ ...result.evidence[0], lastKnown: false, sources }],
  });
  const { rerender } = render(<PrivateAsk snapshot={{ ...snapshot, sources: { codex: source } }} projectId="studio" />);
  search("Why CPU?");
  await screen.findByText(/Review meeting/);
  expect(screen.getByRole("log").textContent).not.toContain("Last known");
  rerender(<PrivateAsk snapshot={{ ...snapshot, generation: 3,
    sources: { codex: { ...source, status: "disconnected" } } }} projectId="studio" />);
  const answer = screen.getByRole("log").textContent;
  expect(answer).toContain("Last known");
  expect(answer).toContain("Codex");
  expect(answer).toContain("checkpoi, version 4");
  expect(api.askLocal).toHaveBeenCalledTimes(1);
});

it("keeps a half typed question when a failed one is tried again", async () => {
  vi.mocked(api.askLocal).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ generation: 2, sourceIds: [], evidence: [], allowed: [] });
  render(<PrivateAsk snapshot={snapshot} projectId="studio" />);
  search("First question");
  await screen.findByText(/Couldn't search/);
  const field = screen.getByLabelText<HTMLInputElement>("Private question");
  expect(field.value).toBe("");
  fireEvent.change(field, { target: { value: "Second quest" } });
  click("Try again");
  await screen.findByText(/No matching local evidence/);
  expect(api.askLocal).toHaveBeenLastCalledWith("First question", expect.anything());
  expect(field.value).toBe("Second quest");
});

it("can recall a confirmed project decision without a checkpoint", async () => {
  vi.mocked(api.continuityRead).mockResolvedValueOnce({ ...snapshot, roots: [], unassigned: [], knowledgeProjects: ["studio"] });
  await continuity.read();
  vi.mocked(api.askLocal).mockResolvedValueOnce(result);
  render(<Resume projectId="studio" />);
  search("Why CPU?");
  expect(await screen.findByText(/Review meeting/)).toBeTruthy();
  expect(vi.mocked(api.askLocal).mock.calls[0][1].projectId).toBe("studio");
});

it("shows exact excerpts and requires fresh consent before requesting highlights", async () => {
  vi.mocked(api.askLocal).mockResolvedValueOnce(result).mockResolvedValueOnce({
    ...result, summary: { highlights: [{ sourceId: "E1", provenance: "inferred" }] },
  });
  render(<PrivateAsk snapshot={snapshot} projectId="studio" />);
  search("Why CPU?");
  await screen.findByText(/Review meeting/);
  expect(screen.getByRole("log").textContent).toContain("Last known");
  fireEvent.click(screen.getByText("Review excerpts for local highlights"));
  expect(screen.getByText("E1: Render on CPU")).toBeTruthy();
  expect(api.askLocal).toHaveBeenCalledTimes(1);
  expect(vi.mocked(api.askLocal).mock.calls[0][1].approval).toBeUndefined();
  click("Send excerpts to local Ollama");
  expect(vi.mocked(api.askLocal).mock.calls[1][1].approval).toBe(result.preview);
  expect(await screen.findByText(/Inferred highlight, E1/)).toBeTruthy();
  expect(screen.queryByText("Send excerpts to local Ollama")).toBeNull();
  expect(document.activeElement).toBe(screen.getByLabelText("Private question"));
  expect(aiRequest).not.toHaveBeenCalled();
});

it("discards delayed answers after a scope switch, a forget or a close", async () => {
  for (const change of ["scope", "forget", "close"]) {
    let finish!: (answer: Answer) => void;
    vi.mocked(api.askLocal).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const { rerender, unmount } = render(<PrivateAsk snapshot={snapshot} projectId="studio" />);
    search("private draft");
    if (change === "scope") fireEvent.click(screen.getByRole("checkbox", { name: /Search all projects/ }));
    if (change === "forget") rerender(<PrivateAsk snapshot={{ ...snapshot, policyRevision: 3 }} projectId="studio" />);
    if (change === "close") click("Close private questions");
    await act(() => finish(result));
    expect(screen.queryByText(/Review meeting|private draft/)).toBeNull();
    unmount();
  }
});
