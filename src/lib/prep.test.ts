import { beforeEach, expect, it, vi } from "vitest";
import { meetingActions, meetingSource, type MeetingAction } from "./meetingActions";
import type { Todo } from "./deckStore";
import { buildPrep } from "./prep";

const backend = vi.hoisted(() => ({ listVault: vi.fn(), readVaultFile: vi.fn() }));
const records: Todo[] = [];
vi.mock("../api", () => ({ api: backend }));
vi.mock("./settings", () => ({ getSettings: () => ({ vaultDir: "C:/vault" }) }));
vi.mock("./recall", () => ({ vaultRecall: async () => ({ hits: [] }) }));
vi.mock("./deckStore", () => ({
  requireTodos: () => {},
  getTodos: () => records.filter((t) => !t.receipt), getMeetingRecords: () => records, todosReady: Promise.resolve(),
}));

const latest = "output/meetings/2026-09-07 atlas.md";
const old = "output/meetings/2026-08-01 atlas.md";
const person = "output/people/rob.md";
const file = (name: string, title = "Atlas", vault = "C:/vault") => meetingSource(vault, name, title, null);
const note = (title: string, ...items: string[]) =>
  `# ${title}\n## Summary\n- Shipping on Friday\n**Action items:**\n${items.map((x) => "- " + x).join("\n")}\n## Transcript\n`;
function track(action: MeetingAction, extra: Partial<Todo> = {}) {
  records.push({ id: "td-" + action.id, meeting: action.source, text: action.text, actionId: action.id,
    done: false, createdAt: 0, ...extra });
}
function vault(docs: Record<string, string>) {
  backend.listVault.mockResolvedValue(Object.keys(docs).map((name) => ({
    name: name.replaceAll("/", "\\"), path: "C:/vault/" + name,
    modified: name === old ? "2026-10-10" : "2026-09-09",
  })));
  backend.readVaultFile.mockImplementation(async (_: string, path: string) => docs[path.slice("C:/vault/".length)]);
}
beforeEach(() => {
  records.length = 0;
  vi.clearAllMocks();
});

it("keeps only outstanding work across summaries and folds linked rewrites into one task", async () => {
  const [done, removed, open, rewrite] = meetingActions(file(latest), [
    "Rob → email", "Rob → archive", "Me → share draft", "Me → send draft",
  ]);
  track(done, { done: true, receipt: "done", meeting: undefined, text: "" });
  track(removed, { done: true, receipt: "removed", meeting: undefined, text: "" });
  track(open, { text: rewrite.text, aliases: [rewrite.id] });
  track(meetingActions(file(old), ["Me → still pending"])[0]);
  track(meetingActions(file(old, "Atlas", "D:/other"), ["Private"])[0]);
  track(meetingActions(file("output/meetings/atlasian.md", "Atlasian weekly"), ["Unrelated"])[0]);
  vault({
    [old]: note("Atlas", "Rewritten with different tasks"),
    [latest]: note("Atlas", done.text, removed.text, rewrite.text, "Rob → order flowers"),
    [person]: "## Action items\n- Rob → email — [[2026-09-07 atlas]]\n## Meetings",
  });

  const prep = await buildPrep("Weekly Atlas with Rob");
  expect(prep.lastMeeting).toMatchObject({ rel: latest, summary: "- Shipping on Friday" });
  expect(prep.followUps.map((a) => a.text)).toEqual([rewrite.text, "Rob → order flowers", "Me → still pending"]);
  expect(prep.people[0].actions).toEqual(["Rob → order flowers"]);
  expect(backend.readVaultFile).toHaveBeenCalledTimes(2);
});

it("resolves legacy links to current actions without trusting stale labels, checkboxes or owners", async () => {
  const rel = "output/meetings/budget.md";
  const action = meetingActions(file(rel, "Budget"), ["Rob → revise budget"])[0];
  track(action, { done: true });
  vault({
    [rel]: note("Budget", action.text, "Rob → invite Sue", "Sue → write report"),
    [person]: "## Action items\n- Rob → Old text — [[budget]] (2026-03-24)\n- [x] Rob → invite Sue — [[budget]]\n## Meetings",
  });
  const first = await buildPrep("Rob 1:1");
  expect(first.followUps.map((a) => a.text)).toEqual(["Rob → invite Sue"]);
  expect(first.lastMeeting).toBeNull();
  records[0].done = false;
  expect((await buildPrep("Rob 1:1")).people[0].actions).toEqual([action.text, "Rob → invite Sue"]);
});

it("requires unambiguous listed sources and scopes completion to the full path and vault", async () => {
  const a = "output/meetings/a/sprint.md";
  const b = "output/meetings/b/sprint.md";
  const text = "Rob → send agenda";
  track(meetingActions(file(a, "Sprint"), [text])[0], { done: true });
  track(meetingActions(file(b, "Sprint", "D:/other"), [text])[0], { done: true });
  vault({
    [a]: note("Sprint", text), [b]: note("Sprint", text),
    [person]: `## Action items\n- ${text} — [[sprint]]\n- ${text} — [[../outside]]\n- ${text} — [[output/meetings/b/sprint]]\n`,
  });
  const prep = await buildPrep("1:1 with Rob");
  expect(prep.followUps.map((action) => action.source.rel)).toEqual([b]);
  expect(backend.readVaultFile.mock.calls.map(([, path]) => path)).toEqual(["C:/vault/" + person, "C:/vault/" + b]);
});

it("keeps decisions but excludes owner-only action lines from historical summaries", async () => {
  vault({ [latest]: "# Atlas\n## Summary\n- Decided to launch\n- Rob → report results\n## Transcript\n" });
  track(meetingActions(file(latest), ["Rob → report results"])[0], { done: true });
  const prep = await buildPrep("Atlas");
  expect(prep.lastMeeting?.summary).toBe("- Decided to launch");
  expect(prep.followUps).toEqual([]);
});

it("carries my tracked work into a 1:1 only for verified shared meetings", async () => {
  const shared = "output/meetings/budget.md";
  const stale = "output/meetings/accounts.md";
  track(meetingActions(file(shared, "Budget"), ["Me → send Rob the numbers"])[0]);
  track(meetingActions(file(stale, "Accounts"), ["Me → unrelated"])[0]);
  vault({
    [shared]: note("Budget") + "**Rob:** Thanks!",
    [stale]: note("Accounts") + "**Robert:** Welcome!",
    [person]: "## Meetings\n- [[budget]] — Budget\n- [[accounts]] — Accounts",
  });
  const prep = await buildPrep("Rob 1:1");
  expect(prep.followUps.map((a) => a.source.rel)).toEqual([shared]);
  expect(prep.people[0].actions).toEqual([]);
});
