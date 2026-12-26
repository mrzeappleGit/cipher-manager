import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../../api";
import { dispatch, isContinuityDesktop, type Checkpoint, type Fact, type KnowledgeHit, type Snapshot } from "../../lib/continuity/client";
import { nextLocalMidnight } from "../../lib/continuity/today";
import { Proactive } from "./Proactive";

vi.mock("../../lib/continuity/client", async importOriginal => ({
  ...await importOriginal<typeof import("../../lib/continuity/client")>(),
  dispatch: vi.fn(), isContinuityDesktop: vi.fn(() => true),
}));
vi.mock("../../lib/missions", () => ({ useMissions: () => [] }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); });

const now = Date.now();
const report: Fact = { source: "codex", kind: "user", text: "Redis tunnel failed EADDRINUSE",
  localRef: "/projects/test/sessions/abc", at: now, confidence: "high", provenance: "observed" };
const action = { ...report, text: "Check the listener" };
const c: Checkpoint = { id: "a".repeat(64), projectId: "p", projectLabel: "Test", revision: 1, goal: report,
  unfinished: action, latest: report, action, lastUserAt: now, outcome: null, blocker: null, laterUntil: null,
  done: false, conflict: false, waiting: false, pinned: false, dismissed: false, relinked: false };
const state: Snapshot = { generation: 2, policyRevision: 1, paused: false, retentionDays: 7, exclusions: [],
  roots: [], checkpoints: [c], unassigned: [], refreshedFor: null, hasGlobalKnowledge: true,
  sources: { codex: { enabled: true, status: "fresh", canImport: false, needsReview: false, lastAt: now } },
  recommendation: { current: null, suggested: null, alternatives: [], reason: "", warnings: [], deadlineWarning: false } };
const fix: KnowledgeHit = { id: "s", kind: "solution", projectId: null, text: "Choose a free port",
  evidence: "EADDRINUSE", at: now - 5000, lastKnown: false, replaces: null, sources: [] };
const page = (patch: Partial<Snapshot> = {}) =>
  <MemoryRouter><Proactive s={{ ...state, ...patch }} now={now} /></MemoryRouter>;

it("keeps priorities usable and retries the local confirmed-solution lookup", async () => {
  const lookup = vi.spyOn(api, "continuityLookup").mockRejectedValueOnce(new Error("private detail")).mockResolvedValue([fix]);
  const { rerender } = render(page());
  fireEvent.click(await screen.findByRole("button", { name: "Try again to look for past solutions" }));
  expect(screen.queryByText("private detail")).toBeNull();
  expect(screen.getByRole("heading", { name: action.text })).toBeTruthy();
  expect(await screen.findByText(fix.text)).toBeTruthy();
  expect(lookup).toHaveBeenCalledWith("", { projectId: null, crossProject: true, history: false }, 1);
  rerender(page({ generation: 3 }));
  expect(lookup).toHaveBeenCalledTimes(2);
  rerender(page({ paused: true }));
  expect(screen.queryByText(fix.text)).toBeNull();
});

it("discards late results from a previous policy and does not leak them after resuming", async () => {
  let resolve!: (hits: KnowledgeHit[]) => void;
  const lookup = vi.spyOn(api, "continuityLookup").mockReturnValueOnce(new Promise(r => { resolve = r; })).mockResolvedValue([]);
  const { rerender } = render(page());
  expect(screen.getByText(/Checking your private/)).toBeTruthy();
  rerender(page({ policyRevision: 2 }));
  await act(async () => resolve([fix]));
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(fix.text)).toBeNull();
  expect(screen.queryByText(/Checking your private/)).toBeNull();
});

it("skips private lookups outside desktop, when paused or disabled, or without saved knowledge", () => {
  const lookup = vi.spyOn(api, "continuityLookup").mockResolvedValue([]);
  vi.mocked(isContinuityDesktop).mockReturnValueOnce(false);
  const { rerender } = render(page());
  expect(screen.queryByText("Work signals")).toBeNull();
  rerender(page({ paused: true }));
  rerender(page({ sources: {} }));
  expect(screen.queryByText("Work signals")).toBeNull();
  rerender(page({ hasGlobalKnowledge: false }));
  expect(screen.getByText("Work signals")).toBeTruthy();
  expect(lookup).not.toHaveBeenCalled();
});

it("links only to a vetted reader, saves a daily hide by opaque ID and recovers from failed restores", async () => {
  const { rerender } = render(page({ hasGlobalKnowledge: false }));
  expect(screen.getByRole("link", { name: "Open session" }).getAttribute("href")).toBe(report.localRef);
  fireEvent.click(screen.getByRole("button", { name: /Hide for today/ }));
  expect(dispatch).toHaveBeenCalledWith({ type: "hideToday", key: "priority:" + c.id, until: nextLocalMidnight(now) });
  rerender(page({ hasGlobalKnowledge: false, hiddenToday: { ["priority:" + c.id]: nextLocalMidnight(now) } }));
  expect(screen.queryByText(action.text)).toBeNull();
  vi.mocked(dispatch).mockRejectedValueOnce(new Error());
  fireEvent.click(screen.getByRole("button", { name: /Restore hidden/ }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Restore hidden/ }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(dispatch).toHaveBeenLastCalledWith({ type: "restoreToday" });
});
