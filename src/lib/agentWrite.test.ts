import { afterEach, beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
const fetchMock = vi.fn();
beforeEach(() => {
  vi.resetModules();
  invoke.mockReset();
  fetchMock.mockReset();
  vi.stubEnv("MODE", "production");
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("doesn't dispatch a timed-out desktop write after a delayed server token arrives", async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  let finish!: (token: string) => void;
  invoke.mockReturnValueOnce(new Promise<string>(resolve => finish = resolve));
  const { api } = await import("../api");
  const controller = new AbortController();
  const sending = api.agentWrite("fixture", "eA==", controller.signal);
  controller.abort();
  finish("fixture-token");
  await expect(sending).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("requires an acknowledgement from the terminal server without repeating a failed request", async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  invoke.mockResolvedValue("fixture-token");
  const { api } = await import("../api");
  const signal = new AbortController().signal;
  fetchMock.mockResolvedValueOnce(new Response('{"error":"invalid"}'))
    .mockResolvedValueOnce(new Response("{}", { status: 400 }))
    .mockResolvedValueOnce(new Response("{}"));
  await expect(api.agentWrite("fixture", "eA==", signal)).rejects.toThrow();
  await expect(api.agentWrite("fixture", "eA==", signal)).rejects.toThrow();
  await expect(api.agentWrite("fixture", "eA==", signal)).resolves.toEqual({});
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(fetchMock.mock.calls[0][1].signal).toBe(signal);
});

it("starts one session when the button is pressed again before the answer", async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  invoke.mockResolvedValue("fixture-token");
  const { api } = await import("../api");
  fetchMock.mockImplementation(async () => new Response('{"id":"a1"}'));
  const press = (cwd = "C:/work") => api.agentSpawn({ bin: "claude", cwd });
  expect(await Promise.all([press(), press(), press("C:/other")])).toEqual([{ id: "a1" }, { id: "a1" }, { id: "a1" }]);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  await press();
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it("aborts browser sends without marking a healthy server offline", async () => {
  const { api } = await import("../api");
  const { checkConnection, connectionMode } = await import("./connection");
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
    ok: true, application: "cipher-manager-serve", protocol: 1,
  })));
  await checkConnection();
  const controller = new AbortController();
  fetchMock.mockImplementationOnce(async (_url, init) => {
    controller.abort();
    init.signal.throwIfAborted();
  });
  await expect(api.agentWrite("fixture", "eA==", controller.signal)).rejects.toThrow();
  expect(fetchMock.mock.calls[1][1].signal).toBe(controller.signal);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(connectionMode()).toBe("web");
});
