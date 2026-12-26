import { expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import { createElement } from "react";
import { ContinuityRunner } from "../../components/continuity/Controls";
import { api } from "../../api";
import { fetchDeck, liveDeckAt } from "../../components/DeckReminders";
import type { DeckDashboard } from "../../types";
import type { Mission } from "../missions";
import { ContinuityClient, dispatch, MissionProjection, projectContext, type Snapshot } from "./client";

function snapshot(enabled: boolean, generation = 1, paused = false): Snapshot {
  return { generation, paused, sources: { tasks: { enabled } }, checkpoints: [], unassigned: [] } as unknown as Snapshot;
}

it("confirms only the displayed note review even if the preview changes during refresh", async () => {
  const preview = { source: "meetings", token: "first", files: ["C:/fixtures/one.md"] };
  const before = { ...snapshot(true), noteReview: preview };
  const after = { ...snapshot(true, 2), noteReview: { ...preview, token: "second", files: ["C:/fixtures/late.md"] } };
  const control = vi.fn(async () => snapshot(true, 3));
  const client = new ContinuityClient(() => true, {
    continuityRead: async () => before, continuityRefresh: async () => after, continuityControl: control,
  });
  await client.read();
  await client.refresh(() => ({}));
  await expect(client.dispatch({ type: "confirmNotes", source: "meetings", token: preview.token })).rejects.toBeDefined();
  expect(control).not.toHaveBeenCalled();
  await client.dispatch({ type: "confirmNotes", source: "meetings", token: "second" });
  expect(control).toHaveBeenCalledWith({ generation: 2, type: "confirmNotes", source: "meetings", token: "second" });
});

it("disabled_and_web", async () => {
  const bridge = {
    continuityRead: vi.fn(async () => snapshot(false)),
    continuityControl: vi.fn(async () => snapshot(false)),
    continuityRefresh: vi.fn(async () => snapshot(false)),
  };
  const web = new ContinuityClient(() => false, bridge);
  const inputs = vi.fn(() => ({}));
  await web.read();
  await web.refresh(inputs);
  await expect(web.dispatch({ type: "pause", paused: true })).rejects.toBeDefined();
  expect(bridge.continuityRead).not.toHaveBeenCalled();
  expect(bridge.continuityControl).not.toHaveBeenCalled();
  const desktop = new ContinuityClient(() => true, bridge);
  await desktop.read();
  await desktop.refresh(inputs);
  expect(inputs).not.toHaveBeenCalled();
  expect(bridge.continuityRefresh).not.toHaveBeenCalled();
});

it("stale_refresh_and_idle: late responses cannot undo pause", async () => {
  let finish!: (s: Snapshot) => void;
  const client = new ContinuityClient(() => true, {
    continuityRead: async () => snapshot(true),
    continuityControl: async () => snapshot(true, 2, true),
    continuityRefresh: () => new Promise(resolve => { finish = resolve; }),
  });
  await client.read();
  const late = client.refresh(() => ({}));
  await client.dispatch({ type: "pause", paused: true });
  finish(snapshot(true, 2));
  await late;
  expect(client.get()?.paused).toBe(true);
});

it("revokes two different grants immediately while native confirmation waits, ignoring late snapshots", async () => {
  const scope = {
    projectId: "studio", operation: "handoff" as const, folderId: "private-review" as const,
    trigger: { type: "daily" as const, minute: 600 }, sources: ["codex"], expiresAt: 1900000000000, runLimit: 1,
  };
  const grants = ["a", "b"].map((id, i) => ({
    id, revision: i + 1, remaining: 1, createdAt: 1800000000000, scope: { ...scope, projectId: id },
  }));
  const before = { ...snapshot(true, 2), grants };
  const pending: ((s: Snapshot) => void)[] = [];
  const control = vi.fn<typeof api.continuityControl>(() => new Promise(resolve => pending.push(resolve)));
  const client = new ContinuityClient(() => true, {
    continuityRead: async () => before, continuityRefresh: vi.fn(), continuityControl: control,
  });
  await client.read();
  const enable = client.dispatch({ type: "enableGrant", scope });
  const first = client.dispatch({ type: "revokeGrant", id: "a" });
  const second = client.dispatch({ type: "revokeGrant", id: "b" });
  const results = Promise.allSettled([enable, first, second]);
  expect(control.mock.calls.map(([change]) => change)).toEqual([
    { type: "enableGrant", scope, generation: 2 },
    { type: "revokeGrant", id: "a", generation: 2 },
    { type: "revokeGrant", id: "b", generation: 2 },
  ]);
  pending[2]({ ...snapshot(true, 5), grants: [] });
  await second;
  expect(client.get()?.grants).toEqual([]);
  await expect(client.dispatch({ type: "pause", paused: false })).rejects.toThrow(/busy/);
  expect(client.getNotice()).toMatch(/busy/);
  pending[1]({ ...snapshot(true, 4), grants: [grants[1]] });
  await first;
  pending[0]({ ...before, generation: 3 });
  await results;
  expect(client.get()?.generation).toBe(5);
  expect(client.get()?.grants).toEqual([]);
});

it("lets pause interrupt a pending write and a late failed read without losing the paused state", async () => {
  let finish!: (s: Snapshot) => void;
  let fail!: (error: unknown) => void;
  const control = vi.fn<typeof api.continuityControl>()
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(snapshot(true, 3, true))
    .mockResolvedValueOnce(snapshot(true, 4))
    .mockResolvedValueOnce(snapshot(true, 5, true));
  const client = new ContinuityClient(() => true, {
    continuityRead: vi.fn().mockResolvedValueOnce(snapshot(true))
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; })),
    continuityRefresh: vi.fn(), continuityControl: control,
  });
  await client.read();
  const write = client.dispatch({ type: "retention", days: 3 });
  await client.dispatch({ type: "pause", paused: true });
  finish(snapshot(true, 2));
  await write;
  expect(client.get()?.paused).toBe(true);
  await client.dispatch({ type: "pause", paused: false });
  const read = client.read();
  await client.dispatch({ type: "pause", paused: true });
  fail("late error");
  await read;
  expect(client.get()?.paused).toBe(true);
  expect(client.getNotice()).toBe("");
});

