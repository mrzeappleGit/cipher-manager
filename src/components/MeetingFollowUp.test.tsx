import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { actionParts, NoteActions, PrepFollowUps, TodoMeetingLink } from "./MeetingFollowUp";
import { clearDoneTodos, getTodos, removeTodo, todosReady, useTodos } from "../lib/deckStore";
import { meetingActions, meetingSource } from "../lib/meetingActions";
import { parseMeetingNote } from "../lib/meetingRec";
import { buildPrep } from "../lib/prep";
import DeckPage from "../pages/Deck";

const mocks = vi.hoisted(() => ({
  settings: { vaultDir: "C:/demo", deckName: "Jess", asanaMe: "", haUrl: "", haToken: "", haEntities: [], hiddenFields: [], hiddenTags: [] },
  listVault: vi.fn(), readVaultFile: vi.fn(), error: vi.fn(), snapshot: false,
}));
vi.mock("../api", () => ({
  isSnapshot: () => mocks.snapshot, isTauri: () => false, dataMode: async () => "server", api: {
    listProjects: async () => [],
    listRecordings: async () => [], haStates: async () => [],
    listVault: mocks.listVault, readVaultFile: mocks.readVaultFile,
    loadAppState: async () => null, saveAppState: async () => {},
  },
}));
vi.mock("../lib/settings", () => ({ getSettings: () => mocks.settings, useSettings: () => mocks.settings }));
vi.mock("../lib/toast", () => ({ notify: { success: vi.fn(), error: mocks.error } }));
vi.mock("../lib/recall", () => ({ vaultRecall: async () => ({ hits: [] }) }));
vi.mock("../lib/ai", () => ({ isProviderReady: () => false }));
vi.mock("./Layout", () => ({ Page: ({ children }: { children: React.ReactNode }) => children, Hero: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("./MeetingRecorder", () => ({ RecordMeetingButton: () => null }));
vi.mock("./SpeakButton", () => ({ SpeakButton: () => null }));
vi.mock("./DeckReminders", () => ({
  useDeckData: () => ({
    updatedAt: null,
    data: { live: true, eventsLive: true, source: "Calendar live", notes: [], tasks: [], events: [{
      title: "Atlas review", kind: "Room", location: "Room 1",
      start: new Date().setHours(10, 0, 0, 0), end: new Date().setHours(11, 0, 0, 0),
    }] },
  }),
}));

const vault = "C:/demo";
const rel = "output/meetings/2026-11-30 atlas.md";
const text = "Me → send slides";
const source = meetingSource(vault, rel, "Atlas", null);
const doc = { name: rel.replaceAll("/", "\\"), path: vault + "/" + rel };
const md = (task: string) => "# Atlas\n## Summary\n- Decided to ship\nAction items:\n- " + task + "\n## Transcript\n";
function TaskLinks() {
  const location = useLocation();
  return <>{useTodos().map(t => t.meeting && <TodoMeetingLink key={t.id} source={t.meeting} />)}
    <output>{location.pathname + location.search}</output></>;
}
function panel(name: string, task: string) {
  return <MemoryRouter>
    <NoteActions vault={vault} rel={name} note={parseMeetingNote(md(task))} busy={false} />
    <PrepFollowUps actions={meetingActions({ ...source, rel: name }, [task])} />
    <TaskLinks />
  </MemoryRouter>;
}
beforeEach(async () => {
  await todosReady;
  vi.clearAllMocks();
  mocks.settings.vaultDir = vault;
  mocks.snapshot = false;
  mocks.listVault.mockResolvedValue([doc]);
  mocks.readVaultFile.mockResolvedValue(md(text));
});
afterEach(() => {
  cleanup();
  for (const todo of getTodos()) removeTodo(todo.id);
});

it("connects a note, My list and a subsequent event brief without editing the vault", async () => {
  render(panel(rel, text));
  fireEvent.click(screen.getByRole("button", { name: "Add 1 to my list" }));
  expect(getTodos()).toHaveLength(1);
  expect((await buildPrep("Atlas check-in")).followUps).toHaveLength(1);
  const brief = screen.getByRole("region", { name: /Outstanding/ });
  fireEvent.click(within(brief).getByRole("checkbox", { name: "Complete: send slides" }));
  expect(screen.queryByText(/Outstanding follow-ups/)).toBeNull();
  expect((await buildPrep("Atlas check-in")).followUps).toEqual([]);
  act(() => clearDoneTodos());
  expect(getTodos()).toEqual([]);
  fireEvent.click(screen.getByRole("checkbox", { name: "Reopen: send slides" }));
  expect(getTodos()[0].done).toBe(false);
  expect((await buildPrep("Atlas check-in")).followUps).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
  await screen.findByText("/documents?kind=vault&file=" + encodeURIComponent(doc.path));
  act(() => removeTodo(getTodos()[0].id));
  expect((await buildPrep("Atlas check-in")).followUps).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: /Add again/ }));
  expect(getTodos()[0].text).toBe(text);
});

