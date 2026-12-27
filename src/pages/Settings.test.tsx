import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../api";
import { ContinuityStatus } from "../components/continuity/Controls";
import { Toaster } from "../components/Toaster";
import { continuity, type Control, type Snapshot } from "../lib/continuity/client";
import { loadSecretPresence } from "../lib/secrets";
import { getSettings, setSettings, settingsReady } from "../lib/settings";
import SettingsPage from "./Settings";

const vault = vi.hoisted(() => new Set<string>());
const desktop = vi.hoisted(() => vi.fn(() => true));
vi.mock("../components/Layout", () => ({ Page: ({ title, actions, children }: any) => <main><h1>{title}</h1>{actions}{children}</main> }));
vi.mock("../components/ServerControls", () => ({ ServerControls: () => null }));
vi.mock("../api", async (original) => {
  const real = await original<typeof import("../api")>();
  return {
    ...real,
    isTauri: desktop,
    api: {
      ...real.api,
      patchrookDashboardUrl: vi.fn(async (url = "") => url),
      patchrookSummary: vi.fn(),
      openUrl: vi.fn(async () => {}),
      secretPresence: async () => Object.fromEntries([...vault].map((id) => [id, true])),
      deleteSecret: vi.fn(async (id: string) => void vault.delete(id)),
      continuityRead: vi.fn(),
      continuityControl: vi.fn(),
    },
  };
});

beforeEach(() => settingsReady);
afterEach(cleanup);
const show = (tab: string) => render(<MemoryRouter initialEntries={[`/settings?tab=${tab}`]}><SettingsPage /></MemoryRouter>);

it("saves a validated desktop address outside shared settings and removes it without contacting the watcher", async () => {
  show("connections");
  const field = screen.getByLabelText("Patchrook dashboard URL") as HTMLInputElement;
  await waitFor(() => expect(field.disabled).toBe(false));
  expect(field.value).toBe("");
  expect(screen.getByText(/Tailscale Serve authenticates/)).toBeTruthy();
  const form = field.closest("form")!;
  const url = "https://review.example.ts.net:8443/";
  fireEvent.change(field, { target: { value: url + "admin" } });
  expect(field.getAttribute("aria-invalid")).toBe("true");
  fireEvent.submit(form);
  expect(api.patchrookDashboardUrl).not.toHaveBeenCalledWith(url + "admin");
  fireEvent.change(field, { target: { value: url } });
  fireEvent.submit(form);
  const dashboard = await screen.findByRole("button", { name: "Open Patchrook dashboard" });
  expect(api.patchrookDashboardUrl).toHaveBeenCalledWith(url);
  expect(JSON.stringify(getSettings())).not.toContain(url);
  expect(localStorage.getItem("cipher-manager.settings") ?? "").not.toContain(url);
  fireEvent.click(dashboard);
  expect(api.openUrl).toHaveBeenCalledWith(url);
  fireEvent.change(field, { target: { value: "" } });
  fireEvent.submit(form);
  await waitFor(() => expect(api.patchrookDashboardUrl).toHaveBeenCalledWith(""));
  expect(screen.queryByRole("button", { name: "Open Patchrook dashboard" })).toBeNull();
  expect(api.patchrookSummary).not.toHaveBeenCalled();
});

it("knows a sign-in that is kept in the vault, and asks before it deletes it", async () => {
  vault.add("twitch-refresh-token");
  await loadSecretPresence();
  show("connections");
  const row = screen.getByText("Your Twitch account").parentElement!.parentElement!;
  expect(within(row).getByText("Connected")).toBeTruthy();
  fireEvent.click(within(row).getByText("Disconnect"));
  expect(api.deleteSecret).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole("dialog", { name: "Disconnect Twitch?" })).getByText("Disconnect"));
  expect(await within(row).findByText("Connect Twitch")).toBeTruthy();
  expect(api.deleteSecret).toHaveBeenCalledWith("twitch-refresh-token");
});

it("lets Enter start another calendar line, and saves only the addresses", () => {
  show("calendar");
  const feeds = screen.getByLabelText("Calendar feeds") as HTMLTextAreaElement;
  fireEvent.change(feeds, { target: { value: "https://a.example/a.ics\n" } });
  expect(feeds.value).toBe("https://a.example/a.ics\n");
  expect(getSettings().icsUrls).toEqual(["https://a.example/a.ics"]);
});

it("does not carry a half-typed key over to another provider", () => {
  setSettings({ provider: "openai" });
  show("ai");
  fireEvent.change(screen.getByLabelText("OpenAI API key"), { target: { value: "sk-half" } });
  fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "gemini" } });
  expect((screen.getByLabelText("Google AI API key") as HTMLInputElement).value).toBe("");
});