it("conflicts reload without replaying destructive controls", async () => {
  const control = vi.fn(async () => { throw "conflict"; });
  const client = new ContinuityClient(() => true, {
    continuityRead: vi.fn().mockResolvedValueOnce(snapshot(true)).mockResolvedValue(snapshot(true, 4)),
    continuityControl: control,
    continuityRefresh: vi.fn(),
  });
  await client.read();
  await expect(client.dispatch({ type: "forget", scope: { type: "time", start: 1, end: 2 } })).rejects.toBeDefined();
  expect(control).toHaveBeenCalledTimes(1);
  expect(client.get()?.generation).toBe(4);
});

it("coalesces a queued explicit save with the latest Deck input exactly once", async () => {
  let finish!: (s: Snapshot) => void;
  const refresh = vi.fn<typeof api.continuityRefresh>()
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(snapshot(true, 3))
    .mockResolvedValueOnce(snapshot(true, 4));
  const client = new ContinuityClient(() => true, {
    continuityRead: async () => snapshot(true),
    continuityControl: vi.fn(),
    continuityRefresh: refresh,
  });
  await client.read();
  const first = client.refresh(() => ({}));
  const save = client.refresh(() => ({}), true);
  const latest = { tasks: { live: true as const, fetchedAt: 1800000000000, items: [] } };
  const update = client.refresh(() => latest);
  finish(snapshot(true, 2));
  await Promise.all([first, save, update]);
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenLastCalledWith({ generation: 2, remember: true, input: latest });
  await client.refresh(() => ({}));
  expect(refresh).toHaveBeenLastCalledWith({ generation: 3, remember: false, input: {} });
});

it("omits private mission bodies and requires observed acceptance", () => {
  const now = 1800000000000;
  const stamp = (n: number) => new Date(now + n).toISOString();
  const m = {
    id: "m1", projectId: "linked", createdAt: stamp(0), updatedAt: stamp(10), plan: [],
    objective: "Check export", status: "review", reviewNote: "private details",
    runs: [{ requestId: "r1", status: "done", prompt: "private prompt", output: "private output", finishedAt: stamp(9) }],
  } as unknown as Mission;
  const projection = new MissionProjection();
  const changes = projection.update([m, { ...m, id: "m2", status: "draft" }, { ...m, id: "m3", projectId: undefined }]);
  expect(changes.map(c => c.kind)).toEqual(["goal", "review", "exit"]);
  expect(JSON.stringify(changes)).not.toContain("private");
  const accepted: Mission = { ...m, status: "complete", updatedAt: stamp(20) };
  expect(projection.update([accepted]).find(c => c.kind === "accepted")?.at).toBe(now + 20);
  expect(projection.update([{ ...accepted, updatedAt: stamp(30) }]).find(c => c.kind === "accepted")?.at).toBe(now + 20);
  expect(new MissionProjection().update([accepted]).some(c => c.kind === "accepted")).toBe(false);
});

