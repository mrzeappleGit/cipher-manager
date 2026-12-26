import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import Ask from "./Ask";

const m = vi.hoisted(() => ({
  api: { searchAny: vi.fn(), searchVault: vi.fn(), semanticSearchSessions: vi.fn(), semanticSearch: vi.fn() },
  settings: { notesDir: "", vaultDir: "C:/demo", embeddingsUrl: "", embeddingsModel: "", apiKeys: {} },
  answer: vi.fn(), ai: false,
}));
vi.mock("../api", () => ({ api: m.api, isSnapshot: () => false }));
vi.mock("../lib/ai", () => ({ isProviderReady: () => m.ai, answerWithContext: m.answer }));
vi.mock("../lib/settings", () => ({ useSettings: () => m.settings, getSettings: () => m.settings }));
vi.mock("../lib/secrets", () => ({ providerKeyRef: () => "" }));
vi.mock("../components/Layout", () => ({ Page: ({ actions, children }: { actions?: React.ReactNode; children: React.ReactNode }) => <>{actions}{children}</> }));
vi.mock("../components/MicButton", () => ({ MicButton: () => null }));
vi.mock("../components/SpeakButton", () => ({ SpeakButton: () => null }));

const transcript = { sessionId: "demo", projectId: "p", snippet: "Transcript excerpt", projectName: "Project", role: "user" };
const vault = { rel: "demo.md", name: "Note", snippet: "Note excerpt" };
function ask(value: string) {
  fireEvent.change(screen.getByRole("textbox"), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
}
beforeEach(() => {
  vi.resetAllMocks();
  m.settings.vaultDir = "C:/demo";
  m.settings.embeddingsUrl = "";
  m.ai = false;
  m.api.searchAny.mockResolvedValue([transcript]);
  m.api.searchVault.mockResolvedValue([vault]);
  m.answer.mockResolvedValue("Generated answer");
});
afterEach(cleanup);

it("retains transcripts when notes fail and never sends a second answer request on source retry", async () => {
  m.ai = true;
  m.api.searchVault.mockRejectedValueOnce(new Error("PRIVATE_PATH"));
  render(<MemoryRouter><Ask /></MemoryRouter>);
  ask("Atlas");
  await screen.findByText("Generated answer");
  expect(screen.getByText("Transcript excerpt")).toBeTruthy();
  expect(screen.queryByText(/PRIVATE_PATH/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again: Vault notes" }));
  await screen.findByText("Note excerpt");
  expect(screen.getByText("Transcript excerpt")).toBeTruthy();
  expect(m.api.searchAny).toHaveBeenCalledTimes(1);
  expect(m.api.searchVault).toHaveBeenCalledTimes(2);
  expect(m.answer).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: /Generate answer/ }));
  await screen.findByText("Generated answer");
  expect(m.answer.mock.calls[1][1]).toHaveLength(2);
});

it("reports individual semantic outages and retries just those reads with deduplicated results", async () => {
  m.settings.embeddingsUrl = "http://fixture.invalid";
  m.api.semanticSearch.mockRejectedValueOnce(new Error("down")).mockResolvedValue([vault]);
  m.api.semanticSearchSessions.mockRejectedValueOnce(new Error("down")).mockResolvedValue([transcript]);
  render(<MemoryRouter><Ask /></MemoryRouter>);
  ask("Atlas");
  fireEvent.click(await screen.findByRole("button", { name: "Try all 2 again" }));
  await waitFor(() => expect(screen.queryByText(/sources unavailable/)).toBeNull());
  expect(m.api.semanticSearch).toHaveBeenCalledTimes(2);
  expect(m.api.semanticSearchSessions).toHaveBeenCalledTimes(2);
  expect(m.api.searchAny).toHaveBeenCalledTimes(1);
  expect(m.api.searchVault).toHaveBeenCalledTimes(1);
  expect(screen.getAllByText("Transcript excerpt")).toHaveLength(1);
  expect(screen.getAllByText("Note excerpt")).toHaveLength(1);
});

it("makes a missing folder distinct from an empty search and avoids a false no-matches result on failure", async () => {
  m.settings.vaultDir = "";
  m.api.searchAny.mockRejectedValueOnce(new Error("down"));
  render(<MemoryRouter><Ask /></MemoryRouter>);
  ask("Atlas");
  await screen.findByRole("button", { name: "Try again: Transcripts" });
  expect(screen.getAllByText(/not set up/i).length).toBeGreaterThan(0);
  expect(screen.queryByText(/No matching transcripts/)).toBeNull();
  expect(screen.getAllByText("None of the sources could be searched.").length).toBeGreaterThan(0);
  expect(m.api.searchVault).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Try again: Vault notes" })).toBeNull();
});

it("keeps fast matches visible and drops late results when a new question replaces the first", async () => {
  let finish!: (results: unknown[]) => void;
  m.api.searchAny.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render(<MemoryRouter><Ask /></MemoryRouter>);
  ask("Old search");
  await screen.findByText("Note excerpt");
  ask("New search");
  await screen.findByText("Transcript excerpt");
  finish([{ ...transcript, snippet: "Expired" }]);
  await waitFor(() => expect(screen.queryByText("Expired")).toBeNull());
  expect(m.api.searchAny).toHaveBeenCalledTimes(2);
});

it("gives the model everything that is listed, in that order, so its numbers fit the rows", async () => {
  m.ai = true;
  m.api.searchVault.mockResolvedValue(Array.from({ length: 8 }, (_, i) => ({ ...vault, rel: `${i}.md`, name: `Note ${i}` })));
  render(<MemoryRouter><Ask /></MemoryRouter>);
  ask("Atlas");
  await screen.findByText("Generated answer");
  const rows = screen.getAllByRole("listitem");
  const given = m.answer.mock.calls[0][1] as { sessionTitle: string; snippet: string }[];
  expect(given).toHaveLength(9);
  given.forEach((g, i) => {
    expect(rows[i].textContent).toContain(String(i + 1));
    expect(rows[i].textContent).toContain(g.sessionTitle || g.snippet);
  });
});

it("says why there is no answer, keeps the passages and asks again without losing the focus", async () => {
  m.ai = true;
  m.answer.mockRejectedValueOnce(new Error("Rate limited"));
  render(<MemoryRouter><Ask /></MemoryRouter>);
  ask("Atlas");
  expect((await screen.findByRole("alert")).textContent).toContain("Rate limited");
  expect(screen.getByText("Transcript excerpt")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(document.activeElement).toBe(screen.getByRole("region", { name: "Results" }));
  await screen.findByText("Generated answer");
  expect(m.api.searchAny).toHaveBeenCalledTimes(1);
});

it("moves the focus to the results when an example is asked, and leaves it in the field otherwise", async () => {
  render(<MemoryRouter><Ask /></MemoryRouter>);
  const example = screen.getAllByRole("listitem")[0].querySelector("button")!;
  example.focus();
  fireEvent.click(example);
  expect(document.activeElement).toBe(screen.getByRole("region", { name: "Results" }));
  await screen.findByText("Transcript excerpt");
  const field = screen.getByRole("textbox");
  field.focus();
  ask("Atlas");
  await waitFor(() => expect(m.api.searchAny).toHaveBeenCalledTimes(2));
  expect(document.activeElement).toBe(field);
});
