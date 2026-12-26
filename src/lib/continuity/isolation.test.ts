import { act, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ContinuityControls } from "../../components/continuity/Controls";
import { pushCloudSnapshotNow } from "../cloudSync";
import { flushSettings, setApiKey, setModel, setSettings } from "../settings";
import { send } from "../shell";
import { continuity, dispatch, type Snapshot } from "./client";

const canary = "LOCAL_ONLY_492";
const now = 1_800_000_000_000;
const source = { enabled: true, status: "fresh", canImport: false, needsReview: false, lastAt: now } as const;
function snapshot(generation = 1): Snapshot {
  return {
    generation, policyRevision: generation, paused: false, retentionDays: 7, exclusions: [],
    roots: [{ path: "C:/fixture", id: "p" }],
    links: [{ path: "C:/fixture/scene.blend", source: "foreground", id: "f", project: "p" }],
    sources: { foreground: source }, unassigned: [], checkpoints: [],
    recommendation: { current: null, suggested: null, alternatives: [], reason: "", warnings: [], deadlineWarning: false },
    refreshedFor: null,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now });
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke: vi.fn() });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

it("private_canary stays local during cloud sync and an ordinary chat turn", async () => {
  const logs = (["log", "info", "debug", "warn", "error"] as const)
    .map(level => vi.spyOn(console, level).mockImplementation(() => {}));
  const beacon = vi.fn(() => true);
  const http = vi.fn().mockRejectedValue(new Error("No network in fixtures"));
  vi.stubGlobal("fetch", http);
  vi.stubGlobal("navigator", { sendBeacon: beacon });
  const local = snapshot();
  local.links![0].path = "C:/fixture/" + canary + ".blend";
  local.recommendation.reason = canary;
  const invoke = vi.fn(async (name: string, args: Record<string, unknown>) => {
    switch (name) {
      case "continuity_read": return local;
      case "list_jobs": return [];
      case "sync_vault_git": return "fixture";
      case "list_vault": return [{ path: "public.md", name: "public" }];
      case "read_vault_file": return "PUBLIC_NOTE";
      case "ai_proxy": return { status: 200, body: JSON.stringify({
        content: [{ type: "text", text: "PUBLIC_REPLY" }], stop_reason: "end_turn",
      }) };
      case "load_app_state": return null;
      case "save_app_state": case "push_cloud_snapshot": return;
      default: throw new Error("Unexpected IPC: " + name + JSON.stringify(args));
    }
  });
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  await continuity.read();
  const view = render(createElement(ContinuityControls));
  expect(view.container.textContent).toContain(canary);
  expect(continuity.get()?.recommendation.reason).toBe(canary);
  view.unmount();
  setSettings({ cloudSyncEnabled: true, sshHost: "fixture", snapshotRemotePath: "/fixture/index.html",
    vaultDir: "C:/vault", provider: "anthropic" });
  setApiKey("anthropic", "synthetic");
  setModel("anthropic", "synthetic");
  await flushSettings();
  await pushCloudSnapshotNow(false);
  expect((await send("PUBLIC_QUESTION")).text).toBe("PUBLIC_REPLY");
  await vi.advanceTimersByTimeAsync(1000);
  const calls = (name: string) => invoke.mock.calls.filter(([cmd]) => cmd === name).map(([, args]) => args);
  expect(calls("sync_vault_git")).toEqual([{ dir: "C:/vault" }]);
  expect(calls("push_cloud_snapshot")).toHaveLength(1);
  expect(JSON.stringify(calls("push_cloud_snapshot")[0].extra)).toContain("PUBLIC_NOTE");
  expect(JSON.stringify(calls("ai_proxy"))).toContain("PUBLIC_QUESTION");
  const mirrored = calls("save_app_state");
  expect(mirrored.some(m => m.key === "settings")).toBe(true);
  expect(mirrored.some(m => m.key === "shell-thread" && String(m.json).includes("PUBLIC_REPLY"))).toBe(true);
  const syncedState = JSON.stringify([mirrored, localStorage, sessionStorage]);
  const serializedOutbound = JSON.stringify([invoke.mock.calls, http.mock.calls, beacon.mock.calls,
    logs.map(log => log.mock.calls)], (_, value) => value instanceof Error ? value.message : value);
  expect(serializedOutbound).not.toContain(canary);
  expect(syncedState).not.toContain(canary);
});

it("paused_race discards queued saves and stale replies across forget and re-enable", async () => {
  let finish!: (s: Snapshot) => void;
  let state = snapshot();
  const invoke = vi.fn(async (name: string, args: { control?: { paused?: boolean } }) => {
    if (name === "continuity_refresh") return new Promise<Snapshot>(resolve => { finish = resolve; });
    if (name === "continuity_control") state = { ...snapshot(state.generation + 1), paused: args.control?.paused ?? state.paused };
    return state;
  });
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  await continuity.read();
  const first = continuity.refresh(() => ({}));
  const queued = vi.fn(() => ({}));
  const save = continuity.refresh(queued, true);
  await dispatch({ type: "pause", paused: true });
  await continuity.refresh(queued);
  await dispatch({ type: "forget", scope: { type: "project", id: "p" } });
  await dispatch({ type: "pause", paused: false });
  finish({ ...snapshot(2), exclusions: [canary] });
  await Promise.all([first, save]);
  const savedAfterPause = invoke.mock.calls.filter(([name]) => name === "continuity_refresh").slice(1);
  expect(savedAfterPause).toHaveLength(0);
  expect(queued).not.toHaveBeenCalled();
  expect(continuity.get()?.generation).toBe(4);
  const reappearanceAfterForget = JSON.stringify(continuity.get()).includes(canary);
  expect(reappearanceAfterForget).toBe(false);
  const fresh = continuity.refresh(() => ({}));
  finish(snapshot(5));
  await fresh;
  expect(invoke.mock.calls.at(-1)?.[1]).toEqual({ request: { generation: 4, input: {}, remember: false } });
});

it("distinguishes unavailable, waiting and incomplete sources", async () => {
  const local = snapshot();
  local.sources.foreground = { ...source, status: "disconnected" };
  local.sources["vision-blender"] = { ...source, canInspect: true, status: "waiting" };
  local.sources["vision-premiere"] = { ...source, canInspect: true, status: "gap" };
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke: async () => local });
  await act(async () => { await continuity.read(); });
  const view = render(createElement(ContinuityControls));
  expect(view.getByText(/Source unavailable/)).toBeTruthy();
  expect(view.getByText(/Waiting for a linked window/)).toBeTruthy();
  expect(view.getByText(/Screenshot check failed/)).toBeTruthy();
  view.unmount();
});
