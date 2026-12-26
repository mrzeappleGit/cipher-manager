import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { WorkQuestions, type WorkAnswer } from "./WorkQuestions";

const at = Date.UTC(2026, 11, 13, 9, 30);
const projects = [{ id: "opaque-p1", name: "Synthetic studio" }, { id: "opaque-p2", name: "Synthetic site" }];
const answer: WorkAnswer = {
  heading: "Where you left off",
  summary: "Two threads are open. **not bold**",
  notice: "One source is last known.",
  sections: [{
    title: "Open work",
    items: [{
      project: "Synthetic studio", text: "Finish the <b>render</b> pass", note: "Waiting on review",
      evidence: [
        { label: "Saved handoff", text: "Render on CPU", at, to: "/projects/p/sessions/s1", linkLabel: "Open session" },
        { label: "Duplicate link", text: "Same session", at: at - 1, to: "/projects/p/sessions/s1", linkLabel: "Open again" },
        { label: "External", text: "x", at: NaN, to: "https://example.com", linkLabel: "External" },
        { label: "Proto", text: "x", at, to: "//evil.example", linkLabel: "Proto" },
        { label: "Slash", text: "x", at, to: "/a\\b", linkLabel: "Backslash" },
        { label: "Script", text: "x", at, to: "javascript:alert(1)", linkLabel: "Script" },
        { label: "Inner", text: "x", at, to: "/x//evil.example", linkLabel: "Inner double" },
      ],
    }],
  }, { title: "Blockers", items: [] }],
};

type P = Parameters<typeof WorkQuestions>[0];
function Where() { return <p data-testid="where">{useLocation().pathname}</p>; }
const base = (over: Partial<P> = {}): P => ({ projects, project: "", onProject: vi.fn(), onAsk: vi.fn(), onClear: vi.fn(),
  question: "", answer: null, pending: false, error: "", ...over });
const tree = (p: P) => <MemoryRouter><Routes><Route path="*" element={<><WorkQuestions {...p} /><Where /></>} /></Routes></MemoryRouter>;
function view(over: Partial<P> = {}) {
  const props = base(over);
  const r = render(tree(props));
  return { ...props, rerender: (more: Partial<P>) => r.rerender(tree({ ...props, ...more })) };
}
const input = () => screen.getByLabelText("Work question") as HTMLInputElement;
const type = (v: string) => fireEvent.change(input(), { target: { value: v } });
const btn = (name: string | RegExp) => screen.getByRole("button", { name });
afterEach(cleanup);

