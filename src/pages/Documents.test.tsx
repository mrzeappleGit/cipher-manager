import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../api";
import { setSettings, settingsReady } from "../lib/settings";
import DocumentsPage from "./Documents";

vi.mock("../components/Layout", () => ({ Page: ({ title, actions, children }: any) => <main><h1>{title}</h1>{actions}{children}</main> }));
vi.mock("../api", () => ({
  isTauri: () => true, isSnapshot: () => false, isWebServer: () => false,
  api: {
    loadAppState: vi.fn(async () => null), saveAppState: vi.fn(async () => {}),
    getDocuments: vi.fn(async () => ({ plans: [], memory: [] })), listVault: vi.fn(), readVaultFile: vi.fn(), inboxList: vi.fn(async () => []), inboxDecide: vi.fn(async () => {}), vaultBacklinks: vi.fn(async () => ({ rows: [], partial: false })),
  },
}));

const note = (name: string, modified = "2026-12-20T10:00:00Z") => ({ name, path: `D:\\Vault\\${name}`, kind: "vault", modified, sizeBytes: 100 });

beforeEach(async () => {
  await settingsReady;
  setSettings({ vaultDir: "D:\\Vault" });
});
afterEach(() => { cleanup(); vi.stubGlobal("innerWidth", 1024); });
const show = (at: string) => render(<MemoryRouter initialEntries={[at]}><DocumentsPage /></MemoryRouter>);

it("opens the brief of the latest day from its link, and on a phone stays closed when closed while it loads", async () => {
  vi.stubGlobal("innerWidth", 390);
  let loaded = (_: string) => {};
  vi.mocked(api.readVaultFile).mockReturnValue(new Promise((ok) => { loaded = ok; }));
  vi.mocked(api.listVault).mockResolvedValue([
    note("output\\briefs\\2026-12-19-brief.md", "2026-12-21T09:00:00Z"), // touched last, but not the latest day
    note("output\\briefs\\2026-12-21-brief.md", "2026-12-21T08:00:00Z"),
  ] as any);
  show("/documents?open=brief");
  expect(await screen.findByRole("dialog", { name: "Morning brief, Dec 21" })).toBeTruthy();
  await waitFor(() => expect(api.readVaultFile).toHaveBeenCalledExactlyOnceWith("D:\\Vault", "D:\\Vault\\output\\briefs\\2026-12-21-brief.md"));
  fireEvent.click(screen.getByTitle("Close"));
  await act(async () => loaded("# Monday"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("shows the newest brief beside the list, and another note as soon as it is chosen", async () => {
  let brief = (_: string) => {};
  vi.mocked(api.readVaultFile).mockImplementation((_, path) => (path.endsWith("brief.md") ? new Promise((ok) => { brief = ok; }) : Promise.resolve("---\ntitle: Ideas for spring\n---\n# Ideas for spring\n\nA longer intro")));
  vi.mocked(api.listVault).mockResolvedValue([note("notes\\ideas.md"), note("output\\briefs\\2026-12-21-brief.md")] as any);
  show("/documents");
  expect(await screen.findByRole("article", { name: "Morning brief, Dec 21" })).toBeTruthy();
  expect(document.activeElement).toBe(document.body); // nobody asked for it, so it doesn't take the focus
  fireEvent.click(screen.getByText("Ideas"));
  const open = await screen.findByRole("article", { name: "Ideas for spring" });
  await act(async () => brief("# Monday"));
  expect(open.textContent).toContain("A longer intro");
  expect(within(open).getAllByRole("heading")).toHaveLength(1); // its first line says the title again
  expect(document.activeElement).toBe(within(open).getByRole("heading"));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(document.activeElement).toBe(screen.getByText("Ideas").closest("button"));
});

it("shortens a long vault, shows all of it on request, and finds a note by the name it has here", async () => {
  vi.mocked(api.listVault).mockResolvedValue([note("output\\people\\sam-rivera.md"), ...Array.from({ length: 39 }, (_, i) => note(`note-${i}.md`))] as any);
  show("/documents");
  fireEvent.click(await screen.findByText("Show all 40 notes"));
  expect(screen.getAllByText(/^Note \d+$/)).toHaveLength(39);
  fireEvent.click(screen.getByText("Show fewer"));
  expect(screen.getAllByText(/^Note \d+$/)).toHaveLength(29);
  fireEvent.change(screen.getByLabelText("Filter the vault"), { target: { value: "Sam Riv" } });
  await screen.findByText("1 of 40 notes");
  expect(screen.queryByText(/^Note \d+$/)).toBeNull();
});

it("shows three proposals, the rest on request, and says what one would change before it is decided", async () => {
  const p = (id: string, op = "create") => ({ id, status: "pending", op, title: `Proposal ${id}`, targetRel: `output/memory/${id}.md`, reason: "Came up twice.", body: "New line", sources: [{ kind: "session", projectId: "p", sessionId: "s", label: "p, Friday" }] });
  vi.mocked(api.inboxList).mockResolvedValue([p("a"), p("b", "update"), p("c"), p("d"), p("e")] as any);
  vi.mocked(api.listVault).mockResolvedValue([]);
  vi.mocked(api.readVaultFile).mockResolvedValue("Old line");
  show("/documents");
  await screen.findByText("Proposal c");
  expect(screen.queryByText("Proposal d")).toBeNull();
  fireEvent.click(screen.getByText("2 more"));
  expect(screen.getByText("Proposal e")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Compare Proposal b"));
  const open = await screen.findByRole("article", { name: "Proposal b" });
  await within(open).findByText("Old line");
  expect(within(open).getByText("New line")).toBeTruthy();
  expect(screen.getByRole("link", { name: "p, Friday" })).toBeTruthy();
  vi.mocked(api.inboxList).mockResolvedValue([p("a")] as any);
  fireEvent.click(within(open).getByLabelText("Approve Proposal b"));
  await waitFor(() => expect(screen.queryByText("Proposal b")).toBeNull());
  expect(api.inboxDecide).toHaveBeenCalledExactlyOnceWith("D:\\Vault", "b", true);
  expect(document.activeElement).not.toBe(document.body);
});

it("keeps the message about a missing note while it looks again, and the focus when it goes", async () => {
  vi.mocked(api.listVault).mockResolvedValue([]);
  show("/documents?kind=vault&file=" + encodeURIComponent("D:\\Vault\\gone.md"));
  await screen.findByText(/unavailable in the current folder/);
  vi.mocked(api.listVault).mockReturnValue(new Promise(() => {}));
  screen.getByText("Try again").focus();
  fireEvent.click(screen.getByText("Try again"));
  expect(screen.getByRole("alert").textContent).toMatch(/unavailable in the current folder/);
  expect(document.activeElement).toBe(screen.getByText("Try again"));
  screen.getByText("Dismiss").focus();
  fireEvent.click(screen.getByText("Dismiss"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.activeElement).not.toBe(document.body);
});
