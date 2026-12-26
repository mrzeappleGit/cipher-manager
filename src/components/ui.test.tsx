// RTL smoke test — proves the component test harness works end to end.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Button, EmptyState, ErrorState, Modal, PathLine, TryAgain } from "./ui";

afterEach(cleanup);

it("keeps the last folder of a path whole", () => {
  const parts = (path: string) => [...render(<PathLine path={path} />).container.querySelectorAll("span > span")].map((s) => s.textContent);
  expect(parts("G:\\art\\logo")).toEqual(["G:\\art\\", "logo"]);
  expect(parts("/home/art/logo/")).toEqual(["/home/art/", "logo/"]);
  expect(parts("Google Calendar")).toEqual(["", "Google Calendar"]);
});

it("keeps the focus in its group when Try again takes the message away", () => {
  const group = (failed: boolean) => <section aria-label="Tasks">{failed ? <ErrorState message="Couldn't load." onRetry={() => rerender(group(false))} /> : <button>Add a task</button>}</section>;
  const { rerender } = render(group(true));
  screen.getByText("Try again").focus();
  fireEvent.click(screen.getByText("Try again"));
  const section = screen.getByRole("region", { name: "Tasks" });
  expect(document.activeElement).toBe(section);
  screen.getByText("Add a task").focus();
  expect(section.hasAttribute("tabindex")).toBe(false);
});

it("moves the focus to the page when Try again stands outside it", () => {
  const app = (failed: boolean) => <>{failed && <TryAgain onRetry={() => rerender(app(false))} />}<main /></>;
  const { rerender } = render(app(true));
  fireEvent.click(screen.getByText("Try again"));
  expect(document.activeElement).toBe(screen.getByRole("main"));
});

it("asks before a dialog throws away what you typed", () => {
  const close = vi.fn(), run = vi.fn();
  const dialog = (unsaved: boolean) => <Modal open title="Run a prompt" unsaved={unsaved} onClose={close} actions={<button onClick={run}>Run</button>}><input aria-label="Prompt" /></Modal>;
  const { rerender } = render(dialog(true));
  const field = screen.getByLabelText("Prompt");
  const escape = () => fireEvent.keyDown(field, { key: "Escape" });
  escape();
  screen.getByText("Discard your changes?");
  fireEvent.input(field, { target: { value: "and more" } });
  screen.getByText("Run");
  field.focus();
  escape();
  screen.getByText("Keep editing").focus();
  fireEvent.click(screen.getByText("Keep editing"), { detail: 1 });
  expect(document.activeElement).toBe(field);
  fireEvent.click(screen.getByText("Run"), { detail: 2 }); // the rest of a double click
  expect(run).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  escape();
  rerender(dialog(false));
  rerender(dialog(true));
  expect(screen.queryByText("Discard your changes?")).toBeNull();
  escape();
  fireEvent.click(screen.getByText("Discard"));
  expect(close).toHaveBeenCalledTimes(1);
  rerender(dialog(false));
  escape();
  expect(close).toHaveBeenCalledTimes(2);
});

it("keeps the focus on a button that switches itself off while it works", () => {
  const run = vi.fn();
  const { rerender } = render(<Button onClick={run}>Summarize</Button>);
  const button = screen.getByRole("button");
  button.focus();
  rerender(<Button disabled onClick={run}>Summarizing…</Button>);
  expect(document.activeElement).toBe(button);
  expect(button.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(button);
  expect(run).not.toHaveBeenCalled();
  rerender(<Button onClick={run}>Summarize</Button>);
  fireEvent.click(button);
  expect(run).toHaveBeenCalledOnce();
});

it("empties a search field before Escape closes its dialog", () => {
  const close = vi.fn();
  render(<Modal open title="Home entities" onClose={close}><input type="search" defaultValue="fan" /></Modal>);
  const field = screen.getByRole("searchbox");
  fireEvent.keyDown(field, { key: "Escape" });
  expect(close).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: "" } });
  fireEvent.keyDown(field, { key: "Escape" });
  expect(close).toHaveBeenCalledOnce();
});

describe("EmptyState", () => {
  it("renders title and hint", () => {
    render(<EmptyState title="Nothing here" hint="Try again later." />);
    expect(screen.getByText("Nothing here")).toBeDefined();
    expect(screen.getByText("Try again later.")).toBeDefined();
  });
});
