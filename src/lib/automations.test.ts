import { beforeEach, expect, it, vi } from "vitest";
import type { Automation } from "./automations";
import type { AuditEntry, Job } from "../types";
const launch = vi.hoisted(() => vi.fn());
const alerts = vi.hoisted(() => ({ desktop: vi.fn(), phone: vi.fn() }));
vi.mock("./jobs", () => ({ startJob: launch, launchJob: launch }));
vi.mock("./notify", () => ({ notifyDesktop: alerts.desktop }));
vi.mock("./ntfy", () => ({ pushPhone: alerts.phone }));
vi.mock("../api", () => ({ api: { loadAppState: async () => null, saveAppState: async () => {} } }));
beforeEach(() => {
  vi.resetModules(); localStorage.clear(); launch.mockReset();
  alerts.desktop.mockReset(); alerts.phone.mockReset();
  alerts.phone.mockResolvedValue(undefined); // real pushPhone always returns a Promise
});

it("marks a run only after launch acceptance and deduplicates concurrent launches", async () => {
  const store = await import("./automations");
  await store.automationsReady;
  store.addAutomation({ name: "Test", prompt: "Test", time: "09:00", enabled: true });
  const id = store.getAutomations()[0].id;
  launch.mockResolvedValueOnce(null);
  expect(await store.runAutomation(id)).toBeNull();
  expect(store.getAutomations()[0].lastRun).toBeNull();
  let accept!: (value: string) => void;
  launch.mockReturnValueOnce(new Promise<string>((resolve) => { accept = resolve; }));
  const pending = store.runAutomation(id);
  await Promise.resolve();
  expect(await store.runAutomation(id)).toBeNull();
  expect(store.getAutomations()[0].lastRun).toBeNull();
  accept("job-1");
  expect(await pending).toBe("job-1");
  expect(store.getAutomations()[0].lastRun).toBe(new Date().toDateString());
  expect(launch).toHaveBeenCalledTimes(2);
});

it("assigns different IDs to a batch created in the same millisecond", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(12345);
  try {
    const store = await import("./automations");
    await store.automationsReady;
    for (const name of ["First", "Second", "Third"]) {
      store.addAutomation({ name, prompt: name, time: "09:00", enabled: false });
    }
    const ids = store.getAutomations().map((a) => a.id);
    expect(new Set(ids).size).toBe(3);
    store.toggleAutomation(ids[1]);
    expect(store.getAutomations().map((a) => a.enabled)).toEqual([false, true, false]);
  } finally { now.mockRestore(); }
});

it.each(["disabled", "already run", "removed"])("rechecks %s automations after a pending launch preparation", async (change) => {
  const store = await import("./automations");
  await store.automationsReady;
  store.addAutomation({ name: "Due", prompt: "Test", time: "00:00", enabled: true });
  const id = store.getAutomations()[0].id;
  let release!: () => void;
  const preparing = new Promise<void>((resolve) => { release = resolve; });
  launch.mockImplementation(async (params) => { await preparing; return params.canLaunch() ? "job-1" : null; });
  const pending = store.runAutomation(id, { scheduled: true });
  await Promise.resolve();
  if (change === "disabled") store.toggleAutomation(id);
  else if (change === "already run") store.markRan(id, new Date().toDateString());
  else store.removeAutomation(id);
  release();
  expect(await pending).toBeNull();
});

it("keeps Run now available for disabled/already-run automations but skips them on the timer", async () => {
  const store = await import("./automations");
  await store.automationsReady;
  store.addAutomation({ name: "Manual", prompt: "Test", time: "00:00", enabled: false });
  const id = store.getAutomations()[0].id;
  store.markRan(id, new Date().toDateString());
  launch.mockImplementation(async (params) => params.canLaunch() ? "manual-job" : null);
  expect(await store.runAutomation(id, { scheduled: true })).toBeNull();
  expect(launch).not.toHaveBeenCalled();
  expect(await store.runAutomation(id)).toBe("manual-job");
});

it("checks scheduled ownership, days and valid times", async () => {
  const { automationDue } = await import("./automations");
  const now = new Date(2026, 8, 8, 9, 30);
  const a = { id: "fixture", name: "Fixture", prompt: "Test", enabled: true, time: "09:30", lastRun: null };
  expect(automationDue(a, now)).toBe(true);
  for (const patch of [{ system: true }, { days: [(now.getDay() + 1) % 7] }, { time: "09:31" }, { time: "99:99" }, { time: "09:NaN" }]) {
    expect(automationDue({ ...a, ...patch }, now)).toBe(false);
  }
});

