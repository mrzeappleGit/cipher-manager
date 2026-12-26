import { afterEach, beforeEach, expect, it, vi } from "vitest";
const backend = vi.hoisted(() => ({ runSkill: vi.fn(), getJob: vi.fn(), listJobs: vi.fn(), getAudit: vi.fn() }));
const toast = vi.hoisted(() => ({ error: vi.fn() }));
const alerts = vi.hoisted(() => ({ desktop: vi.fn(), phone: vi.fn() }));
const config = vi.hoisted(() => ({
  ready: Promise.resolve(), flush: vi.fn(),
  value: { actingMode: false, workDir: "", claudeBin: "claude", claudeArgs: "", vaultDir: "", notifications: false },
}));
vi.mock("../api", () => ({ api: backend }));
vi.mock("./settings", () => ({ getSettings: () => config.value, get settingsReady() { return config.ready; }, flushSettings: config.flush }));
vi.mock("./toast", () => ({ notify: toast }));
vi.mock("./notify", () => ({ notifyDesktop: alerts.desktop }));
vi.mock("./ntfy", () => ({ pushPhone: alerts.phone }));
beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers(); config.value.actingMode = false; config.ready = Promise.resolve();
  config.value.vaultDir = ""; config.value.notifications = false; toast.error.mockReset();
  alerts.desktop.mockReset(); alerts.phone.mockReset();
  backend.runSkill.mockReset().mockResolvedValue("job-1"); backend.getJob.mockReset(); config.flush.mockReset().mockResolvedValue(undefined);
  backend.listJobs.mockReset().mockResolvedValue([]); backend.getAudit.mockReset().mockResolvedValue([]);
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });
const params = { skill: "test", label: "Test", prompt: "Test" };

it("rejects every launch while Acting mode is off or the permission cannot be saved", async () => {
  const { startJob } = await import("./jobs");
  expect(await startJob(params)).toBeNull();
  expect(backend.runSkill).not.toHaveBeenCalled();
  config.value.actingMode = true;
  config.flush.mockRejectedValueOnce(new Error("disk full"));
  expect(await startJob(params)).toBeNull();
  expect(backend.runSkill).not.toHaveBeenCalled();
});

it("waits for settings hydration and rechecks permission after saving", async () => {
  let release!: () => void;
  config.ready = new Promise<void>((resolve) => { release = resolve; });
  config.value.actingMode = true;
  config.flush.mockImplementation(async () => { config.value.actingMode = false; });
  const { startJob } = await import("./jobs");
  const launch = startJob(params);
  await Promise.resolve();
  expect(config.flush).not.toHaveBeenCalled();
  release();
  expect(await launch).toBeNull();
  expect(backend.runSkill).not.toHaveBeenCalled();
});

it("rechecks queued work after settings saving and skips canceled launches", async () => {
  config.value.actingMode = true;
  let due = true;
  config.flush.mockImplementation(async () => { due = false; });
  const canLaunch = vi.fn(() => due);
  const { startJob } = await import("./jobs");
  expect(await startJob({ ...params, canLaunch })).toBeNull();
  expect(canLaunch).toHaveBeenCalledOnce();
  expect(backend.runSkill).not.toHaveBeenCalled();
});

it("does not overlap slow job polls", async () => {
  config.value.actingMode = true;
  let release!: (value: object) => void;
  backend.getJob.mockReturnValue(new Promise((resolve) => { release = resolve; }));
  const { startJob } = await import("./jobs");
  expect(await startJob(params)).toBe("job-1");
  await vi.advanceTimersByTimeAsync(2700);
  expect(backend.getJob).toHaveBeenCalledTimes(1);
  release({ id: "job-1", status: "running" });
  await Promise.resolve();
});

it("hands the vault folder to the backend", async () => {
  config.value.actingMode = true;
  config.value.vaultDir = " C:\\Vault ";
  const { startJob } = await import("./jobs");
  expect(await startJob(params)).toBe("job-1");
  expect(backend.runSkill).toHaveBeenCalledWith(expect.objectContaining({ vaultDir: "C:\\Vault" }));
});