it("tells who from what", () => {
  expect(actionParts("[ ] **Robin** → test **both** timers -> twice")).toEqual({ who: "Robin", text: "test both timers -> twice", ticked: false });
  expect(actionParts("Test the timer")).toEqual({ who: null, text: "Test the timer", ticked: false });
  expect(actionParts("Robin →")).toEqual({ who: "Robin", text: "Robin →", ticked: false });
  expect(actionParts("[x] **Me** -> send it")).toEqual({ who: "Me", text: "send it", ticked: true });
  expect(actionParts("Rename a.mp4 -> b.mp4")).toEqual({ who: null, text: "Rename a.mp4 -> b.mp4", ticked: false });
});

it("matches a rewrite to the original task without reopening it", () => {
  const name = rel.replace("atlas", "road");
  const view = render(panel(name, text));
  const brief = screen.getByRole("region", { name: /Outstanding/ });
  fireEvent.click(within(brief).getByRole("button", { name: /Add to my list/ }));
  const id = getTodos()[0].id;
  fireEvent.click(within(brief).getByRole("checkbox", { name: /Complete/ }));
  view.rerender(panel(name, "Me → share the deck"));
  fireEvent.click(screen.getByText("Match a reworded action"));
  fireEvent.change(screen.getByLabelText("Previous task"), { target: { value: id } });
  const next = screen.getByLabelText("New wording") as HTMLSelectElement;
  fireEvent.change(next, { target: { value: next.options[1].value } });
  fireEvent.click(screen.getByRole("button", { name: "Link to existing task" }));
  expect(getTodos()).toMatchObject([{ id, done: true, text: "Me → share the deck" }]);
  expect(screen.queryByText(/Outstanding follow-ups/)).toBeNull();
});

it("won’t follow a missing source or silently switch vaults", async () => {
  mocks.listVault.mockResolvedValue([]);
  const view = render(<MemoryRouter><TodoMeetingLink source={source} /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
  await waitFor(() => expect(mocks.error).toHaveBeenCalledOnce());
  mocks.settings.vaultDir = "D:/other";
  view.rerender(<MemoryRouter><TodoMeetingLink source={source} /></MemoryRouter>);
  expect(screen.queryByRole("button")).toBeNull();
  expect(mocks.readVaultFile).not.toHaveBeenCalled();
});

it("leaves action controls read-only in a snapshot", () => {
  mocks.snapshot = true;
  render(panel(rel.replace("atlas", "snapshot"), text));
  fireEvent.click(screen.getByRole("button", { name: "Add 1 to my list" }));
  expect(getTodos()).toEqual([]);
});

it("wires Calendar & tasks, the My list checkbox and the event’s Prep brief together", async () => {
  const task = "Me → Send new schedule";
  mocks.readVaultFile.mockResolvedValue(md(task));
  render(<MemoryRouter><DeckPage /></MemoryRouter>);
  fireEvent.click(await screen.findByRole("button", { name: /^atlas/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Add 1 to my list" }));
  const box = screen.getByRole<HTMLInputElement>("checkbox", { name: "Send new schedule" });
  fireEvent.click(box);
  expect(screen.getByRole("checkbox", { name: "Reopen: Send new schedule" })).toBeTruthy();
  fireEvent.click(box);
  fireEvent.click(screen.getAllByText("Atlas review").at(-1)!);
  fireEvent.click(await screen.findByRole("button", { name: "Prepare from my notes" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: "Complete: Send new schedule" }));
  expect(box.checked).toBe(true);
  expect(screen.queryByText(/Outstanding follow-ups/)).toBeNull();
});
