import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { KnowledgeHit } from "../../lib/continuity/client";
import { MemoryPanel, type MemoryCandidate, type MemoryWarning } from "./MemoryPanel";

const at = Date.UTC(2026, 11, 13, 9, 30);
const HASH = "f00dfacecafe1234deadbeef";
const candidate = (n: number, over: Partial<MemoryCandidate> = {}): MemoryCandidate => ({
  id: `${HASH}-c${n}`, kind: "decision", category: "Architecture", text: `Proposal ${n}`,
  evidence: `Seen in synthetic session ${n}`, sources: [{ id: `${HASH}-s${n}`, revision: 2 }], at, ...over,
});
const entry = (n: number, over: Partial<KnowledgeHit> = {}): KnowledgeHit => ({
  id: `${HASH}-e${n}`, kind: "preference", projectId: "p1", text: `Memory ${n}`, evidence: `Evidence ${n}`,
  sources: [], at, replaces: null, lastKnown: false, ...over,
});
type P = Parameters<typeof MemoryPanel>[0];
function view(props: Partial<P> = {}) {
  const spies = { onSave: vi.fn(), onDismiss: vi.fn(), onReplace: vi.fn(), onForget: vi.fn(), onAdd: vi.fn(), onLeave: vi.fn() };
  const base = { project: "Synthetic project", facts: [], candidates: [], entries: [], warnings: [], busy: false };
  const r = render(<MemoryPanel {...base} {...spies} {...props} />);
  return { ...spies, rerender: (next: Partial<P>) => r.rerender(<MemoryPanel {...base} {...spies} {...props} {...next} />) };
}
const btn = (name: string | RegExp) => screen.getByRole("button", { name });
const disabled = (name: string | RegExp) => (btn(name) as HTMLButtonElement).disabled;
const type = (label: string | RegExp, value: string, scope: HTMLElement = document.body) =>
  fireEvent.change(within(scope).getByLabelText(label), { target: { value } });
afterEach(cleanup);

it("shows empty states, the scope and the sharing slot", () => {
  const { rerender } = view({ children: <button>Share with agents</button> });
  for (const name of ["Suggested memories", "Confirmed memories", "Project facts"]) expect(screen.getByRole("heading", { name })).toBeTruthy();
  expect(screen.getByText(/No project facts yet/)).toBeTruthy();
  expect(screen.getByText(/Nothing waiting/)).toBeTruthy();
  expect(screen.getByText(/Nothing kept for Synthetic project yet/)).toBeTruthy();
  expect(btn("Share with agents")).toBeTruthy();
  rerender({ facts: null });
  expect(screen.getByText(/Select a project/)).toBeTruthy();
});

