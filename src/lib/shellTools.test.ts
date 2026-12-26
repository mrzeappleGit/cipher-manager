import { beforeEach, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({
  search: vi.fn(),
  listProjects: vi.fn(),
  getDocuments: vi.fn(),
  getSkills: vi.fn(),
  readVaultFile: vi.fn(),
  writeVaultFile: vi.fn(),
  listUserScripts: vi.fn(),
  runUserScript: vi.fn(),
}));
const config = vi.hoisted(() => ({
  value: { vaultDir: "C:\\Vault", haUrl: "", haToken: "", hiddenTags: [] as string[], actingMode: true },
}));
const todos = vi.hoisted(() => ({
  list: [] as Array<{ id: string; text: string; done: boolean; createdAt: number }>,
  toggle: vi.fn(),
}));

vi.mock("../api", () => ({ api: backend, isTauri: () => false }));
vi.mock("./settings", () => ({ getSettings: () => config.value }));
vi.mock("./deckStore", () => ({ addTodo: vi.fn(), getTodos: () => todos.list, toggleTodo: todos.toggle }));
vi.mock("../components/DeckReminders", () => ({ fetchDeck: vi.fn() }));
vi.mock("./jobs", () => ({ startJob: vi.fn() }));
vi.mock("./meetingRec", () => ({ startMeetingRecording: vi.fn(), stopMeetingRecording: vi.fn() }));
vi.mock("./prep", () => ({ buildPrep: vi.fn() }));
const notes = vi.hoisted(() => ({ root: "" }));
vi.mock("./recall", () => ({ recallAnswer: vi.fn(), notesRoot: () => notes.root }));

import { homeTier, tierOf, TOOLS_BY_NAME } from "./shellTools";

const tool = (name: string) => TOOLS_BY_NAME.get(name)!;

it("keeps shell matches and reports only safe source labels for incomplete searches", async () => {
  backend.search.mockRejectedValue(new Error("private detail"));
  backend.getDocuments.mockResolvedValue({ plans: [], memory: [] });
  backend.listProjects.mockResolvedValue([]);
  backend.getSkills.mockResolvedValue([{ id: "atlas", name: "Atlas export", description: "Example" }]);
  const search = tool("search").run;
  const partial = await search({ query: "Atlas" });
  expect(partial).toContain("[skill] Atlas export");
  expect(partial).toContain("Sessions (failed)");
  expect(partial).toContain("Notes (missing)");
  expect(partial).not.toMatch(/private detail|Files|Apps|Screenshots|Nothing found/);
  await expect(search({ query: "Atlas", scope: "session" })).resolves.toMatch(/Search incomplete/);
  await expect(search({ query: "Atlas", scope: "project" })).resolves.toMatch(/Nothing found/);
});

beforeEach(() => {
  backend.readVaultFile.mockReset().mockResolvedValue("# note");
  backend.writeVaultFile.mockReset().mockResolvedValue(undefined);
  backend.listUserScripts.mockReset();
  backend.runUserScript.mockReset().mockResolvedValue("");
  todos.toggle.mockReset();
});

it("asks before door, lock, garage and alarm commands", () => {
  expect(homeTier("unlock the front door")).toBe("confirm");
  expect(homeTier("open the garage")).toBe("confirm");
  expect(homeTier("open the doors")).toBe("confirm");
  expect(homeTier("disarm the alarms")).toBe("confirm");
  expect(homeTier("open the gate")).toBe("confirm");
  expect(homeTier("is the front door locked")).toBe("confirm");
  expect(homeTier("turn off the office lights")).toBe("act");
  expect(homeTier("block out the afternoon")).toBe("act");
  expect(tierOf(tool("home"), { command: "arm the alarm" })).toBe("confirm");
});

