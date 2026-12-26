import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { listedNote, noteLink, sessionLink } from "../lib/sourceLinks";
import { openHit, revealHit, runSources } from "../lib/universal";
import AskPage from "./Ask";
import { noteLabel } from "../components/NoteBacklinks";
import DocumentsPage from "./Documents";
import SessionView from "./SessionView";
import SearchPage from "./Search";

const mock = vi.hoisted(() => ({
  snapshot: false,
  settings: { vaultDir: "C:/vault", notesDir: "D:/notes", embeddingsUrl: "", embeddingsModel: "", apiKeys: {} },
  api: { loadAppState: async () => null, listVault: vi.fn(), readVaultFile: vi.fn(), openInMain: vi.fn(), openPath: vi.fn(), openUrl: vi.fn(),
    readDocument: vi.fn(), getDocuments: vi.fn(), search: vi.fn(), searchVault: vi.fn(), searchAny: vi.fn(),
    inboxList: vi.fn(), vaultBacklinks: vi.fn(), getSession: vi.fn(), revealPath: vi.fn() },
}));
vi.mock("../api", () => ({ api: mock.api, isTauri: () => false, isSnapshot: () => mock.snapshot }));
vi.mock("../lib/settings", () => ({ useSettings: () => mock.settings, getSettings: () => mock.settings }));
vi.mock("../lib/ai", () => ({ isProviderReady: () => false }));
vi.mock("../lib/secrets", () => ({ providerKeyRef: () => "" }));
vi.mock("../components/Layout", () => ({ Page: ({ actions, children }: { actions?: React.ReactNode; children: React.ReactNode }) => <>{actions}{children}</> }));
vi.mock("../components/SpeakButton", () => ({ SpeakButton: () => null }));
vi.mock("../components/MicButton", () => ({ MicButton: () => null }));

const rel = "folder/Plan #2 & 3.md";
const incoming = "Roadmap.md";
const doc = (root: string, name: string) => ({
  kind: "vault", name: name.replaceAll("/", "\\"), path: root + "/" + name, sizeBytes: 50, modified: null,
});
const hit = { projectId: "Demo & project", sessionId: "s?1", messageUuid: "m#2 & ?", projectName: "Atlas",
  snippet: "Meeting about Atlas", role: "user", timestamp: null, sessionTitle: "Plan" };
const scroll = vi.fn();
const { api } = mock;
function open(route: string) {
  return render(<MemoryRouter initialEntries={[route]}>
    <Routes>
      <Route path="/documents" element={<DocumentsPage />} />
      <Route path="/ask" element={<AskPage />} />
      <Route path="/search" element={<SearchPage />} />
      <Route path="/projects/:projectId/sessions/:sessionId" element={<SessionView />} />
    </Routes>
  </MemoryRouter>);
}
beforeEach(() => {
  vi.clearAllMocks();
  mock.snapshot = false;
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true; }, close(this: HTMLDialogElement) { this.open = false; },
  });
  HTMLElement.prototype.scrollIntoView = scroll;
  api.listVault.mockImplementation(async root => [doc(root, rel), doc(root, incoming)]);
  api.vaultBacklinks.mockImplementation(async (_root, dest) => ({ partial: false,
    rows: dest === incoming ? [] : [{ rel: incoming, snippet: "See [[Plan]]" }] }));
  api.getDocuments.mockResolvedValue({ plans: [], memory: [] });
  api.inboxList.mockResolvedValue([]);
  api.readVaultFile.mockImplementation(async (root, path) => "Body " + root + " " + path);
  api.search.mockResolvedValue([hit]);
  api.searchAny.mockResolvedValue([hit]);
  api.searchVault.mockResolvedValue([{ name: "Matched plan", rel, snippet: "Atlas source" }]);
  api.getSession.mockResolvedValue({
    summary: { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, models: [], messageCount: 2, sizeBytes: 100 },
    messages: ["first", hit.messageUuid].map((uuid, i) => ({
      role: "user", text: i ? "Target message" : "First message", uuid, toolCalls: [],
    })),
  });
});
afterEach(cleanup);

