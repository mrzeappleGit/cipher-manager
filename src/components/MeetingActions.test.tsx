import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MeetingActions, OutstandingActions, type ActionRow, type FollowUpRow } from "./MeetingActions";

afterEach(cleanup);

const rows: ActionRow[] = [
  { id: "a1", text: "Send the draft", mine: true, state: "new" },
  { id: "a2", text: "Book the room", mine: true, state: "open" },
  { id: "a3", text: "Write recap", mine: true, state: "done" },
  { id: "a4", text: "Ping vendor", mine: true, state: "removed" },
  { id: "o1", text: "Fix the slides", mine: false, state: "new" },
  { id: "o2", text: "Share budget", mine: false, state: "open" },
];

function renderActions(over: Partial<Parameters<typeof MeetingActions>[0]> = {}) {
  const onAdd = vi.fn();
  const onToggle = vi.fn();
  const view = render(<MeetingActions rows={rows} busy={false} onAdd={onAdd} onToggle={onToggle} {...over} />);
  return { onAdd, onToggle, view };
}

describe("MeetingActions", () => {
  it("defaults to my tasks with a count for others, and toggles to all", () => {
    renderActions();
    expect(screen.getByText("Tasks for me")).toBeDefined();
    expect(screen.queryByText("Fix the slides")).toBeNull();
    const toggle = screen.getByRole("button", { name: "Show 2 for others" });
    fireEvent.click(toggle);
    expect(screen.getByText("All tasks")).toBeDefined();
    expect(screen.getByText("Fix the slides")).toBeDefined();
    expect(screen.getByRole("button", { name: "Only mine" })).toBeDefined();
  });

  it("bulk-adds only visible new rows", () => {
    const { onAdd } = renderActions();
    fireEvent.click(screen.getByRole("button", { name: "Add 1 to my list" }));
    expect(onAdd).toHaveBeenLastCalledWith(["a1"]);
    fireEvent.click(screen.getByRole("button", { name: /for others/ }));
    fireEvent.click(screen.getByRole("button", { name: "Add 2 to my list" }));
    expect(onAdd).toHaveBeenLastCalledWith(["a1", "o1"]);
  });

  it("hides bulk add when nothing visible is new", () => {
    renderActions({ rows: rows.filter((r) => r.state !== "new") });
    expect(screen.queryByRole("button", { name: /^Add \d+ to my list/ })).toBeNull();
  });

  it("adds one new row, re-adds a removed row, and toggles tracked rows", () => {
    const { onAdd, onToggle } = renderActions();
    fireEvent.click(screen.getByRole("button", { name: "Add to my list: Send the draft" }));
    expect(onAdd).toHaveBeenLastCalledWith(["a1"]);
    fireEvent.click(screen.getByRole("button", { name: "Add again to my list: Ping vendor" }));
    expect(onAdd).toHaveBeenLastCalledWith(["a4"]);

    const open = screen.getByRole<HTMLInputElement>("checkbox", { name: "Complete: Book the room" });
    expect(open.checked).toBe(false);
    fireEvent.click(open);
    expect(onToggle).toHaveBeenLastCalledWith("a2");
    const done = screen.getByRole<HTMLInputElement>("checkbox", { name: "Reopen: Write recap" });
    expect(done.checked).toBe(true);
    fireEvent.click(done);
    expect(onToggle).toHaveBeenLastCalledWith("a3");
    expect(screen.getByText("on my list")).toBeDefined();
    expect(screen.getByText("done")).toBeDefined();
  });

  it("keeps the focus on the row when Add becomes the check box", () => {
    const { view } = renderActions();
    fireEvent.click(screen.getByRole("button", { name: "Add to my list: Send the draft" }));
    view.rerender(<MeetingActions rows={rows.map((r) => (r.id === "a1" ? { ...r, state: "open" } : r))} busy={false} onAdd={vi.fn()} onToggle={vi.fn()} />);
    expect(document.activeElement).toBe(screen.getByRole("checkbox", { name: "Complete: Send the draft" }));
  });

  it("says whose a task is once the others are shown", () => {
    renderActions({ rows: [...rows, { id: "o3", text: "Call the venue", who: "Rob", mine: false, state: "open" }] });
    fireEvent.click(screen.getByRole("button", { name: "Show 3 for others" }));
    expect(screen.getByText("Rob, on my list")).toBeDefined();
  });

  it("names the others on a shared task of mine, and says what the note has ticked", () => {
    renderActions({ rows: [
      { id: "s1", text: "Send the dates", who: "Robin and Jess", shared: true, mine: true, state: "new" },
      { id: "s2", text: "Book the hall", who: "Robin", ticked: true, mine: true, state: "open" },
    ] });
    expect(screen.getByText("Robin and Jess")).toBeDefined();
    expect(screen.getByText("on my list, ticked off in the note")).toBeDefined();
  });

  it("keeps the focus in the group when Add all goes away", () => {
    renderActions();
    fireEvent.click(screen.getByRole("button", { name: "Add 1 to my list" }));
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "Meeting action items" }));
  });

  it("disables every mutation while busy but keeps the view toggle", () => {
    const { onAdd, onToggle } = renderActions({ busy: true });
    const buttons = screen.getAllByRole("button").concat(screen.getAllByRole("checkbox"));
    for (const b of buttons) {
      const isToggle = /for others/.test(b.textContent ?? "");
      expect((b as HTMLButtonElement).disabled).toBe(!isToggle);
      fireEvent.click(b);
    }
    expect(onAdd).not.toHaveBeenCalled();
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("shows an empty message when nothing is mine, and nothing at all for no rows", () => {
    renderActions({ rows: rows.filter((r) => !r.mine) });
    expect(screen.getByText("Nothing for you in this meeting.")).toBeDefined();
    cleanup();
    const { view } = renderActions({ rows: [] });
    expect(view.container.innerHTML).toBe("");
  });

  it("never renders ids", () => {
    const { view } = renderActions({ rows: [{ id: "secret-id-123", text: "Task", mine: true, state: "new" }] });
    expect(view.container.innerHTML).not.toContain("secret-id-123");
  });
});