it("saves a note as its own dated file under output/notes", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 13, 16, 30, 5));
  try {
    const out = await tool("save_note").run({ text: "Keep overlays teal and blue.", title: "Brand colour" });
    const rel = "output/notes/2026-12-13-163005-brand-colour.md";
    expect(out).toContain(rel);
    const [dir, path, body] = backend.writeVaultFile.mock.calls[0];
    expect([dir, path]).toEqual(["C:\\Vault", rel]);
    expect(body).toMatch(/^---\ntype: note\ncreated: \S+\n---\n# Brand colour\n\nKeep overlays teal and blue\.\n$/);
    // No title: the first words name the file; punctuation never reaches the filename.
    await tool("save_note").run({ text: "Ask Rob: what's the Q1 budget?? And when is it due, roughly." });
    expect(backend.writeVaultFile.mock.calls[1][1]).toBe("output/notes/2026-12-13-163005-ask-rob-what-s-the-q1-budget-and-when.md");
    await tool("save_note").run({ text: "日本語のメモ" });
    expect(backend.writeVaultFile.mock.calls[2][1]).toBe("output/notes/2026-12-13-163005-note.md");
    await expect(tool("save_note").run({ text: "  " })).rejects.toThrow("text is required");
    expect(tierOf(tool("save_note"), {})).toBe("act");
  } finally {
    vi.useRealTimers();
  }
});

it("reads vault-relative and absolute note paths", async () => {
  await tool("read_note").run({ path: "output/briefs/brief.md" });
  expect(backend.readVaultFile).toHaveBeenLastCalledWith("C:\\Vault", "C:\\Vault\\output\\briefs\\brief.md");
  await tool("read_note").run({ path: "C:\\Vault\\people\\ana.md" });
  expect(backend.readVaultFile).toHaveBeenLastCalledWith("C:\\Vault", "C:\\Vault\\people\\ana.md");
  // A wider notes folder widens what may be read; relative paths still mean the vault.
  notes.root = "C:\\Notes";
  await tool("read_note").run({ path: "C:\\Notes\\Work\\todo.md" });
  expect(backend.readVaultFile).toHaveBeenLastCalledWith("C:\\Notes", "C:\\Notes\\Work\\todo.md");
  await tool("read_note").run({ path: "output/briefs/brief.md" });
  expect(backend.readVaultFile).toHaveBeenLastCalledWith("C:\\Vault", "C:\\Vault\\output\\briefs\\brief.md");
  notes.root = "";
});

it("completes a to-do by id and rejects unknown ids", async () => {
  todos.list = [{ id: "td1", text: "Ship it", done: false, createdAt: 0 }];
  await expect(tool("complete_todo").run({ id: "td1" })).resolves.toBe("Marked done: Ship it");
  expect(todos.toggle).toHaveBeenCalledWith("td1");
  await expect(tool("complete_todo").run({ id: "nope" })).rejects.toThrow(/get_todos/);
});

it("matches scripts by spoken name and never from an empty one", async () => {
  backend.listUserScripts.mockResolvedValue(["backup-nas.ps1", "backup-photos.bat"]);
  await expect(tool("run_script").run({ name: "" })).rejects.toThrow();
  await expect(tool("run_script").run({ name: "backup nas" })).resolves.toBe("Ran backup-nas.ps1.");
  expect(backend.runUserScript).toHaveBeenCalledWith("backup-nas.ps1");
  backend.runUserScript.mockReset();
  await expect(tool("run_script").run({ name: "backup" })).rejects.toThrow(/several/);
  expect(backend.runUserScript).not.toHaveBeenCalled();
  backend.runUserScript.mockReset();
  backend.runUserScript.mockResolvedValue("backup complete");
  await expect(tool("run_script").run({ name: "photos" })).rejects.toThrow(/Did you mean backup-photos\.bat/);
  expect(backend.runUserScript).not.toHaveBeenCalled();
  backend.runUserScript.mockReset();
  backend.runUserScript.mockResolvedValue("backup complete");
  await expect(tool("run_script").run({ name: "backup-photos" })).resolves.toBe("Ran backup-photos.bat. Output:\nbackup complete");
  expect(backend.runUserScript).toHaveBeenCalledWith("backup-photos.bat");
  backend.runUserScript.mockReset();
  await expect(tool("run_script").run({ name: "!!!" })).rejects.toThrow(/name is required/);
  expect(backend.runUserScript).not.toHaveBeenCalled();
});
