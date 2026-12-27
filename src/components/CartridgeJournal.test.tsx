import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, isSnapshot } from "../api";
import { cityOf } from "../lib/cityData";
import { continuity, type Checkpoint, type Fact, type Snapshot } from "../lib/continuity/client";
import { readDay } from "../lib/day";
import { createMission, getMission, getMissions, missionsReady, saveProjectBrief } from "../lib/missions";
import type { ProjectSummary, SessionSummary } from "../types";
import { CartridgeJournal } from "./CartridgeJournal";

vi.mock("../api", () => ({
  isSnapshot: vi.fn(() => false), isTauri: () => true, isWebServer: () => false,
  api: { listSessions: vi.fn(), continuityRead: vi.fn(), loadAppState: vi.fn(async () => null), saveAppState: vi.fn(async () => {}) },
}));

const now = Date.now();
const project = (id: string, rank = 0) => ({
  id, name: id, path: "C:/Projects/" + id, lastActivity: new Date(now - rank * 60_000).toISOString(), sessionCount: 1,
} as ProjectSummary);
const session = (p: ProjectSummary, title: string) => ({
  id: p.id + "-session", projectId: p.id, title, endTime: p.lastActivity, tool: "codex",
} as SessionSummary);
const view = (projects: ProjectSummary[], locked = false) => (
  <MemoryRouter><CartridgeJournal
    city={{ ...cityOf(projects, { now }), projects, loading: false, error: null, countedAt: now, reload: vi.fn(), needs: [], running: [] }}
    day={{ ...readDay(null, new Date(now)), deck: null, live: false, reload: vi.fn() }}
    locked={locked}
  /></MemoryRouter>
);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const href = (name: string | RegExp) => screen.getByRole("link", { name }).getAttribute("href");

async function publish(p?: ProjectSummary, missionId?: string) {
  const root = "a".repeat(64);
  const fact: Fact = { at: now, source: "codex", kind: "answer", text: "Guard tested.", localRef: "/projects/merged/sessions/guard",
    confidence: "high", provenance: "observed" };
  if (missionId) {
    fact.source = "missions";
    fact.localRef = "/missions/" + missionId;
  }
  const step = { ...fact, text: "Replay the doorway" };
  const saved: Checkpoint = { id: "guard", revision: 1, projectId: root, projectLabel: "Same label", relinked: false,
    latest: fact, action: step, goal: null, outcome: fact, blocker: null, unfinished: step, lastUserAt: now,
    done: false, pinned: false, dismissed: false, waiting: false, conflict: false, laterUntil: null };
  const other = { ...saved, id: "other", projectId: "b".repeat(64), pinned: true, outcome: { ...fact, text: "Other project." } };
  const s: Snapshot = { generation: 1, policyRevision: 1, paused: false, retentionDays: 7, exclusions: [], refreshedFor: "change",
    roots: p ? [{ id: root, path: p.path.toUpperCase().replaceAll("/", "\\") + "\\" }] : [],
    checkpoints: p ? [other, saved] : [], unassigned: [],
    sources: { codex: { enabled: true, canImport: false, needsReview: false, status: "stale", lastAt: now } },
    recommendation: { current: null, suggested: null, alternatives: [], warnings: [], reason: "", deadlineWarning: false } };
  vi.mocked(api.continuityRead).mockResolvedValue(s);
  await continuity.read();
}

beforeEach(async () => {
  await missionsReady;
  vi.mocked(isSnapshot).mockReturnValue(false);
  vi.mocked(api.listSessions).mockReset().mockResolvedValue([]);
  await publish();
});
afterEach(cleanup);

it("matches a private project by normalized root, respects scope and flags stale evidence", async () => {
  const p = project("gallery");
  await publish(p);
  render(view([p]));
  expect(await screen.findByText("Guard tested.")).toBeTruthy();
  expect(screen.queryByText("Other project.")).toBeNull();
  expect(screen.getByText("Last known")).toBeTruthy();
  expect(screen.getByText("Replay the doorway")).toBeTruthy();
  expect(href("Open session")).toBe("/projects/merged/sessions/guard");
});

it("shows baked session summaries without a local brief, private handoff, mission edits or transcript links", async () => {
  const p = project("baked");
  saveProjectBrief(p.id, "Local brief");
  createMission("Private mission", { projectId: p.id, plan: [{ id: "edit", text: "Private step", done: false }] });
  await publish(p);
  vi.mocked(isSnapshot).mockReturnValue(true);
  vi.mocked(api.listSessions).mockResolvedValue([session(p, "Saved title")]);
  render(view([p], true));
  expect(await screen.findByText("Saved title")).toBeTruthy();
  expect(screen.queryByText(/Guard tested|Replay the doorway|Local brief|Private mission|Private step/)).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "Start a checklist" })).toBeNull();
  expect(href("Open project")).toBe("/projects/baked");
  expect(screen.getAllByRole("link").some(a => a.getAttribute("href")?.includes("/sessions/"))).toBe(false);
});