const follow = (n: number, over: Partial<FollowUpRow> = {}): FollowUpRow[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `vault/meetings/f${i}.md#${i}`,
    text: `Follow ${i}`,
    meeting: `Standup ${i}`,
    date: "2026-12-01",
    tracked: i % 2 === 0,
    ...over,
  }));

function renderOutstanding(list: FollowUpRow[], busy = false) {
  const onOpen = vi.fn();
  const onComplete = vi.fn();
  const onAdd = vi.fn();
  const view = render(
    <OutstandingActions rows={list} busy={busy} onOpen={onOpen} onComplete={onComplete} onAdd={onAdd} />,
  );
  return { onOpen, onComplete, onAdd, view };
}

describe("OutstandingActions", () => {
  it("renders null for no rows", () => {
    expect(renderOutstanding([]).view.container.innerHTML).toBe("");
  });

  it("shows the first 4 and expands/collapses the rest", () => {
    renderOutstanding(follow(6));
    expect(screen.getByRole("region", { name: /Outstanding follow-ups/ })).toBeDefined();
    expect(screen.queryByText("Follow 4")).toBeNull();
    const more = screen.getByRole("button", { name: "Show 2 more" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(more);
    expect(screen.getByText("Follow 5")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(screen.queryByText("Follow 5")).toBeNull();
  });

  it("has no expander at 4 rows or fewer", () => {
    renderOutstanding(follow(4));
    expect(screen.queryByRole("button", { name: /more/ })).toBeNull();
  });

  it("opens the source, completes tracked rows and adds untracked ones", () => {
    const list = follow(2);
    const { onOpen, onComplete, onAdd } = renderOutstanding(list);
    fireEvent.click(screen.getByRole("button", { name: /^Open meeting note: Standup 1/ }));
    expect(onOpen).toHaveBeenLastCalledWith(list[1].id);
    fireEvent.click(screen.getByRole("checkbox", { name: "Complete: Follow 0" }));
    expect(onComplete).toHaveBeenLastCalledWith(list[0].id);
    fireEvent.click(screen.getByRole("button", { name: "Add to my list: Follow 1" }));
    expect(onAdd).toHaveBeenLastCalledWith(list[1].id);
    expect(screen.queryByRole("button", { name: "Add to my list: Follow 0" })).toBeNull();
    const rows = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(rows).toEqual([expect.stringContaining("on my list, from Standup 0"), expect.not.stringContaining("on my list")]);
  });

  it("formats date-only strings as the local calendar day and tolerates null dates", () => {
    const { view } = renderOutstanding([...follow(1), ...follow(1, { id: "x", text: "No date", date: null })]);
    const time = view.container.querySelector("time");
    expect(time?.getAttribute("dateTime")).toBe("2026-12-01");
    expect(time?.textContent).toContain("Dec 1");
    expect(view.container.querySelectorAll("time").length).toBe(1);
  });

  it("busy disables complete/add but not opening the source; ids never shown", () => {
    const { onComplete, onAdd, onOpen, view } = renderOutstanding(follow(2), true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Complete: Follow 0" }));
    fireEvent.click(screen.getByRole("button", { name: "Add to my list: Follow 1" }));
    fireEvent.click(screen.getByRole("button", { name: /^Open meeting note: Standup 0/ }));
    expect(onComplete).not.toHaveBeenCalled();
    expect(onAdd).not.toHaveBeenCalled();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(view.container.innerHTML).not.toContain("vault/meetings");
  });
});
