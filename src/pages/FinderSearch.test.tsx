import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import FinderSearch from "./FinderSearch";

const mock = vi.hoisted(() => ({
  desktop: false,
  settings: { notesDir: "", vaultDir: "", screenshotDir: "" },
  listen: vi.fn().mockResolvedValue(() => {}),
  api: {
    getDocuments: vi.fn(), getSkills: vi.fn(), search: vi.fn(),
    listScreenshots: vi.fn(), searchVault: vi.fn(),
  },
}));
vi.mock("../api", () => ({ api: mock.api, isTauri: () => mock.desktop }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mock.listen }));
vi.mock("../lib/settings", () => ({ getSettings: () => mock.settings, useSettings: () => mock.settings }));
vi.mock("../lib/recall", () => ({ notesRoot: () => mock.settings.notesDir }));

const { api } = mock;
const field = () => screen.getByRole("combobox", { name: "Search everything" });
const choose = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const debounce = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(180); }); };

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mock.desktop = false;
  mock.settings.notesDir = "";
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("shows skills while documents load and keeps them through failed and successful retries", async () => {
  let reject!: (error: Error) => void;
  api.getSkills.mockResolvedValue([{ id: "a", name: "Atlas export", description: "Example" }]);
  api.getDocuments.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }))
    .mockRejectedValueOnce(new Error("private detail"))
    .mockResolvedValue({ plans: [{ name: "Atlas plan", path: "/plans/a.md" }], memory: [] });
  render(<FinderSearch />);
  choose("Docs");
  type("Atlas");
  await debounce();
  expect(screen.getByText("Atlas export")).toBeInTheDocument();
  expect(screen.getByText("1 item, still searching Documents")).toBeInTheDocument();
  await act(async () => reject(new Error("private detail")));
  fireEvent.keyDown(field(), { key: "Tab" });
  expect(screen.getByRole("button", { name: "Try again: Documents" })).toHaveFocus();
  await act(async () => { choose("Try again: Documents"); });
  expect(field()).toHaveFocus();
  expect(screen.getByText("Atlas export")).toBeInTheDocument();
  expect(screen.queryByText(/private detail|No matches/)).toBeNull();
  await act(async () => { choose("Try again: Documents"); });
  expect(screen.getByText("Atlas plan")).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Search sources" })).toBeNull();
  expect(api.getDocuments).toHaveBeenCalledTimes(3);
  expect(api.getSkills).toHaveBeenCalledTimes(1);
});

it("distinguishes missing settings and unavailable desktop scopes from completed empty searches", async () => {
  api.searchVault.mockResolvedValue([]);
  const view = render(<FinderSearch />);
  choose("Notes");
  type("Atlas");
  await debounce();
  expect(screen.getByText("Notes: not set up")).toBeInTheDocument();
  expect(screen.queryByText("No matches")).toBeNull();
  expect(api.searchVault).not.toHaveBeenCalled();
  mock.settings.notesDir = "C:/example";
  view.rerender(<FinderSearch />);
  await debounce();
  expect(screen.getByText("No matches")).toBeInTheDocument();
  choose("Shots");
  await debounce();
  expect(screen.getByText(/Screenshots \(desktop only\)/)).toBeInTheDocument();
  expect(api.listScreenshots).not.toHaveBeenCalled();
});

it("clears stale results immediately and ignores an old retry after a query change", async () => {
  let finish!: (value: unknown) => void;
  api.getSkills.mockResolvedValueOnce([{ id: "a", name: "Atlas export", description: "Example" }])
    .mockResolvedValueOnce([]);
  api.getDocuments.mockRejectedValueOnce(new Error("private detail"))
    .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
    .mockResolvedValueOnce({ plans: [], memory: [] });
  render(<FinderSearch />);
  choose("Docs");
  type("Atlas");
  await debounce();
  choose("Try again: Documents");
  type("Another");
  expect(screen.queryByText("Atlas export")).toBeNull();
  expect(screen.queryByText("No matches")).toBeNull();
  await debounce();
  await act(async () => finish({ plans: [{ name: "Atlas plan", path: "/plans/a.md" }], memory: [] }));
  expect(screen.getByText("No matches")).toBeInTheDocument();
  expect(screen.queryByText("Atlas plan")).toBeNull();
});

it("uses the default screenshot folder and ignores late results after changing scope or resetting Finder", async () => {
  mock.desktop = true;
  let finishShots!: (value: unknown[]) => void;
  let finishSessions!: (value: unknown[]) => void;
  api.listScreenshots.mockImplementation(() => new Promise((resolve) => { finishShots = resolve; }));
  api.search.mockImplementation(() => new Promise((resolve) => { finishSessions = resolve; }));
  render(<FinderSearch />);
  choose("Shots");
  type("Atlas");
  await debounce();
  expect(api.listScreenshots).toHaveBeenCalledWith("");
  choose("Sessions");
  await debounce();
  await act(async () => finishShots([{ name: "Atlas.png", path: "C:/example/Atlas.png" }]));
  expect(screen.queryByText("Atlas.png")).toBeNull();
  expect(screen.queryByText("No matches")).toBeNull();
  expect(mock.listen).toHaveBeenCalledWith("search-window-shown", expect.any(Function));
  act(() => mock.listen.mock.calls[0][1]());
  await act(async () => finishSessions([{ sessionId: "a", sessionTitle: "Atlas session", projectName: "Demo" }]));
  type("Another");
  expect(screen.queryByText("Atlas session")).toBeNull();
  expect(screen.queryByText("No matches")).toBeNull();
});

it("keeps the chosen row while later results sort in above it, also from a pointer that rests there", async () => {
  let finish!: (value: unknown) => void;
  api.getSkills.mockResolvedValueOnce(["My Atlas export", "New Atlas import"].map((name) => ({ id: name, name, description: "" })));
  api.getDocuments.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  render(<FinderSearch />);
  choose("Docs");
  type("Atlas");
  await debounce();
  const row = (name: RegExp) => screen.getByRole("option", { name });
  fireEvent.keyDown(field(), { key: "ArrowDown" });
  expect(row(/New Atlas import/)).toHaveAttribute("aria-selected", "true");
  fireEvent.mouseMove(row(/My Atlas export/), { clientX: 9, clientY: 9 });
  expect(row(/My Atlas export/)).toHaveAttribute("aria-selected", "true");
  await act(async () => finish({ plans: [{ name: "Atlas", path: "/plans/atlas.md" }], memory: [] }));
  fireEvent.mouseMove(row(/plans/), { clientX: 9, clientY: 9 }); // the browser fires this when the rows move under it
  expect(row(/plans/).id).toBe("hit-0");
  expect(row(/My Atlas export/)).toHaveAttribute("aria-selected", "true");
  expect(field()).toHaveAttribute("aria-activedescendant", "hit-1");
});
