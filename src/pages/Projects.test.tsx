import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import Projects from "./Projects";
import { modelNames } from "./ProjectParts";
import { getSettings, setSettings, settingsReady } from "../lib/settings";

vi.mock("../components/Layout", () => ({ Page: ({ title, actions, children }: any) => <main><h1>{title}</h1>{actions}{children}</main> }));
vi.mock("../api", () => ({ dataMode: async () => "web", isTauri: () => false, isSnapshot: () => false, isWebServer: () => true, api: {
  loadAppState: vi.fn(async () => null), saveAppState: vi.fn(async () => {}),
  listProjects: vi.fn(async () => ["App", "Docs", "Other"].map((name) => ({
    id: name, name, path: `C:/dev/${name}`, pathExists: true, models: [],
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 },
    sessionCount: 1, messageCount: 1, sizeBytes: 0, lastActivity: null,
  }))),
} }));
afterEach(cleanup);

it("names each model once and leaves out Claude Code's own placeholder", () => {
  expect(modelNames(["<synthetic>", "claude-opus-4-8", "claude-opus-4-8", "claude-sonnet-4-5"], 1)).toBe("Opus 4.8");
  expect(modelNames(["<synthetic>"])).toBe("");
});

it("groups folders, persists assignments, filters by group and moves items in either layout", async () => {
  await settingsReady;
  setSettings({ projectGroups: {}, projectsLayout: "list" });
  const view = render(<MemoryRouter><Projects /></MemoryRouter>);
  fireEvent.click(await screen.findByText("Group items"));
  fireEvent.change(screen.getByLabelText("Group name"), { target: { value: " Product " } });
  fireEvent.click(screen.getByLabelText(/AppC:\/dev\/App/));
  fireEvent.click(screen.getByLabelText(/DocsC:\/dev\/Docs/));
  fireEvent.click(screen.getByText("Save group"));
  expect(getSettings().projectGroups).toEqual({ App: "Product", Docs: "Product" });
  expect(JSON.parse(localStorage.getItem("cipher-manager.settings")!).projectGroups).toEqual({ App: "Product", Docs: "Product" });
  const section = screen.getByText("Product", { selector: "summary" }).closest("details")!;
  expect(within(section).getByLabelText("Group for App")).toBeTruthy();
  expect(within(section).getByLabelText("Group for Docs")).toBeTruthy();
  const filter = screen.getByPlaceholderText(/Filter projects/);
  fireEvent.change(filter, { target: { value: "Product" } });
  expect(screen.queryByLabelText("Group for Other")).toBeNull();
  fireEvent.change(filter, { target: { value: "" } });
  fireEvent.click(screen.getByTitle("Grid"));
  fireEvent.change(screen.getByLabelText("Group for Other"), { target: { value: "Product" } });
  fireEvent.change(screen.getByLabelText("Group for App"), { target: { value: "" } });
  expect(getSettings().projectGroups).toEqual({ Docs: "Product", Other: "Product" });
  view.unmount();
  render(<MemoryRouter><Projects /></MemoryRouter>);
  expect((await screen.findByLabelText("Group for Docs") as HTMLSelectElement).value).toBe("Product");
});
