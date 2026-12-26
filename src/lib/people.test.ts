import { expect, it, vi } from "vitest";
import { addMeetingActions, clearDoneTodos, getTodos, removeTodo, setMeetingDone, todosReady } from "./deckStore";
import { meetingActions, meetingSource } from "./meetingActions";
import { matchingPeoplePages, rebuildPeoplePages } from "./people";

const backend = vi.hoisted(() => ({
  listVault: vi.fn(), readVaultFile: vi.fn(), writeVaultFile: vi.fn(),
  loadAppState: async () => null, saveAppState: async () => {},
}));
vi.mock("../api", () => ({ api: backend }));
vi.mock("./settings", () => ({ getSettings: () => ({ vaultDir: "C:/vault", deckName: "", asanaMe: "" }) }));

it("projects completed, removed and open actions with source-specific wiki links on rebuild", async () => {
  await todosReady;
  const vault = "C:/vault";
  const rel = "output/meetings/team/sync.md";
  const other = "output/meetings/project/sync.md";
  const source = meetingSource(vault, rel, "Atlas", null);
  const [done, removed] = meetingActions(source, ["Rob → send agenda", "Rob → cancel lunch"]);
  addMeetingActions([done, removed]);
  setMeetingDone(done, true);
  clearDoneTodos();
  removeTodo(getTodos().find((t) => t.actionId === removed.id)!.id);
  backend.listVault.mockResolvedValue([rel, other].map((path) => ({ name: path.replaceAll("/", "\\"), path: vault + "/" + path })));
  backend.readVaultFile.mockImplementation(async (_: string, path: string) =>
    `# Atlas\n## Summary\nAction items:\n- ${done.text}\n- Me → respond\n${path.endsWith(rel) ? "- " + removed.text : ""}\n## Transcript\n`
  );
  expect(await rebuildPeoplePages(vault)).toBe(1);
  expect(backend.writeVaultFile).toHaveBeenCalledTimes(1);
  const [dir, path, md] = backend.writeVaultFile.mock.calls[0];
  expect([dir, path]).toEqual([vault, "output/people/rob.md"]);
  expect(md).toContain("- [x] Rob → send agenda — [[output/meetings/team/sync]]");
  expect(md).toContain("- [ ] Rob → send agenda — [[output/meetings/project/sync]]");
  expect(md).not.toContain(removed.text);
  expect(md).toContain("- [[output/meetings/team/sync]] — Atlas");
  expect(md).toContain("- [[output/meetings/project/sync]] — Atlas");
});

it("matches whole names and avoids ambiguous first names, generic terms and substrings", async () => {
  backend.listVault.mockResolvedValue(["rob", "sam-brown", "sam-green", "team"].map((slug) =>
    ({ name: "output/people/" + slug + ".md" })));
  expect(await matchingPeoplePages("Team weekly with Robert and Sam")).toEqual([]);
  expect((await matchingPeoplePages("Team weekly with Rob & Sam Brown")).map((p) => p.name)).toEqual(["rob", "sam brown"]);
});
