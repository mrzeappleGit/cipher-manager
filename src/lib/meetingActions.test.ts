import { beforeEach, expect, it, vi } from "vitest";
import { actionState, meetingActions, meetingPath, meetingSource, sameVault } from "./meetingActions";
import { myActions, parseMeetingNote, recordingNotePath, trackRecordedActions, withSummary, withTasks } from "./meetingRec";

const io = vi.hoisted(() => ({ raw: null as string | null, listVault: vi.fn(), readVaultFile: vi.fn() }));
vi.mock("../api", () => ({ api: {
  loadAppState: async (key: string) => key === "deck-todos" ? io.raw : null,
  saveAppState: async (key: string, raw: string) => { if (key === "deck-todos") io.raw = raw; },
  listVault: io.listVault, readVaultFile: io.readVaultFile,
} }));
vi.mock("./settings", () => ({ getSettings: () => ({ deckName: "Robin", asanaMe: "" }) }));

const vault = "C:/private-test-vault";
const rel = "output/meetings/2026-12-03 atlas.md";
const source = meetingSource(vault, rel, "Atlas", null);
const note = "# Atlas\n## Summary\n- Decided to ship\n**Action items:**\n- **Me** → Send plan.\n- James → Budget\n- Mel → Notes\n- Review list\n## Risks\n- Rain\n## Transcript\n- Me → raw speech\n";
async function load() {
  vi.resetModules();
  localStorage.clear();
  const store = await import("./deckStore");
  await store.todosReady;
  return store;
}
beforeEach(() => { io.raw = null; vi.clearAllMocks(); });

it("matches cosmetic changes but separates owners, numbers, negation, vaults and meetings", () => {
  const [action] = meetingActions(source, ["Me → send plan"]);
  const same = meetingSource("c:\\PRIVATE-test-vault\\", rel.replaceAll("/", "\\"), "New title", "today");
  expect(sameVault(same, vault)).toBe(true);
  expect(meetingActions(same, ["[ ] **Me** -> Send   plan.", "me=>send plan!", "None."]).map(a => a.id)).toEqual([action.id]);
  const others = [meetingSource("D:/else", rel, "Atlas", null), meetingSource(vault, rel.replace("03", "10"), "Atlas", null)];
  const ids = [...others.map(s => meetingActions(s, [action.text])[0]),
    ...meetingActions(source, [action.text, "Rob → send plan", "Me → send plan 2", "Me → do not send plan"])];
  expect(new Set(ids.map(a => a.id)).size).toBe(6);
  for (const path of ["../" + rel, "C:/" + rel, "output/meetings/../notes.md", rel + ".exe", "/"+rel]) {
    expect(meetingPath(path)).toBe("");
  }
});

it("imports only explicit tasks for me or without an owner, including older arrow-only lists", () => {
  const parts = parseMeetingNote(note.replaceAll("\n", "\r\n"));
  expect(parts.actions).toHaveLength(4);
  expect(myActions(parts.actions)).toEqual(["**Me** → Send plan.", "Review list"]);
  const legacy = "# Atlas\n## Summary\n- Good news\n- Robin -> send letter\n## Transcript\n";
  expect(parseMeetingNote(withTasks(legacy, ["Call", "Call"])).actions).toEqual(["Robin -> send letter", "Call"]);
  expect(parseMeetingNote("# Test\n## Summary\n- Topic\n- Decision\n").actions).toEqual([]);
});

it("keeps status through recording imports, reordered summaries, clearing done and a disk-only restart", async () => {
  const store = await load();
  expect(await trackRecordedActions(vault, rel, note)).toBe(2);
  const [first] = store.getTodos();
  store.toggleTodo(first.id);
  const next = withSummary(note, "Action items:\n- Review list\n- Me -> send plan");
  expect(await trackRecordedActions(vault, rel, next)).toBe(0);
  store.clearDoneTodos();
  const [action] = meetingActions(source, ["Me → Send plan"]);
  await vi.waitFor(() => expect(io.raw).toContain('"receipt":"done"'));
  expect(io.raw).not.toContain(vault);
  const after = await load();
  expect(await trackRecordedActions(vault, rel, next)).toBe(0);
  expect(after.getTodos().map(t => t.text)).toEqual(["Review list"]);
  expect(actionState(action, after.getMeetingRecords())).toBe("done");
  after.setMeetingDone(action, false);
  expect(after.getTodos().map(t => t.text)).toEqual([action.text, "Review list"]);
});

it("preserves plain tasks and requires an explicit same-note match or restore", async () => {
  const [action, rewrite] = meetingActions(source, ["Me → share deck", "Me → present slides"]);
  const [other] = meetingActions(meetingSource(vault, rel.replace("03", "06"), "Atlas", null), [rewrite.text]);
  const plain = { id: "legacy", text: action.text, done: true, createdAt: 1 };
  io.raw = JSON.stringify([plain]);
  const store = await load();
  expect(store.addMeetingActions([action, action])).toBe(1);
  const [task, legacy] = store.getTodos();
  expect(legacy).toEqual(plain);
  store.toggleTodo(task.id);
  expect(store.linkRewrittenAction(other, task.id)).toBe(false);
  expect(store.linkRewrittenAction(rewrite, task.id)).toBe(true);
  expect(store.getTodos()[0]).toMatchObject({ text: rewrite.text, done: true, id: task.id });
  store.setMeetingDone(rewrite, false);
  store.removeTodo(task.id);
  expect(store.getTodos()).toEqual([plain]);
  expect(store.getMeetingRecords()[0]).not.toHaveProperty("meeting");
  expect(actionState(action, store.getMeetingRecords())).toBe("removed");
  expect(store.addMeetingActions([action, rewrite])).toBe(0);
  expect(store.addMeetingActions([rewrite], true)).toBe(1);
  expect(actionState(action, store.getMeetingRecords())).toBe("open");
});

it("refuses to overwrite malformed saved state", async () => {
  io.raw = "[null]";
  const store = await load();
  expect(() => store.addMeetingActions(meetingActions(source, ["task"]))).toThrow();
  expect(() => store.clearDoneTodos()).toThrow();
  expect(io.raw).toBe("[null]");
});

it("separates same-day recordings and reuses only a matching recording", async () => {
  const second = rel.replace(".md", " (2).md");
  io.listVault.mockResolvedValue([{ name: rel, path: "first" }, { name: second, path: "second" }]);
  io.readVaultFile.mockImplementation(async (_: string, path: string) => "---\naudio: C:/audio/" + path + ".wav\n---\n");
  expect(await recordingNotePath(vault, "2026-12-03", "Atlas", "C:\\audio\\second.wav")).toBe(second);
  expect(await recordingNotePath(vault, "2026-12-03", "Atlas", "C:/audio/third.wav")).toBe(rel.replace(".md", " (3).md"));
});
