import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TerminalInput, type TerminalInputProps } from "./TerminalInput";

afterEach(cleanup);

function setup(over: Partial<TerminalInputProps> = {}) {
  const props: TerminalInputProps = {
    line: "", pending: false, paused: null, blocked: null,
    onLine: vi.fn(), onSubmit: vi.fn(), onRetry: vi.fn(), onResume: vi.fn(), onKey: vi.fn(), ...over,
  };
  render(<TerminalInput {...props} />);
  const input = screen.getByRole("textbox", { name: "Terminal line draft" }) as HTMLInputElement;
  const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
  const keys = within(screen.getByRole("group", { name: "Quick keys" })).getAllByRole("button") as HTMLButtonElement[];
  return { props, input, send, keys };
}

it("sends lines (including empty ones), edits through onLine and sends the six quick-key sequences unchanged", () => {
  const { props, input, send, keys } = setup();
  expect(document.activeElement).not.toBe(input);
  fireEvent.change(input, { target: { value: "ls" } });
  expect(props.onLine).toHaveBeenCalledWith("ls");
  fireEvent.click(send);
  fireEvent.submit(input.form!);
  expect(props.onSubmit).toHaveBeenCalledTimes(2);
  keys.forEach((k) => fireEvent.click(k));
  expect((props.onKey as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0])).toEqual(["\x1b", "\x03", "\t", "\x1b[A", "\x1b[B", "\r"]);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe(""); // there from the start, or its words are not read out
});

it("keeps a pending line visible read-only and blocks every write while waiting", () => {
  const { props, input, send, keys } = setup({ line: "make test", pending: true });
  expect(input.value).toBe("make test");
  expect(input.readOnly).toBe(true);
  expect(send.disabled).toBe(true);
  expect(keys.every((k) => k.disabled)).toBe(true);
  fireEvent.submit(input.form!);
  expect(props.onSubmit).not.toHaveBeenCalled();
  expect(screen.getByRole("status").textContent).toMatch(/waiting/i);
});

it.each(["exited", "offline", "acting"] as const)("is read-only when blocked (%s) and keeps the draft without repeating it", (blocked) => {
  const { props, input, send, keys } = setup({ line: "secret draft", blocked });
  expect(input.readOnly).toBe(true);
  expect(input.disabled).toBe(false);
  expect(input.value).toBe("secret draft");
  expect(send.disabled && keys.every((k) => k.disabled)).toBe(true);
  fireEvent.submit(input.form!);
  keys.forEach((k) => fireEvent.click(k));
  expect(props.onSubmit).not.toHaveBeenCalled();
  expect(props.onKey).not.toHaveBeenCalled();
  expect(screen.getByRole("status").textContent).not.toContain("secret draft");
});

it("pauses a line with retry and resume, allows editing but no submission or keys", () => {
  const { props, input, send, keys } = setup({ line: "rm -rf build", paused: "line" });
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toMatch(/last line arrived/i);
  expect(alert.textContent).toMatch(/check the terminal/i);
  expect(alert.textContent).toMatch(/nothing is sent again/i);
  expect(alert.textContent).toMatch(/dropped/i);
  expect(alert.textContent).not.toContain("rm -rf build");
  expect(input.readOnly).toBe(false);
  fireEvent.change(input, { target: { value: "rm -rf dist" } });
  expect(props.onLine).toHaveBeenCalledWith("rm -rf dist");
  expect(send.disabled && keys.every((k) => k.disabled)).toBe(true);
  fireEvent.submit(input.form!);
  expect(props.onSubmit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Resume typing" }));
  expect(props.onResume).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(input);
  fireEvent.click(screen.getByRole("button", { name: "Send the line again" }));
  expect(props.onRetry).toHaveBeenCalledOnce();
  expect(props.onSubmit).not.toHaveBeenCalled();
  expect(props.onKey).not.toHaveBeenCalled();
});

it("pauses keys with a distinct alert, resume only, and no retry", () => {
  const { props } = setup({ paused: "keys" });
  expect(screen.getByRole("alert").textContent).toMatch(/last keys arrived/i);
  expect(screen.queryByRole("button", { name: "Send the line again" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Resume typing" }));
  expect(props.onResume).toHaveBeenCalledOnce();
  expect(props.onRetry).not.toHaveBeenCalled();
});

it("refuses retry while paused and blocked", () => {
  const { input } = setup({ line: "x", paused: "line", blocked: "offline" });
  expect(input.readOnly).toBe(true);
  expect((screen.getByRole("button", { name: "Send the line again" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Resume typing" }) as HTMLButtonElement).disabled).toBe(true);
});
