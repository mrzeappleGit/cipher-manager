import { expect, it, vi } from "vitest";
const snapshot = vi.hoisted(() => vi.fn());
vi.mock("../api", () => ({ api: { pushCloudSnapshot: snapshot } }));
vi.mock("./settings", () => ({ getSettings: () => ({ sshHost: "test", snapshotRemotePath: "test", icsUrls: [] }) }));
vi.mock("./secrets", () => ({ keyConfigured: () => false, keyRef: () => "" }));
vi.mock("./ntfy", () => ({ ntfyConfigured: () => false, pushPhone: vi.fn() }));
vi.mock("./toast", () => ({ notify: { error: vi.fn(), success: vi.fn() } }));
vi.mock("./deckStore", () => ({ getTodos: () => [{
  id: "td", text: "Review notes", done: true, createdAt: 1, meeting: { rel: "private.md", title: "Meeting" },
  actionId: "opaque", aliases: ["other"],
}] }));
vi.mock("./missions", () => ({ getMissions: () => [] }));
import { pushCloudSnapshotNow, slimJobs, slimMissions, vaultSyncProblem, withTaskDetail } from "./cloudSync";
import type { DeckDashboard, DeckTask, Job } from "../types";
import type { Mission } from "./missions";

it("keeps source metadata and action identifiers out of snapshot tasks", async () => {
  await pushCloudSnapshotNow(false);
  expect(snapshot.mock.calls[0][0].todos).toEqual([{ id: "td", text: "Review notes", done: true, createdAt: 1 }]);
});

it("vaultSyncProblem reports only real problems", () => {
  expect(vaultSyncProblem({ ok: true, message: "Backed up 3 files" })).toBeNull();
  expect(vaultSyncProblem({ ok: true, message: "Backed up. cloud mirror push failed: no route" })).toBe("cloud mirror push failed: no route");
  expect(vaultSyncProblem({ ok: false, error: new Error("git exploded") })).toBe("git exploded");
  expect(vaultSyncProblem({ ok: false, error: "plain" })).toBe("plain");
  expect(vaultSyncProblem({ ok: false, error: new Error("vault sync timed out") })).toBe("vault sync timed out");
});

const job = (output: string): Job => ({
  id: "j1", skill: "s", label: "L", status: "done", output, exitCode: 0, cwd: null, startedAt: "t0", finishedAt: "t1",
});

it("slimJobs keeps short text and the tail of long output", () => {
  const short = job("short");
  expect(slimJobs([short])).toEqual([short]);
  const long = "a".repeat(6000) + "b".repeat(4000);
  const [out] = slimJobs([job(long)]);
  expect(out.output).toHaveLength(4001);
  expect(out.output.startsWith("…")).toBe(true);
  expect(out.output.endsWith("b".repeat(4000))).toBe(true);
  expect(out.id).toBe("j1");
});

it("slimMissions trims run and source text, leaves the rest, and does not mutate", () => {
  const m: Mission = {
    id: "m1", title: "T", objective: "O", cwd: "c", engine: "claude", plan: [{ id: "p", text: "x", done: false }],
    sources: [{ id: "s1", kind: "vault", title: "S", href: "h", text: "z".repeat(10_000) }],
    status: "active", reviewNote: "", createdAt: "a", updatedAt: "b",
    runs: [{ requestId: "r", status: "done", startedAt: "a", prompt: "p".repeat(9000), engine: "claude", cwd: "c", output: "o".repeat(9000) }],
  };
  const before = JSON.stringify(m);
  const [out] = slimMissions([m]);
  expect(JSON.stringify(m)).toBe(before);
  expect(out.runs[0].output).toHaveLength(4001);
  expect(out.runs[0].prompt).toHaveLength(4001);
  expect(out.sources[0].text).toHaveLength(4001);
  const restore = structuredClone(out);
  restore.runs[0].output = m.runs[0].output;
  restore.runs[0].prompt = m.runs[0].prompt;
  restore.sources[0].text = m.sources[0].text;
  expect(restore).toEqual(m);
  const short = { ...m, runs: [], sources: [] };
  expect(slimMissions([short])).toEqual([short]);
});

it("withTaskDetail attaches trimmed detail to the first 30 live tasks and survives failures", async () => {
  const tasks = Array.from({ length: 32 }, (_, i) => ({ id: String(i), name: `t${i}` }) as DeckTask);
  const deck = { events: [], tasks, source: "", live: true, tasksLive: true } as unknown as DeckDashboard;
  const fetchDetail = vi.fn(async (gid: string) => {
    if (gid === "1") throw new Error("HTTP 429");
    return {
      notes: "n".repeat(5000),
      comments: Array.from({ length: 12 }, (_, i) => ({ author: "A", text: `c${i}`, createdAt: null })),
      subtasks: [],
      attachments: [],
    };
  });
  const out = await withTaskDetail(deck, fetchDetail);
  expect(fetchDetail).toHaveBeenCalledTimes(30);
  expect(out.tasks[0].detail?.notes).toHaveLength(4001);
  expect(out.tasks[0].detail?.comments.map((c) => c.text)).toEqual(Array.from({ length: 10 }, (_, i) => `c${i + 2}`));
  expect(out.tasks[29].detail).toBeDefined();
  expect(out.tasks[1].detail).toBeUndefined();
  expect(out.tasks[31].detail).toBeUndefined();
  expect(tasks[0].detail).toBeUndefined(); // input untouched

  const sample = { ...deck, tasksLive: false };
  expect(await withTaskDetail(sample, fetchDetail)).toBe(sample);
  expect(fetchDetail).toHaveBeenCalledTimes(30);
});
