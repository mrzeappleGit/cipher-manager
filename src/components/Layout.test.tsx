import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { closeField, useFieldOpen } from "../lib/field";
import { useWindowSize } from "../lib/frame";
import Layout, { Page } from "./Layout";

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
  closeField();
  Element.prototype.scrollIntoView = scroll;
  localStorage.removeItem("cipher-manager.theme");
  delete document.documentElement.dataset.theme;
  width(1024);
});

it("keeps the same page and draft when switching from the header or phone index", async () => {
  width(1440);
  await act(async () => {
    render(<MemoryRouter initialEntries={["/projects"]}><Layout><Page title="Draft"><input aria-label="Draft text" /></Page></Layout></MemoryRouter>);
  });
  const draft = screen.getByRole("textbox", { name: "Draft text" });
  fireEvent.change(draft, { target: { value: "Keep this note" } });
  fireEvent.click(screen.getByRole("button", { name: "Dark mode", pressed: false }));
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(screen.getByRole("button", { name: "Dark mode", pressed: true })).toBeTruthy();
  width(390);
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  fireEvent.click(screen.getByRole("switch", { name: "Dark mode", checked: true }));
  expect(document.documentElement.dataset.theme).toBe("light");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.getByDisplayValue("Keep this note")).toBe(draft);
  const pages = within(screen.getByRole("navigation", { name: "Pages of Projects" }));
  expect(pages.getByRole("link", { name: "Projects", current: "page" })).toBeTruthy();
});

it("puts all eight places and Ask Cipher in the journal header without a city or a second Today tab", async () => {
  function FieldState() {
    return useFieldOpen() ? <div role="dialog" aria-label="Ask Cipher" /> : null;
  }
  width(1440);
  await act(async () => {
    render(<MemoryRouter><Layout status={<span>Continuity paused</span>}><FieldState /></Layout></MemoryRouter>);
  });
  const header = within(screen.getByRole("banner"));
  const places = within(header.getByRole("navigation", { name: "Places" }));
  expect(places.getAllByRole("link")).toHaveLength(8);
  expect(places.getByRole("link", { name: "Today", current: "page" })).toBeTruthy();
  expect(places.getByRole("link", { name: "Calendar" }).getAttribute("href")).toBe("/deck");
  expect(header.getByText("Continuity paused")).toBeTruthy();
  expect(header.getByRole("link", { name: /Acting mode/ })).toBeTruthy();
  expect(screen.queryByRole("navigation", { name: "Pages of Today" })).toBeNull();
  fireEvent.click(header.getByRole("button", { name: /Ask Cipher/ }));
  expect(screen.getByRole("dialog", { name: "Ask Cipher" })).toBeTruthy();
});

it.each(["/deck", "/map"])("uses the same journal and actions for %s and Today", async (at) => {
  width(1440);
  await act(async () => {
    render(<MemoryRouter initialEntries={[at]}><Layout><Page title="Chapter" actions={<button>Page action</button>}>Content</Page></Layout></MemoryRouter>);
  });
  expect(screen.getByRole("heading", { name: "Chapter" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Page action" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Cipher home" })).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole("link", { name: "Today" })); });
  expect(screen.getByRole("link", { name: "Cipher home" })).toBeTruthy();
});

it.each([
  ["/daily", "Today", "Daily recaps"],
  ["/projects/p1/sessions/s1", "Projects", "Projects"],
  ["/bookmarks", "Notes", "Bookmarks"],
  ["/schedule", "Create", "Schedule maker"],
  ["/settings", "System", "Settings"],
])("marks the active chapter on %s, including nested pages", async (path, place, label) => {
  width(390);
  await show(path);
  const tabs = within(screen.getByRole("navigation", { name: `Pages of ${place}` }));
  const links = tabs.getAllByRole("link");
  const active = tabs.getByRole("link", { name: label });
  expect(links.filter((link) => link.hasAttribute("aria-current"))).toEqual([active]);
  for (const link of links) expect(link.querySelector(".chapter-label[aria-hidden=true]")).toBeTruthy();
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

it("keeps the navigation and the page in sync when moving between phone and desktop", async () => {
  function PageSize() {
    return <p>Page width {useWindowSize().width}</p>;
  }
  width(390);
  await act(async () => { render(<MemoryRouter><Layout><PageSize /></Layout></MemoryRouter>); });
  expect(screen.getByRole("button", { name: "More" })).toBeTruthy();
  width(1250);
  expect(screen.getByText("Page width 1250")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Cipher home" })).toBeTruthy();
  width(390);
  expect(screen.getByText("Page width 390")).toBeTruthy();
  expect(screen.getByRole("button", { name: "More" })).toBeTruthy();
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
