import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, isSnapshot, isTauri } from "../api";
import { formatDateTime } from "../lib/format";
import type { PatchrookSummary } from "../lib/patchrook";
import { usePatchrookUrl } from "../lib/settings";
import Patchrook from "./Patchrook";

vi.mock("../components/Layout", () => ({
  Page: ({ title, actions, children }: any) => <main><h1>{title}</h1>{actions}{children}</main>,
}));
vi.mock("../lib/settings", () => ({ usePatchrookUrl: vi.fn() }));
vi.mock("../api", () => ({
  isTauri: vi.fn(), isSnapshot: vi.fn(),
  api: { patchrookSummary: vi.fn(), openUrl: vi.fn() },
}));

const origin = "https://reviews.example.ts.net:8443";
const summary: PatchrookSummary = {
  version: 1, login: "octo", status: "running", last_scan: 1_700_000_000,
  enabled_repositories: 3, repositories: 5, open_prs: 12,
  reviews_30d: 23, findings_30d: 6, calls_today: 18, daily_limit: 60, provider: "both",
  recent: [
    { id: 130, repo: "octo/app", number: 42, head: "1234567", title: "Fix navigation", timestamp: 1_699_999_000, status: "done", findings: 1 },
    { id: 131, repo: "octo/site", number: 10, head: "3456789", title: "Add shortcuts", timestamp: 1_699_998_000, status: "pending", findings: 0 },
  ],
};
const read = vi.mocked(api.patchrookSummary);
const url = vi.mocked(usePatchrookUrl);
const page = <StrictMode><MemoryRouter><Patchrook /></MemoryRouter></StrictMode>;
const dashboard = () => screen.getByRole("button", { name: "Open Patchrook dashboard" });
const refresh = () => screen.getByRole("button", { name: "Refresh" });

