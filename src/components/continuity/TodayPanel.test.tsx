import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { TodayPanel, type TodayItem } from "./TodayPanel";

const at = Date.UTC(2026, 11, 13, 9, 30);
const item = (n: number, over: Partial<TodayItem> = {}): TodayItem => ({
  id: `opaque-${n}`, kind: "priority", title: `Task ${n}`, project: "Synthetic project",
  reason: `Reason ${n}`, evidence: [{ label: "Saved handoff", text: `Evidence ${n}`, at: at - n }],
  links: [{ label: "Open session", to: `/projects/p/sessions/s${n}` }], ...over,
});
const many = (count: number, over: Partial<TodayItem> = {}) => Array.from({ length: count }, (_, i) => item(i + 1, over));

function Where() { return <p data-testid="where">{useLocation().pathname}</p>; }
function view(props: Partial<Parameters<typeof TodayPanel>[0]> = {}) {
  const spies = { onHide: vi.fn(), onRestore: vi.fn(), onRetry: vi.fn() };
  render(<MemoryRouter initialEntries={["/"]}>
    <Routes><Route path="*" element={<><TodayPanel priorities={[]} signals={[]} hiddenCount={0} {...spies} {...props} /><Where /></>} /></Routes>
  </MemoryRouter>);
  return spies;
}
const list = (name: string) => screen.getByRole("list", { name });
afterEach(cleanup);

it("shows headings and empty states with nothing to do", () => {
  view();
  expect(screen.getByRole("heading", { name: "Today's priorities" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Work signals" })).toBeTruthy();
  expect(screen.getByText(/Nothing urgent today/)).toBeTruthy();
  expect(screen.getByText(/No stalled, recurring or newly unblocked work/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Restore hidden/ })).toBeNull();
});

it("caps priorities at 5 and signals at 8, showing 3 of each until expanded", () => {
  view({ priorities: many(7), signals: many(10, { kind: "stalled" }) });
  expect(within(list("Today's priorities")).getAllByRole("listitem")).toHaveLength(3);
  expect(within(list("Work signals")).getAllByRole("listitem")).toHaveLength(3);
  const more = screen.getByRole("button", { name: "Show 2 more" });
  fireEvent.click(more);
  expect(more.getAttribute("aria-expanded")).toBe("true");
  expect(within(list("Today's priorities")).getAllByRole("listitem")).toHaveLength(5);
  fireEvent.click(screen.getByRole("button", { name: "Show 5 more" }));
  expect(within(list("Work signals")).getAllByRole("listitem")).toHaveLength(8);
  fireEvent.click(screen.getAllByRole("button", { name: "Show fewer" })[0]);
  expect(within(list("Today's priorities")).getAllByRole("listitem")).toHaveLength(3);
});

it("names every kind and shows the latest evidence date", () => {
  const kinds: TodayItem["kind"][] = ["stalled", "recurring", "solution", "unblocked"];
  view({ priorities: [item(1)], signals: kinds.map((kind, i) => item(i + 2, { kind })) });
  fireEvent.click(screen.getByRole("button", { name: "Show 1 more" }));
  // A priority is named by the list it stands in.
  for (const name of ["stalled work", "recurring problem", "past solution", "possibly unblocked"])
    expect(screen.getByText(name)).toBeTruthy();
  const first = within(list("Today's priorities")).getByRole("listitem");
  expect(first.querySelector("time")?.getAttribute("dateTime")).toBe(new Date(at - 1).toISOString());
});

it("reveals evidence and navigates links without launching work", () => {
  const spies = view({ priorities: [item(1, { caution: "Check the original first",
    evidence: [{ label: "Saved handoff", text: "Fixed export", at }, { label: "Bad clock", text: "Odd", at: NaN }] })] });
  expect(screen.getByText("Check the original first")).toBeTruthy();
  expect(screen.queryByText("Fixed export")).toBeNull();
  const toggle = screen.getByRole("button", { name: "Evidence (2)" });
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("Fixed export")).toBeTruthy();
  expect(screen.getByText("Odd")).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: /Open session/ }));
  expect(screen.getByTestId("where").textContent).toBe("/projects/p/sessions/s1");
  expect(spies.onHide).not.toHaveBeenCalled();
  expect(spies.onRetry).not.toHaveBeenCalled();
});

it("drops links that could leave the app", () => {
  view({ priorities: [item(1, { links: [{ label: "Ext", to: "https://example.com" }, { label: "Proto", to: "//example.com" },
    { label: "Path", to: "/x\\y" }, { label: "Fine", to: "/deck" }] })] });
  expect(screen.getAllByRole("link").map(a => a.textContent)).toEqual(["Fine"]);
});

it("hides an item for today, keeps focus in the panel, and restores", () => {
  const spies = view({ priorities: [item(1)], signals: [item(2, { kind: "recurring" })], hiddenCount: 2 });
  fireEvent.click(screen.getByRole("button", { name: "Hide for today: Task 2" }));
  expect(spies.onHide).toHaveBeenCalledWith("opaque-2");
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Today's priorities" }));
  const restore = screen.getByRole("button", { name: "Restore hidden (2)" });
  restore.focus();
  fireEvent.click(restore);
  expect(spies.onRestore).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Today's priorities" }));
});

it("reports private solution lookup state and retries", () => {
  view({ pending: true, notice: "Couldn’t check private notes." });
  expect(screen.getByRole("status").textContent).toMatch(/Checking your private notes/);
  expect(screen.queryByRole("button", { name: "Try again to look for past solutions" })).toBeNull();
  cleanup();
  const spies = view({ notice: "Couldn’t check private notes." });
  expect(screen.getByRole("status").textContent).toBe("Couldn’t check private notes.");
  fireEvent.click(screen.getByRole("button", { name: "Try again to look for past solutions" }));
  expect(spies.onRetry).toHaveBeenCalledOnce();
});
