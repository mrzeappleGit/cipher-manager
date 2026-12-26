import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import Layout from "./Layout";

vi.mock("../api", () => ({
  isTauri: () => false, isSnapshot: () => false, isWebServer: () => false, dataMode: vi.fn(async () => "web"), snapshotGeneratedAt: () => null,
  api: { loadAppState: vi.fn(async () => null), saveAppState: vi.fn(async () => {}), getDeck: vi.fn(async () => null), getUsageStats: vi.fn(async () => null), listProjects: vi.fn(async () => []) },
}));
vi.mock("./Toaster", () => ({ Toaster: () => null }));
vi.mock("./Rundown", () => ({ Rundown: () => null }));
vi.mock("./JobsPanel", () => ({ JobsPanel: () => null }));
vi.mock("./VoicePill", () => ({ VoicePill: () => null }));

const width = (n: number) => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: n });
  fireEvent(window, new Event("resize"));
};
const show = async (at: string) => {
  await act(async () => { render(<MemoryRouter initialEntries={[at]}><Layout><p>the page</p></Layout></MemoryRouter>); });
};
const scroll = Element.prototype.scrollIntoView;
afterEach(() => {
  cleanup();
  Element.prototype.scrollIntoView = scroll;
  width(1024);
});

it("stays there when the page changes, also where a scroll answers with a promise", async () => {
  Element.prototype.scrollIntoView = () => Promise.resolve() as unknown as void;
  width(1440);
  await show("/projects");
  await act(async () => { fireEvent.click(screen.getByRole("link", { name: "Recall history" })); });
  expect(screen.getByRole("link", { name: "Recall history", current: "page" })).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole("link", { name: "Today" })); });
  expect(screen.getByText("the page")).toBeTruthy();
});

it("has every page under More on a phone, and Escape closes it", async () => {
  width(390);
  await show("/");
  expect(screen.queryByRole("link", { name: "Notes" })).toBeNull();
  const more = screen.getByRole("button", { name: "More" });
  fireEvent.click(more);
  expect(screen.getByRole("link", { name: "Cleanup" })).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("link", { name: "Cleanup" })).toBeNull();
  expect(document.activeElement).toBe(more);
});