it("updates the selected mission only, even when a different project has the same working folder", async () => {
  const p = project("queue");
  const plan = [{ id: "one", text: "Inspect the patch", done: false }];
  const m = createMission("Fix queue", { projectId: p.id, plan });
  const other = createMission("Keep separate", { projectId: "elsewhere", cwd: p.path, plan });
  const { rerender } = render(view([p]));
  const box = await screen.findByRole("checkbox", { name: "Inspect the patch" });
  fireEvent.click(box);
  expect(getMission(m.id)?.plan[0].done).toBe(true);
  expect(getMission(other.id)?.plan[0].done).toBe(false);
  expect(href("Open mission")).toBe("/missions/" + m.id);
  rerender(view([p], true));
  expect(box.hasAttribute("disabled")).toBe(true);
  fireEvent.click(box);
  expect(getMission(m.id)?.plan[0].done).toBe(true);
});

it("opens an existing empty plan in its nearest project and exposes only internal document links", async () => {
  const p = project("parent/nested");
  const hrefDoc = "/documents?file=Notes%2Ftest.md&kind=vault";
  const m = createMission("Check the path", { cwd: p.path + "/src", sources: [
    { id: "one", kind: "vault", title: "Path notes", href: hrefDoc, text: "Draft notes" },
    { id: "two", kind: "document", title: "Outside reference", href: "https://example.org/test", text: "Other" },
  ] });
  render(view([p, project("parent", 1)]));
  await screen.findByRole("link", { name: "Path notes" });
  expect(href("Path notes")).toBe(hrefDoc);
  expect(screen.queryByRole("link", { name: "Outside reference" })).toBeNull();
  expect(href("Open mission")).toBe("/missions/" + m.id);
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "Start a checklist" })).toBeNull();
  fireEvent.click(button(/^parent /));
  expect(screen.queryByRole("link", { name: "Open mission" })).toBeNull();
});

it("creates a project-bound draft only after explicit save and never runs it", async () => {
  const p = project("empty");
  const count = getMissions().length;
  render(view([p]));
  await screen.findByText("No saved session yet.");
  fireEvent.click(button("Start a checklist"));
  const input = screen.getByRole("textbox", { name: "Steps, one per line" });
  fireEvent.change(input, { target: { value: "x".repeat(301) } });
  fireEvent.click(button("Save draft mission"));
  expect(screen.getByRole("alert").textContent).toContain("300 characters");
  expect(getMissions()).toHaveLength(count);
  fireEvent.change(input, { target: { value: "Check alerts\n\nReview logs" } });
  fireEvent.click(button("Save draft mission"));
  expect(getMissions()).toHaveLength(count + 1);
  expect(getMissions()[0]).toMatchObject({ projectId: p.id, cwd: p.path, status: "draft", runs: [],
    plan: [{ text: "Check alerts", done: false }, { text: "Review logs", done: false }] });
});

it("keeps the checklist on the referenced mission even if another mission was added more recently", async () => {
  const p = project("two");
  const first = createMission("First plan", { projectId: p.id, plan: [{ id: "a", text: "Linked step", done: false }] });
  const second = createMission("Second plan", { projectId: p.id, plan: [{ id: "b", text: "Other step", done: false }] });
  await publish(p, first.id);
  render(view([p]));
  fireEvent.click(screen.getByRole("checkbox", { name: "Linked step" }));
  expect(href("Open mission")).toBe("/missions/" + first.id);
  expect(getMission(first.id)?.plan[0].done).toBe(true);
  expect(getMission(second.id)?.plan[0].done).toBe(false);
});

it("skips scans during fast switching and reuses sessions from the last visit", async () => {
  const projects = ["DeskLamp", "blueBook", "TeaTime"].map(project);
  vi.mocked(api.listSessions).mockResolvedValue([session(projects[2], "First cup")]);
  render(view(projects));
  fireEvent.click(button("Reading view"));
  const tabs = [/^DeskLamp /, /^blueBook /, /^TeaTime /].map(button);
  expect(tabs.map(t => t.textContent)).toEqual(["DL", "BB", "TT"]);
  fireEvent.click(tabs[1]);
  fireEvent.click(tabs[2]);
  await screen.findByText("First cup");
  expect(api.listSessions).toHaveBeenCalledExactlyOnceWith("TeaTime");
  fireEvent.click(tabs[0]);
  fireEvent.click(tabs[2]);
  expect(screen.getByText("First cup")).toBeTruthy();
  expect(api.listSessions).toHaveBeenCalledTimes(1);
});

it("wraps across shelves by keyboard and ignores a late result for the previous project", async () => {
  const projects = Array.from({ length: 7 }, (_, i) => project("Shelf" + i, i));
  let finish!: (value: SessionSummary[]) => void;
  vi.mocked(api.listSessions).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce([session(projects[6], "Last project")]);
  render(view(projects));
  await waitFor(() => expect(api.listSessions).toHaveBeenCalledWith("Shelf0"));
  fireEvent.keyDown(button(/^Shelf0 /), { key: "ArrowLeft" });
  await screen.findByRole("link", { name: "Open session" });
  await act(async () => finish([session(projects[0], "Stale response")]));
  expect(document.activeElement).toBe(button(/^Shelf6 /));
  expect(screen.queryByText("Stale response")).toBeNull();
  expect(href("Open session")).toBe("/projects/Shelf6/sessions/Shelf6-session");
  fireEvent.keyDown(button(/^Shelf6 /), { key: "r" });
  expect(button("Show shelf")).toBeTruthy();
  fireEvent.keyDown(button(/^Shelf6 /), { key: "ArrowRight" });
  expect(document.activeElement).toBe(button(/^Shelf0 /));
});
