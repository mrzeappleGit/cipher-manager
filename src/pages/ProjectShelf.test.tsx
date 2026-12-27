import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import Projects from "./Projects";
import { setSettings, settingsReady } from "../lib/settings";

vi.mock("../components/Layout", () => ({ Page: ({ title, actions, children }: any) => <main><h1>{title}</h1>{actions}{children}</main> }));
vi.mock("../api", () => ({ dataMode: async () => "web", isTauri: () => false, isSnapshot: () => false, isWebServer: () => true, api: {
  loadAppState: vi.fn(async () => null), saveAppState: vi.fn(async () => {}),
  listProjects: vi.fn(async () => ["App", "Docs", "Sketch", "Video", "Draft", "Audio", "Notes", "Music"].map((name) => ({
    id: name, name, path: `C:/dev/${name}`, pathExists: true, models: [],
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 },
    sessionCount: 1, messageCount: 1, sizeBytes: 0, lastActivity: null,
  }))),
} }));
afterEach(cleanup);

async function renderShelf() {
  await settingsReady;
  setSettings({ projectGroups: {}, projectsLayout: "list" });
  render(<MemoryRouter><Projects /></MemoryRouter>);
  return within(await screen.findByRole("region", { name: "Projects at a glance" }));
}

it("moves from the focused project across shelf boundaries and follows the filtered results", async () => {
  const shelf = await renderShelf();
  const open = () => shelf.getByRole("link", { name: "Open project" }).getAttribute("href");
  expect(open()).toBe("/projects/App");
  const docs = shelf.getByRole("button", { name: /^Show Docs/ });
  docs.focus();
  fireEvent.keyDown(docs, { key: "ArrowRight" });
  await waitFor(() => expect(document.activeElement).toBe(shelf.getByRole("button", { name: /^Show Sketch/, pressed: true })));
  fireEvent.keyDown(document.activeElement!, { key: "End" });
  await waitFor(() => expect(document.activeElement).toBe(shelf.getByRole("button", { name: /^Show Music/, pressed: true })));
  expect(open()).toBe("/projects/Music");
  fireEvent.keyDown(document.activeElement!, { key: "Home" });
  await waitFor(() => expect(document.activeElement).toBe(shelf.getByRole("button", { name: /^Show App/, pressed: true })));
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Notes" } });
  await waitFor(() => expect(open()).toBe("/projects/Notes"));
  expect(shelf.queryByRole("button", { name: "Next project shelf" })).toBeNull();
  fireEvent.click(screen.getByTitle("Grid"));
  expect(screen.queryByRole("region", { name: "Projects at a glance" })).toBeNull();
  expect(screen.getByRole("link", { name: "Notes" }).getAttribute("href")).toBe("/projects/Notes");
});

it("pages through a phone shelf without hiding projects in the directory", async () => {
  const width = window.innerWidth;
  try {
    window.innerWidth = 360;
    const shelf = await renderShelf();
    expect(shelf.getAllByRole("button", { name: /^Show / })).toHaveLength(3);
    fireEvent.click(shelf.getByRole("button", { name: "Previous project shelf" }));
    expect(shelf.getByRole("button", { name: /^Show Notes/, pressed: true })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Docs" })).toBeTruthy();
    fireEvent.click(shelf.getByRole("button", { name: "Next project shelf" }));
    expect(shelf.getByRole("button", { name: /^Show App/, pressed: true })).toBeTruthy();
  } finally {
    window.innerWidth = width;
  }
});
