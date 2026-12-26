import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { NibState, PanelData } from "../lib/scribe";
import type { ScribeActionState } from "../types";
import ScribeNib from "./ScribeNib";
import ScribePanel from "./ScribePanel";

const state = vi.hoisted(() => ({
  nib: { status: "issues", count: 1 } as NibState,
  panel: {
    gen: 1, exe: "notepad.exe", text: "teh", issues: [
      { offset: 0, length: 3, message: "Possible spelling mistake.", replacements: ["the"], kind: "spelling", ruleId: "SPELLING_RULE" },
    ],
  } as PanelData,
  hide: vi.fn(async () => {}),
  toggle: vi.fn(async () => {}),
  apply: vi.fn(async () => {}),
  move: vi.fn(async () => {}),
  reset: vi.fn(async () => {}),
  actions: { preview: null, canUndo: false, error: null } as ScribeActionState,
  accept: vi.fn(async () => {}), copy: vi.fn(async () => {}), cancel: vi.fn(async () => {}), undo: vi.fn(async () => {}),
  preference: vi.fn(), dismiss: vi.fn(async () => {}),
}));
vi.mock("../api", () => ({ isTauri: () => true, api: {
  loadAppState: vi.fn(async () => null), saveAppState: vi.fn(async () => {}),
  scribeHideTemporarily: state.hide, scribeTogglePanel: state.toggle, scribeApplyIssue: state.apply,
  scribeMoveNib: state.move, scribeResetNibPosition: state.reset,
  scribeAcceptRewrite: state.accept, scribeCopyRewrite: state.copy, scribeCancelRewrite: state.cancel, scribeUndo: state.undo, scribeDismissIssue: state.dismiss,
} }));
vi.mock("../lib/scribe", async (original) => ({
  ...await original<typeof import("../lib/scribe")>(),
  useNibState: () => state.nib,
  usePanelData: () => state.panel,
  useScribeActionState: () => state.actions,
  requestScribePreference: state.preference,
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); state.actions = { preview: null, canUndo: false, error: null }; });

it("offers remembered words, rule ignores and per-app checking levels", () => {
  render(<ScribePanel />);
  fireEvent.click(screen.getByRole("button", { name: "Add word: teh" }));
  expect(state.preference).toHaveBeenCalledWith({ kind: "dictionary", value: "teh" });
  expect(state.dismiss).toHaveBeenCalledWith(1, 0);
  fireEvent.click(screen.getByRole("button", { name: "Ignore rule: SPELLING_RULE" }));
  expect(state.preference).toHaveBeenCalledWith({ kind: "rule", value: "SPELLING_RULE" });
  fireEvent.change(screen.getByRole("combobox", { name: "Checking level for notepad.exe" }), { target: { value: "spelling" } });
  expect(state.preference).toHaveBeenCalledWith({ kind: "level", exe: "notepad.exe", level: "spelling" });
});