it("says it is private, offers all projects and quick asks, and hides ids", () => {
  const p = view({ project: "opaque-p2" });
  expect(screen.getByText(/Private to this PC/).textContent).toMatch(/no chat provider.*past questions aren't stored/i);
  const scope = screen.getByLabelText("Scope") as HTMLSelectElement;
  expect(scope.value).toBe("opaque-p2");
  expect([...scope.options].map(o => o.text)).toEqual(["All projects", "Synthetic studio", "Synthetic site"]);
  fireEvent.change(scope, { target: { value: "" } });
  expect(p.onProject).toHaveBeenCalledWith("");
  expect(document.body.textContent).not.toContain("opaque-");
  for (const q of ["Give me a work brief", "What am I working on?", "Where did I leave off?", "What's blocking me?", "What should I do next?"])
    expect(btn(q)).toBeTruthy();
  expect(input().getAttribute("autocomplete")).toBe("off");
  expect(input().getAttribute("spellcheck")).toBe("false");
  expect(input().maxLength).toBe(512);
});

it("submits typed and quick questions, trimmed, and not while pending", () => {
  const p = view();
  expect((btn("Ask") as HTMLButtonElement).disabled).toBe(true);
  type("  Why CPU?  ");
  fireEvent.submit(input().form!);
  expect(p.onAsk).toHaveBeenLastCalledWith("Why CPU?");
  fireEvent.click(btn("What's blocking me?"));
  expect(p.onAsk).toHaveBeenLastCalledWith("What's blocking me?");
  p.rerender({ pending: true, question: "What's blocking me?" });
  expect(screen.getByRole("status").textContent).toMatch(/Answering privately/);
  type("Another");
  fireEvent.submit(input().form!);
  fireEvent.click(btn("Give me a work brief"));
  expect(p.onAsk).toHaveBeenCalledTimes(2);
});

it("keeps the draft in sync with the submitted question and refuses an answered repeat", () => {
  const p = view({ question: "Preloaded?" });
  expect(input().value).toBe("Preloaded?");
  fireEvent.submit(input().form!);
  expect(p.onAsk).toHaveBeenCalledWith("Preloaded?");
  type("half typed");
  p.rerender({ question: "Where did I leave off?", answer });
  expect(input().value).toBe("Where did I leave off?");
  expect((btn("Ask") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.submit(input().form!);
  fireEvent.click(btn("Where did I leave off?"));
  expect(p.onAsk).toHaveBeenCalledTimes(1);
  // Re-rendering with the same question must not clobber a new draft.
  type("next thing");
  p.rerender({ question: "Where did I leave off?", answer, pending: false });
  expect(input().value).toBe("next thing");
  fireEvent.keyDown(input(), { key: "Escape" });
  expect(input().value).toBe("");
});

it("renders the answer as plain text with sections, safe links and timestamped evidence", () => {
  view({ question: "Where did I leave off?", answer });
  const doc = screen.getByRole("article");
  expect(within(doc).getByRole("heading", { level: 2, name: "Where you left off" })).toBeTruthy();
  expect(within(doc).getByText("Finish the <b>render</b> pass")).toBeTruthy();
  expect(within(doc).getByText(/\*\*not bold\*\*/)).toBeTruthy();
  expect(doc.querySelector("b, strong")).toBeNull();
  expect(within(doc).getByText("One source is last known.")).toBeTruthy();
  expect(within(doc).getByText("Waiting on review")).toBeTruthy();
  expect(within(doc).getByText("Nothing found.")).toBeTruthy();
  const links = within(doc).getAllByRole("link");
  expect(links.map(l => l.textContent?.trim())).toEqual(["Open session"]);
  const toggle = btn("Evidence (7)");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const ev = document.getElementById(toggle.getAttribute("aria-controls")!)!;
  expect(within(ev).getByText("Render on CPU")).toBeTruthy();
  expect(ev.querySelectorAll("time")).toHaveLength(6); // the NaN timestamp is skipped, not thrown
  expect(ev.querySelector("time")!.getAttribute("datetime")).toBe(new Date(at).toISOString());
  fireEvent.click(links[0]);
  expect(screen.getByTestId("where").textContent).toBe("/projects/p/sessions/s1");
});

it("focuses a newly arrived answer heading", () => {
  const p = view({ question: "What am I working on?", pending: true });
  p.rerender({ question: "What am I working on?", answer });
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Where you left off" }));
});

it("shows errors with retry, and clears question, answer and unsent draft", () => {
  const p = view({ question: "Why?", error: "Local evidence unavailable." });
  expect(screen.getByRole("alert").textContent).toContain("Local evidence unavailable.");
  fireEvent.click(btn("Try again"));
  expect(p.onAsk).toHaveBeenCalledWith("Why?");
  fireEvent.click(btn("Clear question and answer"));
  expect(p.onClear).toHaveBeenCalledTimes(1);
  expect(input().value).toBe("");
  cleanup();
  const q = view();
  expect(screen.queryByRole("button", { name: "Clear question and answer" })).toBeNull();
  type("unsent");
  fireEvent.click(btn("Clear question and answer"));
  expect(input().value).toBe("");
  expect(q.onClear).toHaveBeenCalledTimes(1);
  expect(q.onAsk).not.toHaveBeenCalled();
});

it("drops the draft with its scope, repeats the question once another is typed, and keeps the focus", () => {
  const p = view({ question: "Why?", answer });
  expect(screen.queryByText("You asked: Why?")).toBeNull();
  type("half typed");
  expect(screen.getByText("You asked: Why?")).toBeTruthy();
  const scope = screen.getByLabelText("Scope");
  scope.focus();
  fireEvent.change(scope, { target: { value: "opaque-p1" } });
  p.rerender({ project: "opaque-p1" });
  expect(input().value).toBe("");
  expect(document.activeElement).toBe(scope);
  type("unsent");
  btn("Clear question and answer").focus();
  fireEvent.click(btn("Clear question and answer"));
  expect(document.activeElement).toBe(input());
});

it("marks what may be out of date apart from what the note says", () => {
  const item = { project: "Synthetic site", text: "Publish the page", note: "Marked as waiting. Last known. Check for changes.", evidence: [] };
  view({ question: "Why?", answer: { heading: "Open blockers", summary: "", sections: [{ title: "Open blockers", items: [item] }] } });
  expect(screen.getByText("Marked as waiting.")).toBeTruthy();
  expect(screen.getByText("Last known. Check for changes.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Evidence/ })).toBeNull();
  expect(screen.getAllByRole("heading")).toHaveLength(1);
});

it("names the one section of a brief, or nobody knows what was found", () => {
  const item = { project: "All projects", text: "Publish the page", evidence: [] };
  view({ question: "Why?", answer: { heading: "Your work brief", summary: "No open blockers recorded.", sections: [{ title: "Current work", items: [item] }] } });
  expect(screen.getByRole("heading", { name: "Current work" })).toBeTruthy();
  expect(screen.getByText("All projects", { selector: "span" })).toBeTruthy();
});

it("names the project of the whole answer once", () => {
  const items = ["One", "Two"].map(text => ({ project: "Synthetic site", text, evidence: [] }));
  view({ question: "Why?", answer: { heading: "Open blockers", summary: "Synthetic site: Nothing else.", sections: [{ title: "Open blockers", items }] } });
  expect(screen.getAllByText(/Synthetic site/, { ignore: "option" }).map(e => e.textContent)).toEqual(["Synthetic site: Nothing else."]);
});