it("backs off failed scheduled launches, parks after three, and clears on success", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date(2026, 8, 22, 8, 0));
    const store = await import("./automations");
    await store.automationsReady;
    store.addAutomation({ name: "Brief", prompt: "Test", time: "08:00", enabled: true });
    const id = store.getAutomations()[0].id;
    launch.mockRejectedValue(new Error("%1 is not a valid Win32 application"));

    expect(await store.runAutomation(id, { scheduled: true })).toBeNull();
    let a = store.getAutomations()[0];
    expect(a.fail).toMatchObject({ count: 1, error: "%1 is not a valid Win32 application" });
    expect(a.lastRun).toBeNull();
    expect(store.automationDue(a, new Date(2026, 8, 22, 8, 4))).toBe(false);
    expect(store.automationDue(a, new Date(2026, 8, 22, 8, 5))).toBe(true);

    vi.setSystemTime(new Date(2026, 8, 22, 8, 5));
    await store.runAutomation(id, { scheduled: true });
    a = store.getAutomations()[0];
    expect(a.fail?.count).toBe(2);
    expect(store.automationDue(a, new Date(2026, 8, 22, 8, 19))).toBe(false);

    vi.setSystemTime(new Date(2026, 8, 22, 8, 20));
    await store.runAutomation(id, { scheduled: true });
    a = store.getAutomations()[0];
    expect(a.fail?.count).toBe(3);
    expect(store.automationDue(a, new Date(2026, 8, 22, 23, 59))).toBe(false); // parked for the day
    expect(store.automationDue(a, new Date(2026, 8, 23, 8, 0))).toBe(true); // a new day starts clean

    // One alert when the streak starts, one when it parks; never per retry.
    expect(alerts.desktop).toHaveBeenCalledTimes(2);
    expect(alerts.desktop.mock.calls[0][0]).toBe("Brief couldn't launch");
    expect(alerts.desktop.mock.calls[1][0]).toBe("Brief gave up for today");
    expect(alerts.phone).toHaveBeenCalledTimes(2);

    // Run now ignores the backoff and a success clears the streak.
    launch.mockResolvedValue("job-9");
    expect(await store.runAutomation(id)).toBe("job-9");
    expect(store.getAutomations()[0].fail).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

it("summarizes each automation row's latest outcome", async () => {
  const { automationStatus } = await import("./automations");
  const now = new Date(2026, 8, 22, 12, 0);
  const at = (h: number, m: number, day = 22) => new Date(2026, 8, day, h, m).toISOString();
  const a: Automation = { id: "a", name: "Brief", prompt: "p", time: "08:00", enabled: true, lastRun: null };
  const row = (patch: Partial<AuditEntry> = {}): AuditEntry => ({
    id: "j", skill: "automation", label: "Brief", status: "done", exitCode: 0, cwd: null, prompt: "p",
    bin: "claude", args: "", startedAt: at(8, 0), finishedAt: at(8, 3), outputExcerpt: "", ...patch,
  });

  expect(automationStatus(a, [], [], { now })).toBeNull();
  expect(automationStatus(a, [row({ label: "Other" })], [], { now })).toBeNull();
  expect(automationStatus(a, [row({ filed: 3 })], [], { now })).toMatchObject({ text: "done 8:03 AM, 3 files", tone: "ok" });
  expect(automationStatus(a, [row({ filed: 1 })], [], { now })?.text).toBe("done 8:03 AM, 1 file");
  expect(automationStatus(a, [row({ filed: 0 })], [], { now })).toMatchObject({ text: "done 8:03 AM, no files", tone: "muted" });
  expect(automationStatus(a, [row({ startedAt: at(16, 0, 18), finishedAt: at(16, 2, 18) })], [], { now })?.text)
    .toBe("done Fri 4:02 PM, no files");
  expect(automationStatus(a, [row({ status: "failed", outputExcerpt: "· session started\n✗ boom\n\n" })], [], { now }))
    .toMatchObject({ text: "failed 8:03 AM: ✗ boom", tone: "bad" });
  expect(automationStatus(a, [row({ status: "canceled" })], [], { now })).toMatchObject({ text: "canceled 8:03 AM", tone: "muted" });
  // history is newest first; the newest matching row wins
  expect(automationStatus(a, [row({ status: "failed", outputExcerpt: "x" }), row({ filed: 2 })], [], { now })?.tone).toBe("bad");

  const running: Job = { id: "j2", skill: "automation", label: "Brief", status: "running", output: "",
    exitCode: null, cwd: null, startedAt: at(11, 59), finishedAt: null };
  expect(automationStatus(a, [row()], [running], { now })).toMatchObject({ text: "running", tone: "ok" });

  const fail = { day: now.toDateString(), count: 2, next: new Date(2026, 8, 22, 12, 15).getTime(),
    error: "%1 is not a valid Win32 application" };
  expect(automationStatus({ ...a, fail }, [row()], [], { now })).toMatchObject({
    text: "couldn't launch ×2, trying again at 12:15 PM: %1 is not a valid Win32 application", tone: "bad" });
  expect(automationStatus({ ...a, fail: { ...fail, count: 3 } }, [], [], { now })?.text)
    .toBe("couldn't launch ×3, waiting until tomorrow: %1 is not a valid Win32 application");
  // yesterday's failures don't mask today's history
  expect(automationStatus({ ...a, fail: { ...fail, day: "Mon Sep 21 2026" } }, [row({ filed: 1 })], [], { now })?.text)
    .toBe("done 8:03 AM, 1 file");
  expect(automationStatus(a, [row({ status: "interrupted" })], [], { now })).toMatchObject({ text: "interrupted 8:03 AM, completion unknown", tone: "warn" });
  // Windows files a task's runs under its slug, Run now under the name
  const weekly = { ...a, name: "Weekly Review!", system: true };
  expect(automationStatus(weekly, [row({ skill: "weekly-review", label: "weekly-review", filed: 1 })], [], { now })?.text).toBe("done 8:03 AM, 1 file");
  expect(automationStatus(weekly, [row({ label: "Weekly Review!", filed: 2 })], [], { now })?.text).toBe("done 8:03 AM, 2 files");
  expect(automationStatus({ ...weekly, system: false }, [row({ skill: "weekly-review", label: "weekly-review" })], [], { now })).toBeNull();
});
