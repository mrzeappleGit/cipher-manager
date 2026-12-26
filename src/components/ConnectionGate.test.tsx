import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ConnectionGate, useConnection } from "./ConnectionGate";
import { checkConnection } from "../lib/connection";

function Workspace() {
  const mode = useConnection();
  return <><span>{mode}</span><input defaultValue="draft" /></>;
}

afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("keeps stores unmounted during a failed start, handles pairing, and preserves the workspace after a later outage", async () => {
  vi.stubEnv("MODE", "production");
  const healthy = () => new Response(JSON.stringify({ ok: true, application: "cipher-manager-serve", protocol: 1 }));
  const request = vi.fn().mockRejectedValueOnce(new Error("unreachable"))
    .mockResolvedValueOnce(new Response("unpaired", { status: 401 }))
    .mockResolvedValueOnce(healthy()).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(healthy());
  vi.stubGlobal("fetch", request);
  render(<ConnectionGate><Workspace /></ConnectionGate>);
  await screen.findByText(/^Can't reach your computer/);
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText(/no longer paired/);
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  const draft = await screen.findByRole("textbox");
  fireEvent.change(draft, { target: { value: "unsaved edit" } });
  await act(async () => { await checkConnection(true); });
  expect(screen.getByText("offline")).toBeTruthy();
  await act(async () => { window.dispatchEvent(new Event("online")); });
  await screen.findByText("web");
  expect(screen.getByDisplayValue("unsaved edit")).toBe(draft);
});