it("shows facts with source and time, bounded until expanded", () => {
  const facts = Array.from({ length: 6 }, (_, i) => ({ label: "Stack", text: `Fact ${i}`, at, source: "Claude Code" }));
  view({ facts });
  const list = screen.getByRole("list", { name: "Project facts" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(4);
  expect(within(list).getAllByText("Claude Code")).toHaveLength(4);
  expect(list.querySelector("time")?.getAttribute("dateTime")).toBe(new Date(at).toISOString());
  fireEvent.click(btn("Show 2 more"));
  expect(within(list).getAllByRole("listitem")).toHaveLength(6);
});

it("keeps the edit until a successful save refreshes the workspace", () => {
  const { onSave } = view({ candidates: [candidate(1)] });
  expect(screen.getByText("Architecture")).toBeTruthy();
  fireEvent.click(btn("Evidence (1)"));
  expect(screen.getByText("Seen in synthetic session 1")).toBeTruthy();
  fireEvent.click(btn("Edit Proposal 1"));
  type("Memory", "  Use SQLite for the cache  ");
  fireEvent.click(btn("Save memory"));
  expect(onSave).toHaveBeenCalledWith(candidate(1), "Use SQLite for the cache");
  expect((screen.getByLabelText("Memory") as HTMLTextAreaElement).value.trim()).toBe("Use SQLite for the cache");
});

it("keeps an edit that newer suggestions push out of the first four", () => {
  const four = [1, 2, 3, 4].map(n => candidate(n));
  const { rerender } = view({ candidates: four });
  btn("Edit Proposal 4").focus();
  fireEvent.click(btn("Edit Proposal 4"));
  type("Memory", "Half typed");
  rerender({ candidates: [candidate(6), candidate(5), ...four] });
  expect(screen.getByDisplayValue("Half typed")).toBeTruthy();
  expect(btn("Show 1 more")).toBeTruthy();
});

it("refuses blank or oversized proposal text", () => {
  view({ candidates: [candidate(1)] });
  fireEvent.click(btn("Edit Proposal 1"));
  type("Memory", "   ");
  expect(disabled("Save memory")).toBe(true);
  type("Memory", "x".repeat(2049));
  expect(disabled("Save memory")).toBe(true);
  expect(screen.getByText(/too long/)).toBeTruthy();
  type("Memory", "x".repeat(2048));
  expect(disabled("Save memory")).toBe(false);
});

it("dismisses explicitly and resets edits when the proposal changes", () => {
  const { onDismiss, rerender } = view({ candidates: [candidate(1)] });
  fireEvent.click(btn("Edit Proposal 1"));
  type("Memory", "Draft edit");
  rerender({ candidates: [candidate(1, { text: "Revised proposal", at: at + 1 })] });
  expect(screen.queryByDisplayValue("Draft edit")).toBeNull();
  expect(screen.getByText("Revised proposal")).toBeTruthy();
  fireEvent.click(btn("Not this: Revised proposal"));
  expect(onDismiss).toHaveBeenCalledWith(candidate(1, { text: "Revised proposal", at: at + 1 }));
});

it("disables every action while busy", () => {
  view({ busy: true, candidates: [candidate(1)], entries: [entry(1)] });
  for (const name of ["Save Proposal 1", "Edit Proposal 1", "Not this: Proposal 1", "Edit Memory 1", "Forget Memory 1"]) expect(disabled(name)).toBe(true);
});

it("shows kind, scope, warnings and conflict pairs without raw ids", () => {
  const warnings: MemoryWarning[] = [{ id: `${HASH}-e1`, otherId: `${HASH}-e2`, reason: "These disagree" },
    { id: `${HASH}-e2`, reason: "Not seen in 90 days" }];
  view({ entries: [entry(1), entry(2, { projectId: null, kind: "decision", lastKnown: true })], warnings });
  const items = within(screen.getByRole("list", { name: "Confirmed memories" })).getAllByRole("listitem");
  expect(within(items[0]).getByText("Preference")).toBeTruthy();
  expect(within(items[0]).getByText("for Synthetic project")).toBeTruthy();
  expect(within(items[0]).getByText(/Conflicts with “Memory 2”/)).toBeTruthy();
  expect(within(items[1]).getByText("for all projects")).toBeTruthy();
  expect(within(items[1]).getByText(/Source may be out of date/)).toBeTruthy();
  expect(within(items[1]).getByText(/Conflicts with “Memory 1”/)).toBeTruthy();
  expect(within(items[1]).getByText(/Not seen in 90 days/)).toBeTruthy();
  expect(document.body.textContent).not.toContain(HASH.slice(0, 8));
});

it("replaces only with new text, evidence and a confirmation", () => {
  const { onReplace } = view({ entries: [entry(1)] });
  fireEvent.click(btn("Edit Memory 1"));
  expect(disabled("Review replacement")).toBe(true);
  type("Replacement", " Memory 1, revised ");
  expect(disabled("Review replacement")).toBe(true);
  type(/evidence/, " User said so ");
  fireEvent.click(btn("Review replacement"));
  expect(onReplace).not.toHaveBeenCalled();
  expect(screen.getByText(/old version is kept as history/i)).toBeTruthy();
  fireEvent.click(btn("Confirm replacement"));
  expect(onReplace).toHaveBeenCalledWith(entry(1), "Memory 1, revised", "User said so");
  expect(btn("Back")).toBeTruthy();
});

it("forgets only after a permanent-erase confirmation", () => {
  const { onForget } = view({ entries: [entry(1)] });
  fireEvent.click(btn("Forget Memory 1"));
  expect(screen.getByText(/Permanently erase this memory and every replacement/)).toBeTruthy();
  fireEvent.click(btn("Cancel"));
  expect(onForget).not.toHaveBeenCalled();
  fireEvent.click(btn("Forget Memory 1"));
  fireEvent.click(btn("Erase permanently"));
  expect(onForget).toHaveBeenCalledWith(entry(1));
});

it("adds a confirmed memory without discarding the draft until saved", () => {
  const { onAdd } = view();
  fireEvent.click(btn("Add a memory"));
  expect(screen.getByText("Saved as confirmed to Synthetic project.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Type"), { target: { value: "solution" } });
  type("Memory", " Restart the relay ");
  expect(disabled("Save confirmed memory")).toBe(true);
  type("Evidence", "x".repeat(513));
  expect(disabled("Save confirmed memory")).toBe(true);
  type("Evidence", " Fixed it twice ");
  fireEvent.click(btn("Save confirmed memory"));
  expect(onAdd).toHaveBeenCalledWith("solution", "Restart the relay", "Fixed it twice");
  expect((screen.getByLabelText("Memory") as HTMLTextAreaElement).value.trim()).toBe("Restart the relay");
});

it("takes the focus along with every step and shows an error at its own memory", () => {
  view({ candidates: [candidate(1)], entries: [entry(1), entry(2)], error: { id: `${HASH}-e2`, text: "Couldn't update" } });
  fireEvent.click(btn("Edit Proposal 1"));
  expect(document.activeElement).toBe(screen.getByLabelText("Memory"));
  fireEvent.click(btn("Cancel"));
  expect(document.activeElement).toBe(btn("Edit Proposal 1"));
  btn("Forget Memory 1").focus(); // as a press does in a browser
  fireEvent.click(btn("Forget Memory 1"));
  expect(document.activeElement).toBe(screen.getByRole("group", { name: "Confirm forget" }));
  fireEvent.click(btn("Cancel"));
  expect(document.activeElement).toBe(btn("Forget Memory 1"));
  fireEvent.click(btn("Edit Memory 1"));
  type("Replacement", "Memory 1, revised");
  type(/evidence/, "User said so");
  fireEvent.click(btn("Review replacement"));
  fireEvent.click(btn("Back"));
  expect(document.activeElement).toBe(btn("Review replacement"));
  const items = within(screen.getByRole("list", { name: "Confirmed memories" })).getAllByRole("listitem");
  expect(within(items[1]).getByRole("alert").textContent).toContain("Couldn't update");
});

it("folds a very long memory, never a short one", () => {
  view({ entries: [entry(1), entry(2, { text: "word ".repeat(400) })] });
  const long = btn("Show all");
  expect(long.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(long);
  expect(btn("Show less").getAttribute("aria-expanded")).toBe("true");
});

it("says that recent work could not be read where the suggestions stand", () => {
  const onReread = vi.fn();
  view({ onReread });
  expect(screen.queryByText(/Nothing waiting/)).toBeNull();
  expect(screen.getByRole("alert").textContent).toMatch(/Couldn't read recent activity/);
  fireEvent.click(btn("Try again"));
  expect(onReread).toHaveBeenCalledOnce();
});