it("filters the groups of every tab by the words in them, and says when none is left", () => {
  show("general");
  const filter = screen.getByLabelText("Filter settings");
  const groups = () => screen.queryAllByRole("heading", { level: 2 }).map((h) => h.textContent);
  fireEvent.change(filter, { target: { value: "keyword PICOVOICE" } });
  expect(groups()).toEqual(["Voice assistant (wake word)"]);
  // The hits of all tabs stand below each other, so each says its own.
  expect(screen.getAllByText("Voice & writing").some((e) => e.tagName === "P" && !e.closest(".hidden"))).toBe(true);
  fireEvent.change(filter, { target: { value: "zzqq" } });
  expect(groups()).toEqual([]);
  expect(screen.getByText("No settings match “zzqq”.")).toBeTruthy();
  fireEvent.click(screen.getByText("Clear filter"));
  expect(groups()).toContain("About");
});

const history: Snapshot = {
  generation: 4, policyRevision: 2, paused: false, retentionDays: 30, exclusions: [], roots: [{ id: "a".repeat(64), path: "D:/Demo/overlay" }],
  sources: {}, checkpoints: [], unassigned: [], refreshedFor: null,
  recommendation: { current: null, suggested: null, alternatives: [], reason: "", deadlineWarning: false, warnings: [] },
};
async function showHistory() {
  vi.mocked(api.continuityRead).mockResolvedValue(history);
  vi.mocked(api.continuityControl).mockReset().mockResolvedValue(history);
  await act(() => continuity.read());
  show("general");
}
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
const sent = (control: Control) => expect(api.continuityControl).toHaveBeenLastCalledWith({ ...control, generation: 4 });

it("offers the private history in the desktop app only", () => {
  desktop.mockReturnValue(false);
  show("general");
  expect(screen.queryByText("Workspace continuity")).toBeNull();
  desktop.mockReturnValue(true);
  cleanup();
  show("general");
  expect(screen.getByText("Workspace continuity")).toBeTruthy();
});

it("says what goes before it erases history, and gives the focus back", async () => {
  await showHistory();
  fireEvent.change(screen.getByLabelText("A project"), { target: { value: history.roots[0].id } });
  await press("Forget project");
  expect(screen.getByText(/^Erase everything kept about/).textContent).toContain("D:/Demo/overlay");
  expect(document.activeElement?.textContent).toBe("Cancel");
  await press("Cancel");
  expect(document.activeElement?.textContent).toBe("Forget project");
  expect(api.continuityControl).not.toHaveBeenCalled();
  await press("Forget project");
  await press("Erase project history");
  sent({ type: "forget", scope: { type: "project", id: history.roots[0].id } });
  expect(screen.getByText("Project history erased")).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByLabelText("A project"));

  fireEvent.change(screen.getByLabelText("Never kept"), { target: { value: " D:/Demo/private " } });
  await press("Exclude and erase");
  expect(api.continuityControl).toHaveBeenCalledTimes(1);
  await press("Exclude and erase"); // the same words confirm it
  sent({ type: "exclusion", origin: "D:/Demo/private", excluded: true });
});

it("says so when continuity can't be resumed from the foot of a page", async () => {
  vi.mocked(api.continuityRead).mockResolvedValue({ ...history, paused: true });
  vi.mocked(api.continuityControl).mockReset().mockRejectedValue(new Error("offline"));
  await act(() => continuity.read());
  render(<MemoryRouter><ContinuityStatus /><Toaster /></MemoryRouter>);
  await press("Resume continuity");
  expect(screen.getByText("Couldn't resume continuity. Try again.")).toBeTruthy();
});

it("keeps activity longer at once, and asks before it keeps it shorter", async () => {
  await showHistory();
  const days = screen.getByLabelText("Keep activity for");
  const save = (value: string) => act(async () => { fireEvent.change(days, { target: { value } }); fireEvent.submit(days); });
  await save("60");
  sent({ type: "retention", days: 60 });
  await save("7");
  expect(api.continuityControl).toHaveBeenCalledTimes(1);
  await press("Erase older activity");
  sent({ type: "retention", days: 7 });
});

it("names the sources that need a look first, and leads to their rows", async () => {
  const source = (status: string) => ({ enabled: true, status, lastAt: Date.now() });
  vi.mocked(api.continuityRead).mockResolvedValue({ ...history, generation: 5, sources: { claude: source("fresh"), git: source("disconnected") } } as unknown as Snapshot);
  await act(() => continuity.read());
  show("general");
  expect(screen.getByText("On, but one source needs a look")).toBeTruthy();
  await press("Git");
  expect(document.activeElement?.textContent).toContain("Source unavailable");
});
