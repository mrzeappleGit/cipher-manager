import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { api } from "../api";
import ProjectDetail from "./ProjectDetail";

const settings = vi.hoisted(() => ({ actingMode: true, claudeBin: "", hiddenTags: [] }));
vi.mock("../lib/settings", () => ({ useSettings: () => settings, getSettings: () => settings }));
vi.mock("../components/Layout", () => ({ Page: ({ title, subtitle, actions, children }: any) => <main><h1>{title}</h1>{subtitle}{actions}{children}</main> }));
vi.mock("../components/continuity/Resume", () => ({ Resume: () => null }));
vi.mock("../lib/continuity/client", () => ({ useContinuity: () => null }));
vi.mock("../lib/day", () => ({ useNow: () => new Date() }));
vi.mock("../api", () => ({ api: { loadAppState: vi.fn(async () => null), saveAppState: vi.fn(async () => {}), listProjects: vi.fn(), listSessions: vi.fn(), agentSpawn: vi.fn(async () => ({ id: "a1" })) } }));

const tokens = { input: 1000, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 };
const session = (i: number) => ({ id: `s${i}`, projectId: "p", title: `Session ${i}`, firstPrompt: `Prompt ${i}`, models: ["claude-opus-4-8"], tokens, messageCount: 10 + i, sizeBytes: 2048,
  startTime: new Date(Date.now() - i * 86_400_000).toISOString(), endTime: null, gitBranch: "main", hasSubagents: i === 0 });
const project = { id: "p", name: "studio", path: "C:/dev/studio", pathExists: true, models: [], tokens, sessionCount: 14, messageCount: 48200, sizeBytes: 4096, lastActivity: null };
const At = () => <output>{useLocation().pathname + useLocation().search}</output>;
const open = () => render(<MemoryRouter initialEntries={["/projects/p"]}><At /><Routes><Route path="/projects/:projectId" element={<ProjectDetail />} /><Route path="*" element={null} /></Routes></MemoryRouter>);

beforeEach(() => {
  settings.actingMode = true;
  vi.mocked(api.listProjects).mockResolvedValue([project] as never);
  vi.mocked(api.listSessions).mockResolvedValue(Array.from({ length: 14 }, (_, i) => session(13 - i)) as never);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("lists the newest sessions first, the rest on request, and marks a row together with its window", async () => {
  const { container } = open();
  const table = await screen.findByRole("table");
  const rows = () => within(table).getAllByRole("row").slice(1);
  expect(rows()).toHaveLength(10);
  expect(within(rows()[0]).getByRole("link", { name: "Session 0" }).getAttribute("href")).toBe("/projects/p/sessions/s0");
  expect(rows()[0].textContent).toContain("main, with subagents");
  expect(within(table).getByRole("columnheader", { name: "Messages" }).textContent).toBe("48.2K messages"); // the total is not the name of the column
  fireEvent.click(screen.getByRole("button", { name: "4 more" }));
  expect(rows()).toHaveLength(14);
  expect(container.querySelectorAll(".frame.over")).toHaveLength(0);
  fireEvent.pointerEnter(rows()[12]);
  expect(container.querySelectorAll(".frame.over")).toHaveLength(1);
  fireEvent.pointerLeave(rows()[12]);
  fireEvent.pointerEnter(container.querySelectorAll(".building rect")[5]);
  expect(rows()[5].className).toContain("over");
  fireEvent.click(container.querySelectorAll(".building rect")[5]);
  expect(container.querySelector("output")!.textContent).toBe("/projects/p/sessions/s5");
});

it("resumes a session in the app, and only with Acting mode", async () => {
  const view = open();
  fireEvent.click(await screen.findByRole("button", { name: "Resume Session 3" }));
  expect(api.agentSpawn).toHaveBeenCalledWith({ bin: "claude", resume: { projectId: "p", sessionId: "s3" }, title: "Session 3" });
  view.unmount();
  settings.actingMode = false;
  open();
  await screen.findByRole("table");
  expect(screen.queryByRole("button", { name: /^Resume Session/ })).toBeNull();
});

it("keeps its words for an unknown project without sessions", async () => {
  vi.mocked(api.listProjects).mockResolvedValue([]);
  vi.mocked(api.listSessions).mockResolvedValue([]);
  open();
  expect(await screen.findByText(/Couldn't find project metadata for this id/)).toBeTruthy();
  expect(screen.getByText("No sessions recorded.")).toBeTruthy();
  expect(screen.getByText("0 sessions")).toBeTruthy();
});