it("previews rewrites before applying, and offers copy, cancel and guarded undo", () => {
  state.actions = { preview: { id: 12, exe: "notepad.exe", original: "teh", rewritten: null, style: "formal" }, canUndo: true, error: null };
  const view = render(<ScribePanel />);
  expect(screen.getByText("teh")).toBeTruthy();
  for (const name of ["Apply rewrite", "Copy rewrite"]) expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
  state.actions = { ...state.actions, preview: { ...state.actions.preview!, rewritten: "the" }, error: "The field changed; preview was not applied." };
  view.rerender(<ScribePanel />);
  expect(screen.getByText("the")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("The field changed");
  fireEvent.click(screen.getByRole("button", { name: "Apply rewrite" }));
  fireEvent.click(screen.getByRole("button", { name: "Copy rewrite" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel rewrite" }));
  expect(state.accept).toHaveBeenCalledWith(12);
  expect(state.copy).toHaveBeenCalledWith(12);
  expect(state.cancel).toHaveBeenCalledWith(12);
  state.actions = { preview: null, canUndo: true, error: null };
  view.rerender(<ScribePanel />);
  fireEvent.click(screen.getByRole("button", { name: "Undo last Scribe change" }));
  expect(state.undo).toHaveBeenCalledOnce();
});

it("allows cancelling a rewrite while it is still generating", () => {
  state.actions = { preview: { id: 14, exe: "notepad.exe", original: "hello", rewritten: null, style: "formal" }, canUndo: false, error: null };
  render(<ScribePanel />);
  const cancel = screen.getByRole("button", { name: "Cancel rewrite" });
  expect((cancel as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(cancel);
  expect(state.cancel).toHaveBeenCalledExactlyOnceWith(14);
});

it("hides the nib temporarily on right-click without opening its panel", () => {
  render(<ScribeNib />);
  const nib = screen.getByRole("button");
  expect(nib.title).toContain("Right-click to hide for 15 minutes");
  fireEvent.contextMenu(nib);
  expect(state.hide).toHaveBeenCalledOnce();
  expect(state.toggle).not.toHaveBeenCalled();
});

it("Alt-drags the nib without opening the panel on mouse release", () => {
  render(<ScribeNib />);
  const nib = screen.getByRole("button");
  expect(nib.title).toContain("Alt-drag to move");
  expect(fireEvent.mouseDown(nib, { button: 0, altKey: true })).toBe(false);
  fireEvent.click(nib, { altKey: false, detail: 1 });
  expect(state.move).toHaveBeenCalledExactlyOnceWith();
  expect(state.toggle).not.toHaveBeenCalled();
  fireEvent.mouseDown(nib, { button: 0 });
  fireEvent.click(nib);
  expect(state.toggle).toHaveBeenCalledOnce();
});

it("opens normally after a drag whose native release click was swallowed", () => {
  render(<ScribeNib />);
  const nib = screen.getByRole("button");
  fireEvent.mouseDown(nib, { button: 0, altKey: true });
  fireEvent.mouseDown(nib, { button: 0 });
  fireEvent.click(nib);
  expect(state.toggle).toHaveBeenCalledOnce();
});

it("allows keyboard activation after a drag whose release click was swallowed", () => {
  render(<ScribeNib />);
  const nib = screen.getByRole("button");
  fireEvent.mouseDown(nib, { button: 0, altKey: true });
  fireEvent.click(nib, { detail: 0 });
  expect(state.toggle).toHaveBeenCalledOnce();
});

it("offers keyboard-accessible move and reset controls", () => {
  render(<ScribePanel />);
  const move = screen.getByRole("button", { name: "Move" });
  expect(move.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(move);
  expect(move.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText(/Alt-drag the indicator/)).toBeTruthy();
  for (const name of ["Move left", "Move up", "Move down", "Move right"]) {
    fireEvent.click(screen.getByRole("button", { name }));
  }
  expect(state.move.mock.calls).toEqual([[-10, 0], [0, -10], [0, 10], [10, 0]]);
  fireEvent.click(screen.getByRole("button", { name: "Reset position" }));
  expect(state.reset).toHaveBeenCalledOnce();
});

it("shows correction reasons and offers temporary hiding in the panel", () => {
  render(<ScribePanel />);
  expect(screen.getByText("Possible spelling mistake.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Hide 15 min" }));
  expect(state.hide).toHaveBeenCalledOnce();
});

it("surfaces a failed correction in an inline alert", async () => {
  state.apply.mockRejectedValueOnce(new Error("Couldn't edit this field"));
  render(<ScribePanel />);
  fireEvent.click(screen.getByRole("button", { name: /Correctness.*Spelling/ }));
  expect((await screen.findByRole("alert")).textContent).toContain("Couldn't edit this field");
});

it("keeps visible and delayed action errors associated with their session", async () => {
  state.apply.mockRejectedValueOnce(new Error("Old field failure"));
  const view = render(<ScribePanel />);
  fireEvent.click(screen.getByRole("button", { name: /Correctness.*Spelling/ }));
  expect((await screen.findByRole("alert")).textContent).toContain("Old field failure");
  state.panel = { ...state.panel, gen: 2 };
  view.rerender(<ScribePanel />);
  expect.soft(screen.queryByRole("alert")).toBeNull();

  let rejectOld!: (error: Error) => void;
  state.apply.mockImplementationOnce(() => new Promise<void>((_, reject) => { rejectOld = reject; }));
  fireEvent.click(screen.getByRole("button", { name: /Correctness.*Spelling/ }));
  state.panel = { ...state.panel, gen: 3 };
  view.rerender(<ScribePanel />);
  state.apply.mockRejectedValueOnce(new Error("Current field failure"));
  fireEvent.click(screen.getByRole("button", { name: /Correctness.*Spelling/ }));
  expect((await screen.findByRole("alert")).textContent).toContain("Current field failure");
  await act(async () => { rejectOld(new Error("Delayed old field failure")); });
  expect(screen.getByRole("alert").textContent).toContain("Current field failure");
});

it("only describes verified clean text as good writing", () => {
  state.panel = { gen: 2, exe: "notepad.exe", text: "", issues: [] };
  state.nib = { status: "idle", count: 0 };
  const view = render(<ScribePanel />);
  expect(screen.queryByText(/Your writing looks good/)).toBeNull();
  expect(screen.getByText("Waiting for a check")).toBeTruthy();
  state.nib = { status: "clean", count: 0 };
  view.rerender(<ScribePanel />);
  expect(screen.getByText(/Your writing looks good/)).toBeTruthy();
});
