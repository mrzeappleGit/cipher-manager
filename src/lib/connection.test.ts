import { afterEach, beforeEach, expect, it, vi } from "vitest";

const request = vi.fn();
const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const healthy = () => reply({ ok: true, application: "cipher-manager-serve", protocol: 1 });
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("MODE", "production");
  request.mockReset();
  vi.stubGlobal("fetch", request);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it("shares an in-flight health check, never serves fictional data on failure and can recover", async () => {
  request.mockRejectedValueOnce(new Error("network down"));
  const { api } = await import("../api");
  const { connectionMode } = await import("./connection");
  const results = await Promise.allSettled([api.listProjects(), api.getDocuments(), api.search("atlas")]);
  expect(results.map(r => r.status)).toEqual(["rejected", "rejected", "rejected"]);
  expect(connectionMode()).toBe("offline");
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce(healthy()).mockResolvedValueOnce(reply([{ id: "fixture" }]));
  expect(await api.listProjects()).toEqual([{ id: "fixture" }]);
  expect(connectionMode()).toBe("web");
  expect(request.mock.calls.map(c => c[0])).toEqual(["/api/health", "/api/health", "/api/list_projects"]);
});

it("requires Cipher's response and distinguishes unpaired devices from outages", async () => {
  const { checkConnection } = await import("./connection");
  request.mockResolvedValueOnce(reply({ ok: true, application: "other" }))
    .mockResolvedValueOnce(new Response("<html>unavailable</html>"))
    .mockResolvedValueOnce(reply({}, 401))
    .mockResolvedValueOnce(healthy());
  expect(await checkConnection()).toBe("offline");
  expect(await checkConnection()).toBe("offline");
  expect(await checkConnection()).toBe("auth");
  expect(await checkConnection()).toBe("web");
});

it("does not replay a write after a connection drop and ignores late failures from the older connection", async () => {
  const { checkConnection, httpCall, connectionMode } = await import("./connection");
  let reject!: (reason: Error) => void;
  request.mockResolvedValueOnce(healthy())
    .mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }))
    .mockRejectedValueOnce(new Error("dropped"))
    .mockResolvedValueOnce(healthy());
  await checkConnection();
  const late = httpCall("older", {});
  await expect(httpCall("save_app_state", {})).rejects.toThrow(/unavailable/);
  expect(connectionMode()).toBe("offline");
  await checkConnection();
  reject(new Error("delayed"));
  await expect(late).rejects.toThrow();
  expect(connectionMode()).toBe("web");
  expect(request.mock.calls.filter(c => c[0] === "/api/save_app_state")).toHaveLength(1);
});

it("keeps command-specific errors separate from server failures", async () => {
  const { checkConnection, connectionMode, httpCall } = await import("./connection");
  request.mockResolvedValueOnce(healthy()).mockResolvedValueOnce(reply({ error: "Missing vault" }, 400))
    .mockResolvedValueOnce(reply({}, 403)).mockResolvedValueOnce(healthy()).mockResolvedValueOnce(reply({}, 503));
  await checkConnection();
  await expect(httpCall("search_vault", {})).rejects.toThrow("Missing vault");
  expect(connectionMode()).toBe("web");
  await expect(httpCall("list_projects", {})).rejects.toThrow(/Pair/);
  expect(connectionMode()).toBe("auth");
  await checkConnection();
  await expect(httpCall("list_projects", {})).rejects.toThrow();
  expect(connectionMode()).toBe("offline");
});

it("bounds a stalled health check and allows a fresh attempt", async () => {
  vi.useFakeTimers();
  const { checkConnection } = await import("./connection");
  request.mockImplementationOnce((_url, init) => new Promise((_, fail) =>
    init.signal.addEventListener("abort", () => fail(new Error("aborted"))))).mockResolvedValueOnce(healthy());
  const result = checkConnection();
  await vi.advanceTimersByTimeAsync(5000);
  expect(await result).toBe("offline");
  expect(await checkConnection()).toBe("web");
});

it("preserves native, snapshot and development preview modes without probing", async () => {
  const { checkConnection } = await import("./connection");
  vi.stubEnv("MODE", "development");
  expect(await checkConnection()).toBe("mock");
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  expect(await checkConnection()).toBe("tauri");
  vi.stubGlobal("__CIPHER_SNAPSHOT__", {});
  expect(await checkConnection()).toBe("snapshot");
  expect(request).not.toHaveBeenCalled();
});
