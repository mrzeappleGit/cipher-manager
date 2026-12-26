import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { DataMode } from "../lib/connection";
import { ConnectionStatus, SearchHealth, type SearchSource } from "./SourceHealth";

afterEach(cleanup);

it.each<[DataMode, string]>([
  ["checking", "Checking the source…"],
  ["tauri", "Desktop"],
  ["web", "Local server"],
  ["snapshot", "Saved snapshot"],
  ["mock", "Sample data"],
])("keeps the %s source label with no second try", (mode, label) => {
  render(<ConnectionStatus mode={mode} onRetry={vi.fn()} />);
  expect(screen.getByRole("status")).toHaveTextContent(label);
  expect(screen.queryByRole("button")).toBeNull();
});

it("tells offline apart from pairing required, and both can be tried again from the keyboard", () => {
  const onRetry = vi.fn();
  const { rerender } = render(<ConnectionStatus mode="offline" onRetry={onRetry} />);
  expect(screen.getByRole("status")).toHaveTextContent("Offline");
  expect(screen.getByRole("status")).not.toHaveTextContent(/pair/i);
  const retry = screen.getByRole("button", { name: "Try again: connection" });

  // A check that runs by itself changes nothing.
  rerender(<ConnectionStatus mode="checking" onRetry={onRetry} />);
  expect(screen.getByRole("status")).toHaveTextContent("Offline");
  expect(retry).toBeEnabled();
  rerender(<ConnectionStatus mode="offline" onRetry={onRetry} />);

  retry.focus();
  fireEvent.click(retry);

  // While it checks the button stays, so the focus does too.
  rerender(<ConnectionStatus mode="checking" onRetry={onRetry} />);
  expect(screen.getByRole("status")).toHaveTextContent("Checking the source…");
  expect(retry).toHaveFocus();
  expect(retry).toHaveAttribute("aria-disabled", "true");

  rerender(<ConnectionStatus mode="auth" onRetry={onRetry} />);
  expect(screen.getByRole("status")).toHaveTextContent("Pairing required");
  expect(screen.getByRole("status")).not.toHaveTextContent("Offline");
  fireEvent.click(screen.getByRole("button", { name: "Try again: connection" }));
  expect(onRetry).toHaveBeenCalledTimes(2);

  rerender(<ConnectionStatus mode="web" onRetry={onRetry} />);
  expect(screen.queryByRole("button")).toBeNull();
});

const src = (id: string, state: SearchSource["state"], label = id) => ({ id, label, state });
function setup(sources: SearchSource[]) {
  const props = { sources, onRetry: vi.fn(), onRetryAll: vi.fn() };
  return { props, ...render(<SearchHealth {...props} />) };
}

it("renders no panel when there are no sources", () => {
  const { container } = setup([]);
  expect(container).toBeEmptyDOMElement();
});

it("says nothing on screen while everything is still searching", () => {
  setup([src("a", "loading", "Alpha"), src("b", "loading", "Beta")]);
  expect(screen.getByRole("status")).toHaveTextContent("2 still searching");
  expect(screen.queryByRole("list")).toBeNull();
});

it("retries one failed or timed-out source by id, and not missing or loading ones", () => {
  const { props } = setup([
    src("vault", "failed", "Vault notes"),
    src("asana", "missing", "Asana"),
    src("mail", "loading", "Gmail"),
  ]);
  const rows = screen.getAllByRole("listitem");
  expect(rows[0]).toHaveTextContent("Vault notes: couldn't search");
  expect(rows[1]).toHaveTextContent("Asana: not set up");
  expect(within(rows[1]).queryByRole("button")).toBeNull();
  expect(rows[2]).toHaveTextContent("Gmail: searching…");
  expect(within(rows[2]).queryByRole("button")).toBeNull();
  expect(screen.getByRole("region", { name: "Search sources" })).toHaveAttribute("aria-busy", "true");
  expect(screen.getByRole("status")).toHaveTextContent("1 source unavailable, 1 still searching, 1 not set up");
  // One failure: its own button is enough.
  expect(screen.queryByRole("button", { name: /^try all/i })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again: Vault notes" }));
  expect(props.onRetry).toHaveBeenCalledWith("vault");
});

it("offers all at once when more than one source needs a second try", () => {
  const { props } = setup([src("a", "failed", "Alpha"), src("b", "timeout", "Beta")]);
  expect(screen.getByText("Beta: timed out")).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("2 sources unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Try again: Beta" }));
  expect(props.onRetry).toHaveBeenCalledWith("b");
  fireEvent.click(screen.getByRole("button", { name: "Try all 2 again" }));
  expect(props.onRetryAll).toHaveBeenCalledOnce();
});

it("shows labels as plain text", () => {
  setup([src("x", "failed", "<img src=x onerror=alert(1)>")]);
  expect(document.querySelector("img")).toBeNull();
  expect(screen.getByText(/^<img src=x onerror=alert\(1\)>/)).toBeInTheDocument();
});
