import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api";
import { openPatchrook, patchrookOrigin } from "./patchrook";
import { notify } from "./toast";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const origin = "https://review.example.ts.net:8443";
const desktop = () => vi.stubGlobal("__TAURI_INTERNALS__", {});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.mocked(invoke).mockReset();
});

it("accepts a literal HTTPS Tailscale root and canonicalizes the host", () => {
  expect(patchrookOrigin(origin)).toBe(origin);
  expect(patchrookOrigin(origin.toUpperCase() + "/")).toBe(origin);
});

it("rejects ambiguous hosts, credentials, other ports and normalized paths before opening links", () => {
  desktop();
  vi.spyOn(notify, "error").mockImplementation(() => {});
  for (const url of [
    "", "http://a.ts.net:8443", "https://ts.net:8443", "https://a.ts.net.evil.test:8443",
    "https://a.ts.net", "https://a.ts.net:443", "https://a.ts.net:08443",
    "https://a..ts.net:8443", "https://-a.ts.net:8443", "https://a-.ts.net:8443",
    "https://a%2ets.net:8443", "https://a_b.ts.net:8443", "https://user:pass@a.ts.net:8443",
    "https://@a.ts.net:8443", "https://" + "a".repeat(64) + ".ts.net:8443",
    ...["?", "#", "/?q", "/#fragment", "//", "/a/..", "/%2e", "\\", "\n"].map(s => origin + s),
  ]) {
    expect(patchrookOrigin(url)).toBeNull();
    openPatchrook(url);
  }
  for (const id of [0, -1, 1.2, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "37" as unknown as number]) {
    openPatchrook(origin, id);
  }
  expect(invoke).not.toHaveBeenCalled();
});

it.each(["mock", "web", "snapshot", "snapshot in Tauri"])("never probes the server or calls IPC in %s mode", async mode => {
  if (mode.includes("snapshot")) vi.stubGlobal("__CIPHER_SNAPSHOT__", { patchrook: { login: "ignored" } });
  if (mode.includes("Tauri")) desktop();
  const fetch = vi.fn(async () => Response.json({ ok: mode === "web" }));
  vi.stubGlobal("fetch", fetch);
  await expect(api.patchrookSummary(origin)).rejects.toThrow(/desktop/);
  await expect(api.patchrookDashboardUrl()).rejects.toThrow(/desktop/);
  await expect(api.patchrookDashboardUrl(origin)).rejects.toThrow(/desktop/);
  openPatchrook(origin);
  openPatchrook(origin, 17);
  expect(fetch).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});

it("dispatches only to the dedicated desktop command with the configured address", async () => {
  desktop();
  vi.mocked(invoke).mockResolvedValueOnce({ version: 1 });
  await expect(api.patchrookSummary(origin)).resolves.toEqual({ version: 1 });
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("patchrook_summary", { dashboardUrl: origin });
});

it("does not repeat private browser failure details in a toast", async () => {
  desktop();
  const error = vi.spyOn(notify, "error").mockImplementation(() => {});
  vi.mocked(invoke).mockRejectedValueOnce(new Error(origin));
  openPatchrook(origin, 75);
  await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
  expect(invoke).toHaveBeenCalledWith("open_url", { url: origin + "/#/reviews/75" });
  expect(error.mock.calls[0][0]).not.toContain(origin);
});