it("passes a stable launch request identifier through the shared launcher", async () => {
  config.value.actingMode = true;
  const { launchJob } = await import("./jobs");
  expect(await launchJob({ ...params, requestId: "mission-run-1" })).toBe("job-1");
  expect(backend.runSkill).toHaveBeenCalledWith(expect.objectContaining({ requestId: "mission-run-1" }));
});

const recoveredJob = (id: string, status: "running" | "done" = "running") => ({
  id, skill: "recovered", label: id, status, output: "existing output", exitCode: null,
  cwd: null, startedAt: "2026-11-01T00:00:00Z", finishedAt: null,
});

it("recovers existing jobs without a launch and keeps jobs started during recovery", async () => {
  let release!: (jobs: ReturnType<typeof recoveredJob>[]) => void;
  backend.listJobs.mockReturnValue(new Promise((resolve) => { release = resolve; }));
  const { recoverJobs, launchJob, jobsSnapshot } = await import("./jobs");
  const recovery = recoverJobs();
  expect(jobsSnapshot().recovering).toBe(true);
  config.value.actingMode = true;
  await launchJob(params);
  release([recoveredJob("old-job")]);
  await recovery;
  expect(jobsSnapshot().jobs.map((job) => job.id).sort()).toEqual(["job-1", "old-job"]);
  expect(jobsSnapshot().recovering).toBe(false);
  expect(backend.runSkill).toHaveBeenCalledTimes(1);
});

it("shares recovery requests and reports a recoverable connection error", async () => {
  let reject!: (error: Error) => void;
  backend.listJobs.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
  const { recoverJobs, jobsSnapshot } = await import("./jobs");
  const first = recoverJobs();
  const second = recoverJobs();
  expect(backend.listJobs).toHaveBeenCalledTimes(1);
  reject(new Error("service offline"));
  await Promise.all([first, second]);
  expect(jobsSnapshot().error).toContain("service offline");
  await recoverJobs();
  expect(jobsSnapshot().error).toBeNull();
  expect(backend.runSkill).not.toHaveBeenCalled();
});

it("keeps a completed job when an idempotent launch returns its existing ID", async () => {
  backend.listJobs.mockResolvedValue([recoveredJob("job-1", "done")]);
  const { recoverJobs, launchJob, jobsSnapshot } = await import("./jobs");
  await recoverJobs();
  config.value.actingMode = true;
  await launchJob({ ...params, requestId: "old-request" });
  expect(jobsSnapshot().jobs).toEqual([recoveredJob("job-1", "done")]);
});

it("keeps fresh poll output when an older recovery request completes", async () => {
  config.value.actingMode = true;
  const fresh = { ...recoveredJob("job-1"), output: "fresh poll output" };
  backend.getJob.mockResolvedValue(fresh);
  const { launchJob, recoverJobs, jobsSnapshot } = await import("./jobs");
  await launchJob(params);
  let release!: (jobs: ReturnType<typeof recoveredJob>[]) => void;
  backend.listJobs.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
  const recovery = recoverJobs();
  await vi.advanceTimersByTimeAsync(900);
  release([recoveredJob("job-1")]);
  await recovery;
  expect(jobsSnapshot().jobs).toEqual([fresh]);
});

it("reports poll failures, then clears them when the connection recovers", async () => {
  backend.listJobs.mockResolvedValue([recoveredJob("old-job")]);
  backend.getJob.mockRejectedValueOnce(new Error("connection lost")).mockResolvedValue(recoveredJob("old-job"));
  const { recoverJobs, jobsSnapshot } = await import("./jobs");
  await recoverJobs();
  await vi.advanceTimersByTimeAsync(900);
  expect(jobsSnapshot().error).toContain("connection lost");
  await vi.advanceTimersByTimeAsync(900);
  expect(jobsSnapshot().error).toBeNull();
});