it("navigates from transcript search to the exact keyboard-focused result", async () => {
  open("/search");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "atlas" } });
  fireEvent.click(await screen.findByRole("link", { name: /Atlas/ }));
  await screen.findByText("Target message", { selector: ".said p" });
  expect(api.getSession).toHaveBeenCalledWith(hit.projectId, hit.sessionId);
  expect(document.activeElement?.id).toBe("msg-" + hit.messageUuid);
  expect(scroll.mock.instances).toContain(document.activeElement);
});

it("falls back to the session without fabricating an anchor, and explains stale links", async () => {
  expect(sessionLink({ ...hit, messageUuid: null })).not.toContain("?msg");
  open(sessionLink({ ...hit, messageUuid: "missing" }));
  await screen.findByText(/matching message is no longer available/);
  expect(scroll).not.toHaveBeenCalled();
});

it("Finder sends encoded session and note links to Cipher while retaining Explorer reveal", async () => {
  const [result] = await runSources("atlas", "session");
  await openHit(result);
  expect(api.openInMain).toHaveBeenCalledWith(sessionLink(hit));
  const [note] = await runSources("atlas", "note");
  await openHit(note);
  expect(api.openInMain).toHaveBeenCalledWith(noteLink("D:/notes", rel));
  expect(note.target).not.toContain("D:");
  expect(api.openPath).not.toHaveBeenCalled();
  await revealHit(note);
  expect(api.revealPath).toHaveBeenCalledWith("D:/notes/" + rel);
});

it("follows Recall into the wider read-only root, opens a backlink, then goes back", async () => {
  open("/ask");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Atlas" } });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  fireEvent.click(await screen.findByRole("button", { name: /Matched plan/ }));
  const original = "Body D:/notes D:/notes/" + rel;
  await screen.findByText(original);
  expect(api.openUrl).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Plan #2 & 3" }));
  fireEvent.click(await within(screen.getByRole("region", { name: "Linked from" })).findByRole("button", { name: /Roadmap/ }));
  await screen.findByText("Body D:/notes D:/notes/" + incoming);
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: noteLabel(incoming).name }));
  fireEvent.click(screen.getByRole("button", { name: "Back to previous note" }));
  await screen.findByText(original);
  expect(screen.queryByRole("button", { name: "Back to previous note" })).toBeNull();
  expect(api.readVaultFile.mock.calls.every(([root]) => root === "D:/notes")).toBe(true);
});

it("checks the configured folder and listing before reading even when names collide", async () => {
  const file = doc("D:/notes", rel);
  expect(listedNote([file, file], rel)).toBeNull();
  expect(listedNote([file], "../" + rel)).toBeNull();
  open(noteLink("D:/old-notes", rel));
  await screen.findByText(/unavailable in the current folder/);
  expect(api.readVaultFile).not.toHaveBeenCalled();
  expect(api.vaultBacklinks).not.toHaveBeenCalled();
});

it("preserves vault deep links and the note body if the backlink scan fails, then retries", async () => {
  api.vaultBacklinks.mockRejectedValueOnce(new Error("offline"));
  open("/documents?kind=vault&file=" + encodeURIComponent("C:/vault/" + rel));
  await screen.findByText("Body C:/vault C:/vault/" + rel);
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await waitFor(() => expect(api.vaultBacklinks).toHaveBeenCalledTimes(2));
  expect(api.readVaultFile).toHaveBeenCalledTimes(1);
});

it("does not scan local notes from a static snapshot", async () => {
  mock.snapshot = true;
  open(noteLink("C:/vault", rel, "vault"));
  await screen.findByText("Body C:/vault C:/vault/" + rel);
  expect(api.vaultBacklinks).not.toHaveBeenCalled();
  expect(within(screen.getByRole("article")).queryByText("Open in Obsidian")).toBeNull();
});