beforeEach(() => {
  vi.mocked(isTauri).mockReturnValue(true);
  vi.mocked(isSnapshot).mockReturnValue(false);
  vi.mocked(api.openUrl).mockResolvedValue(undefined);
  url.mockReturnValue(origin + "/");
  read.mockResolvedValue(summary);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it.each([[false, false], [false, true], [true, true]])("skips even local configuration outside live desktop (tauri %s, snapshot %s)", (desktop, snapshot) => {
  vi.mocked(isTauri).mockReturnValue(desktop);
  vi.mocked(isSnapshot).mockReturnValue(snapshot);
  render(page);
  expect(screen.getByText(/desktop app/)).toBeTruthy();
  expect(url).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(screen.queryByRole("button")).toBeNull();
});

it.each(["", "https://reviews.example.ts.net:8443/wrong"])("only offers connection settings for a blank or invalid URL", (raw) => {
  url.mockReturnValue(raw);
  render(page);
  expect(screen.getByRole("link", { name: "Open connection settings" }).getAttribute("href")).toBe("/settings?tab=connections");
  expect(screen.getByText(/Tailscale.*owner/)).toBeTruthy();
  expect(read).not.toHaveBeenCalled();
  expect(screen.queryByRole("button")).toBeNull();
});

it("reads once, converts Unix seconds, and opens the focused review by review ID rather than PR number", async () => {
  render(page);
  expect(screen.getByRole("status").textContent).toContain("Loading");
  const first = await screen.findByRole("button", { name: /Fix navigation/ });
  const second = screen.getByRole("button", { name: /Add shortcuts/ });
  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith(origin);
  expect(screen.getByText("Running")).toBeTruthy();
  expect(screen.getByText("3 of 5 enabled")).toBeTruthy();
  expect(screen.getByText("Codex and Claude")).toBeTruthy();
  expect(screen.getByText("Reviews in 30 days").nextElementSibling?.textContent).toBe("23");
  expect(screen.getByText("Findings in 30 days").nextElementSibling?.textContent).toBe("6");
  expect(screen.getByText("AI calls today").nextElementSibling?.textContent).toBe("18 of 60");
  const meter = screen.getByRole("meter", { name: "AI calls today" });
  expect(meter.getAttribute("aria-valuenow")).toBe("18");
  expect(meter.getAttribute("aria-valuemax")).toBe("60");
  const scan = screen.getByText("Last scan").nextElementSibling?.querySelector("time");
  expect(scan?.dateTime).toBe("2023-11-14T22:13:20.000Z");
  expect(scan?.textContent).toBe(formatDateTime("2023-11-14T22:13:20.000Z"));
  expect(first.querySelector("time")?.dateTime).toBe("2023-11-14T21:56:40.000Z");
  first.focus();
  fireEvent.keyDown(first, { key: "ArrowDown" });
  expect(document.activeElement).toBe(second);
  fireEvent.keyDown(second, { key: "Home" });
  expect(document.activeElement).toBe(first);
  expect(first.textContent).toContain("#42");
  fireEvent.click(first);
  expect(api.openUrl).toHaveBeenCalledWith(origin + "/#/reviews/130");
});

it("distinguishes an offline watcher, missing scan and unlimited calls, then refreshes in place", async () => {
  read.mockResolvedValueOnce({ ...summary, last_scan: null, daily_limit: 0, recent: [], status: "offline" });
  read.mockResolvedValueOnce({ ...summary, last_scan: 0, daily_limit: 15 });
  render(page);
  expect(await screen.findByText("No recent reviews.")).toBeTruthy();
  expect(screen.getByText("Offline")).toBeTruthy();
  expect(screen.getByText("Unavailable")).toBeTruthy();
  expect(screen.getByText("18 · Unlimited")).toBeTruthy();
  expect(screen.queryByRole("meter")).toBeNull();
  refresh().focus();
  fireEvent.click(refresh());
  expect(await screen.findByText("Limit reached")).toBeTruthy();
  expect(document.activeElement).toBe(refresh());
  expect(screen.getByText("18 of 15")).toBeTruthy();
  expect(screen.getByRole("meter").getAttribute("aria-valuenow")).toBe("15");
  expect(screen.getByText("Last scan").nextElementSibling?.querySelector("time")?.dateTime).toBe("1970-01-01T00:00:00.000Z");
  expect(read).toHaveBeenCalledTimes(2);
});

it.each([
  ["access_denied", /Access denied.*Tailscale.*owner/],
  ["offline", /offline or unreachable/],
  ["config_unavailable", /dashboard URL in Settings/],
  ["invalid_response", /unsupported summary/],
  ["unexpected private error", /offline or unreachable/],
] as const)("keeps dashboard access and retries after %s", async (code, message) => {
  read.mockRejectedValueOnce(code);
  render(page);
  expect((await screen.findByRole("alert")).textContent).toMatch(message);
  expect(document.body.textContent).not.toContain("unexpected private error");
  fireEvent.click(dashboard());
  expect(api.openUrl).toHaveBeenCalledWith(origin + "/");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Fix navigation")).toBeTruthy();
});

it("clears stale data immediately on a change of origin and ignores late responses", async () => {
  let finish!: (value: PatchrookSummary) => void;
  read.mockResolvedValueOnce(summary)
    .mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
    .mockResolvedValueOnce({ ...summary, login: "new-account", recent: [] });
  const view = render(<MemoryRouter><Patchrook /></MemoryRouter>);
  await screen.findByText("Fix navigation");
  url.mockReturnValue("https://other.example.ts.net:8443");
  view.rerender(<MemoryRouter><Patchrook /></MemoryRouter>);
  expect(screen.queryByText("Fix navigation")).toBeNull();
  expect(screen.getByRole("status").textContent).toContain("Loading");
  url.mockReturnValue("https://third.example.ts.net:8443");
  view.rerender(<MemoryRouter><Patchrook /></MemoryRouter>);
  await screen.findByText("new-account");
  await act(async () => finish(summary));
  expect(screen.queryByText("Fix navigation")).toBeNull();
  expect(screen.getByText("new-account")).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(3);
});
