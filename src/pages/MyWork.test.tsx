import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { Answer, Fact, Snapshot } from "../lib/continuity/client";
import MyWork from "./MyWork";

const io = vi.hoisted(() => ({ s: null as Snapshot | null, desktop: true, notice: "", ask: vi.fn(), previous: vi.fn(), read: vi.fn() }));
vi.mock("../components/Layout", () => ({ Page: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock("../api", () => ({ api: { memoryGoals: io.previous } }));
vi.mock("../lib/continuity/client", () => ({ askLocal: io.ask, useContinuity: () => io.s,
  useContinuityNotice: () => io.notice, isContinuityDesktop: () => io.desktop, continuity: { read: io.read } }));
vi.mock("../lib/missions", () => ({ useMissions: () => [] }));
vi.mock("../components/continuity/Handoff", () => ({ Handoff: () => null }));

function sample(text = "Draw a diagram"): Snapshot {
  const at = Date.now() - 300;
  const goal: Fact = { text, at, localRef: "/projects/desk/sessions/thread", source: "claude",
    confidence: "high", provenance: "observed", kind: "user" };
  const outcome = { ...goal, at: at + 100, text: "Added labels", kind: "answer" };
  return { generation: 7, policyRevision: 2, paused: false, retentionDays: 7, exclusions: [], unassigned: [], roots: [],
    refreshedFor: null, sources: { claude: { enabled: true, status: "fresh", lastAt: at, needsReview: false, canImport: true } },
    checkpoints: [{ id: "t1", revision: 4, projectId: "p1", projectLabel: "Atlas", relinked: false,
      latest: outcome, goal, action: outcome, outcome, unfinished: null, blocker: null, done: false, pinned: false,
      conflict: false, waiting: false, dismissed: false, laterUntil: null, lastUserAt: at }],
    recommendation: { current: null, suggested: null, alternatives: [], reason: "", warnings: [], deadlineWarning: false } };
}
const tree = () => <MemoryRouter><MyWork /></MemoryRouter>;
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const input = () => screen.getByLabelText("Work question") as HTMLInputElement;
function type(value: string) { fireEvent.change(input(), { target: { value } }); }
function search(value: string) { type(value); click("Ask"); }
const cyan: Answer = { generation: 7, allowed: [], sourceIds: [], evidence: [{ projectId: "p1", at: Date.now() - 200,
  sourceId: "src", kind: "Decision", text: "Use cyan for labels", evidence: "Readable", lastKnown: false, sources: [] }] };

beforeEach(() => {
  io.s = sample();
  io.desktop = true;
  io.notice = "";
  io.ask.mockReset();
  io.previous.mockReset();
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("answers from local handoffs, links evidence and leaves no question in chat or storage", () => {
  const page = render(tree());
  search("Where did I leave off on Atlas?");
  expect(screen.getByText("Added labels")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open session" }).getAttribute("href")).toBe("/projects/desk/sessions/thread");
  expect(io.ask).not.toHaveBeenCalled();
  expect(io.previous).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0);
  type("Private unsent draft");
  input().focus();
  io.s = { ...io.s!, generation: 8 };
  page.rerender(tree());
  expect(document.activeElement).toBe(input());
  expect(input().value).toBe("Private unsent draft");
  io.s = { ...io.s, policyRevision: 3 };
  page.rerender(tree());
  expect(input().value).toBe("");
  expect(screen.queryByRole("article")).toBeNull();
});

it("looks up earlier intent only for an acknowledgement in the same project and session", async () => {
  io.s = sample("Go ahead");
  io.previous.mockResolvedValue([
    { source: "claude", checkpoint: "other", goal: { at: Date.now() - 700 }, text: "Wrong project" },
    { source: "claude", checkpoint: "t1", goal: { at: Date.now() - 900 }, text: "Design the toolbar" },
  ]);
  render(tree());
  search("What am I working on in Atlas?");
  expect(await screen.findByText("Design the toolbar")).toBeTruthy();
  expect(screen.queryByText("Wrong project")).toBeNull();
  expect(io.previous).toHaveBeenCalledWith("p1", 2);
  expect(io.ask).not.toHaveBeenCalled();
});

it("binds private lookup to a project without inference approval and invalidates stale results", async () => {
  io.ask.mockResolvedValue(cyan);
  const page = render(tree());
  search("Find cyan in Atlas");
  await screen.findByText("Use cyan for labels");
  expect(io.ask).toHaveBeenCalledWith("cyan", { projectId: "p1", policyRevision: 2, crossProject: false });
  expect(fetch).not.toHaveBeenCalled();
  io.s = { ...io.s!, generation: 8 };
  page.rerender(tree());
  expect(screen.queryByText("Use cyan for labels")).toBeNull();
  expect(screen.getByRole("alert").textContent).toMatch(/Try again/);
  io.s = { ...io.s, checkpoints: [] };
  page.rerender(tree());
  expect(screen.getByText(/project is unavailable/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(io.ask).toHaveBeenCalledOnce();
});

it.each(["clear", "change scope", "pause", "forget"])("discards late evidence after %s", async action => {
  let finish!: (value: Answer) => void;
  io.ask.mockImplementation(() => new Promise<Answer>(resolve => { finish = resolve; }));
  const page = render(tree());
  search("cyan");
  if (action === "clear") click("Clear question and answer");
  if (action === "change scope") fireEvent.change(screen.getByLabelText("Scope"), { target: { value: "p1" } });
  if (action === "pause") io.s = { ...io.s!, paused: true };
  if (action === "forget") io.s = { ...io.s!, policyRevision: 3 };
  page.rerender(tree());
  await act(async () => finish(cyan));
  expect(screen.queryByText("Use cyan for labels")).toBeNull();
  expect(screen.queryByRole("article")).toBeNull();
  if (action !== "pause") expect(input().value).toBe("");
});

it("shows only the desktop form with live history and enabled sources", () => {
  io.desktop = false;
  const page = render(tree());
  expect(screen.queryByLabelText("Work question")).toBeNull();
  io.desktop = true;
  io.s = { ...io.s!, sources: {} };
  page.rerender(tree());
  expect(screen.getByText(/No work sources/)).toBeTruthy();
  expect(screen.queryByLabelText("Work question")).toBeNull();
});

it("waits for the history, and reads it again on request when that failed", () => {
  io.s = null;
  const page = render(tree());
  expect(screen.getByRole("status").textContent).toMatch(/Loading/);
  io.notice = "Couldn't open your private history. Trying again…";
  page.rerender(tree());
  expect(screen.getByRole("alert").textContent).toMatch(/Couldn't open/);
  click("Try again");
  expect(io.read).toHaveBeenCalledOnce();
});