it("on refresh failure hides the old agenda, reports stale and retries at the same generation", async () => {
  const start = snapshot(true);
  const refresh = vi.fn().mockRejectedValueOnce("unavailable").mockResolvedValueOnce(snapshot(true, 2));
  const client = new ContinuityClient(() => true, {
    continuityRead: async () => start, continuityRefresh: refresh, continuityControl: vi.fn(),
  });
  await client.read();
  await client.refresh(() => ({}));
  expect(client.get()?.recommendation.suggested).toBeNull();
  expect(client.get()?.sources.tasks.status).toBe("stale");
  await client.refresh(() => ({}));
  expect(refresh.mock.calls.map(([arg]) => arg.generation)).toEqual([1, 1]);
  expect(client.get()?.generation).toBe(2);
  expect(client.getNotice()).toBe("");
});

it("reapplies case-insensitive hidden tags before projecting the same live Deck", () => {
  const now = 1800000000000;
  const data = { live:true, tasksLive:true, tasks:[
    {id:"one", name:"Private", tags:["Hidden"], due:new Date(now).toISOString()},
    {id:"two", name:"Allowed", tags:[], due:new Date(now).toISOString()},
  ] } as unknown as DeckDashboard;
  expect(projectContext(snapshot(true), data, now, null, now, []).tasks?.items).toHaveLength(2);
  const filtered = projectContext(snapshot(true), data, now, null, now, ["hidden"]);
  expect(filtered.tasks?.items).toEqual([{id:"two",title:"Allowed",at:now}]);
  expect(JSON.stringify(filtered)).not.toContain("Private");
});

it("never treats cached Deck fallback with live flags as a fresh fetch", async () => {
  const now = 1800000000000;
  const data = { live: true, eventsAt: now, tasksLive: true, eventsLive: true, events: [], tasks: [
    { id: "task", name: "test", due: new Date(now).toISOString(), url: "hidden" },
  ] } as unknown as DeckDashboard;
  vi.spyOn(api, "getDeck").mockResolvedValue({ ...data, live: false });
  vi.spyOn(api, "loadAppState").mockResolvedValue(JSON.stringify(data));
  try {
    const fallback = await fetchDeck();
    expect(fallback.tasksLive).toBe(true);
    expect(liveDeckAt(fallback)).toBeUndefined();
    expect(projectContext(snapshot(true), fallback, undefined, null, now)).toEqual({});
    const enabled = projectContext(snapshot(true), data, now, null, now);
    expect(enabled.tasks?.items).toEqual([{ id: "task", title: "test", at: now }]);
    expect(enabled.calendar).toBeUndefined();
    expect(projectContext(snapshot(true), data, now - 600001, null, now).tasks?.items).toEqual([]);
  } finally { vi.restoreAllMocks(); }
});

it("polls enabled adapters every 30 seconds and stops on pause", async () => {
  vi.useFakeTimers({ now: 1800000000000 });
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  const active = snapshot(true);
  active.sources = { files: active.sources.tasks };
  vi.spyOn(api, "continuityRead").mockResolvedValue(active);
  vi.spyOn(api, "continuityControl").mockResolvedValue({ ...active, paused: true, generation: 4 });
  const refresh = vi.spyOn(api, "continuityRefresh").mockImplementation(async request => ({
    ...active, generation: request.generation + 1,
  }));
  const view = render(createElement(ContinuityRunner));
  try {
    await act(async () => {});
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(refresh).toHaveBeenLastCalledWith({ generation: 2, remember: false, input: {} });
    await act(async () => { await dispatch({ type: "pause", paused: true }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(refresh).toHaveBeenCalledTimes(2);
  } finally {
    view.unmount();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