it("marks a cached running job interrupted after a backend restart without launching or completing it", async () => {
  config.value.actingMode = true;
  config.value.notifications = true;
  const { launchJob, recoverJobs, jobsSnapshot } = await import("./jobs");
  await launchJob(params);
  backend.getJob.mockRejectedValue(new Error("Unknown job"));
  await recoverJobs();
  expect(jobsSnapshot().jobs[0]).toMatchObject({
    id: "job-1", status: "interrupted", exitCode: null, finishedAt: null,
    recoveryError: expect.stringContaining("unavailable"),
  });
  expect(jobsSnapshot().cards).toEqual([]);
  expect(backend.runSkill).toHaveBeenCalledTimes(1);
  expect(toast.error).not.toHaveBeenCalled();
  expect(alerts.desktop).not.toHaveBeenCalled();
  expect(alerts.phone).not.toHaveBeenCalled();
});

it("checks an absent running job by ID before treating a capped job list as interruption", async () => {
  config.value.actingMode = true;
  const { launchJob, recoverJobs, jobsSnapshot } = await import("./jobs");
  await launchJob(params);
  const olderLiveJob = { ...recoveredJob("job-1"), output: "Still running outside the first 50 jobs" };
  backend.getJob.mockResolvedValue(olderLiveJob);
  await recoverJobs();
  expect(backend.getJob).toHaveBeenCalledWith("job-1");
  expect(jobsSnapshot().jobs).toEqual([olderLiveJob]);
  expect(jobsSnapshot().error).toBeNull();
});

it("keeps a running job recoverable when verification fails with a network error", async () => {
  config.value.actingMode = true;
  const { launchJob, recoverJobs, jobsSnapshot } = await import("./jobs");
  await launchJob(params);
  backend.getJob.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await recoverJobs();
  expect(jobsSnapshot().jobs[0]).toMatchObject({ status: "running", finishedAt: null, recoveryError: expect.stringContaining("Failed to fetch") });
  expect(jobsSnapshot().error).toContain("Failed to fetch");
  backend.listJobs.mockResolvedValue([recoveredJob("job-1")]);
  await recoverJobs();
  expect(jobsSnapshot().jobs[0].recoveryError).toBeUndefined();
  expect(jobsSnapshot().error).toBeNull();
});

it("distinguishes a missing-job poll from a transient failure and reconnects interrupted jobs", async () => {
  backend.listJobs.mockResolvedValueOnce([recoveredJob("old-job")]);
  backend.getJob.mockRejectedValueOnce(new Error("service offline"))
    .mockRejectedValueOnce(new Error("Unknown job"));
  const { recoverJobs, jobsSnapshot } = await import("./jobs");
  await recoverJobs();
  await vi.advanceTimersByTimeAsync(900);
  expect(jobsSnapshot().jobs[0]).toMatchObject({ status: "running", recoveryError: expect.stringContaining("service offline") });
  await vi.advanceTimersByTimeAsync(900);
  expect(jobsSnapshot().jobs[0]).toMatchObject({ status: "interrupted", finishedAt: null });
  expect(jobsSnapshot().cards).toEqual([]);
  backend.getJob.mockResolvedValue(recoveredJob("old-job"));
  await recoverJobs();
  expect(jobsSnapshot().jobs).toEqual([recoveredJob("old-job")]);
  expect(backend.runSkill).not.toHaveBeenCalled();
});

it("does not overlap recovery verification with a slow poll for the same job", async () => {
  config.value.actingMode = true;
  let release!: (job: ReturnType<typeof recoveredJob>) => void;
  backend.getJob.mockReturnValue(new Promise((resolve) => { release = resolve; }));
  const { launchJob, recoverJobs, jobsSnapshot } = await import("./jobs");
  await launchJob(params);
  await vi.advanceTimersByTimeAsync(900);
  const recovery = recoverJobs();
  await Promise.resolve();
  expect(backend.getJob).toHaveBeenCalledTimes(1);
  release(recoveredJob("job-1"));
  await recovery;
  expect(jobsSnapshot().jobs).toEqual([recoveredJob("job-1")]);
});

it("launchJob throws the launch error while startJob toasts it", async () => {
  config.value.actingMode = true;
  backend.runSkill.mockRejectedValue(new Error("%1 is not a valid Win32 application"));
  const { launchJob, startJob } = await import("./jobs");
  await expect(launchJob(params)).rejects.toThrow("not a valid Win32");
  expect(toast.error).not.toHaveBeenCalled();
  expect(await startJob(params)).toBeNull();
  expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("not a valid Win32"));
});
