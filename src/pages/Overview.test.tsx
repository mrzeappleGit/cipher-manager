import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api";
import { setSettings, settingsReady } from "../lib/settings";
import Overview from "./Overview";

vi.mock("../components/Layout", () => ({ Page: ({ children }: any) => <main>{children}</main>, Hero: ({ children }: any) => children, AskField: () => null }));
vi.mock("../api", () => ({
  isTauri: () => true, isSnapshot: () => false, isWebServer: () => false, dataMode: vi.fn(async () => "tauri"),
  api: { loadAppState: vi.fn(async () => null), saveAppState: vi.fn(async () => {}), getDeck: vi.fn(), getUsageStats: vi.fn(async () => null), listProjects: vi.fn(async () => []) },
}));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const at = (hour: number, days = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};
/** The page keeps what it read, so every case needs a key of its own. */
async function show(source: string, live: boolean) {
  await settingsReady;
  setSettings({ asanaProject: source, hiddenTags: [] });
  vi.mocked(api.getDeck).mockResolvedValue({
    events: /unavailable/.test(source) ? [] : [{ title: "Standup", start: at(9), end: at(10), location: "Zoom", url: null, kind: "Video", who: null, description: null }],
    tasks: [{ id: "1", name: "Late task", due: at(9, -3), proj: "Events", assignee: null, section: null, tags: [], url: null, numSubtasks: 0, fields: [] }],
    source, live, eventsLive: /Calendar live/.test(source), tasksLive: /live tasks/.test(source), notes: [],
  } as any);
  render(<MemoryRouter><Overview /></MemoryRouter>);
}

it("never draws samples as your day, and says when a calendar that is set up gave nothing", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date().setHours(8, 0, 0, 0) });
  await show("Calendar sample · live tasks", true);
  expect(await screen.findByText("Connect your calendar to see your day here.")).toBeTruthy();
  expect(screen.getByText("Late task")).toBeTruthy();
  expect(screen.queryByText(/Standup/)).toBeNull();
  cleanup();
  await show("Calendar live · sample tasks", true);
  expect((await screen.findAllByText(/Standup/)).length).toBeGreaterThan(0);
  expect(screen.queryByText("Late task")).toBeNull();
  cleanup();
  await show("Calendar unavailable · sample tasks", false);
  expect(await screen.findByText(/Your calendar couldn't load/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try again to load the calendar" })).toBeTruthy();
});
