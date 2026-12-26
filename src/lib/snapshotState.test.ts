import { afterEach, expect, it, vi } from "vitest";

afterEach(() => { delete (window as unknown as Record<string, unknown>).__CIPHER_SNAPSHOT__; vi.unstubAllGlobals(); });

it("keeps saved snapshots away from a live co-located app-state backend", async () => {
  vi.resetModules();
  (window as unknown as Record<string, unknown>).__CIPHER_SNAPSHOT__ = {};
  const request = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  vi.stubGlobal("fetch", request);
  const { api } = await import("../api");
  expect(await api.loadAppState("settings")).toBeNull();
  await expect(api.saveAppState("settings", "{}")).rejects.toThrow(/snapshot/i);
  expect(await api.listJobs()).toEqual([]);
  expect(await api.getAudit(100)).toEqual([]);
  await expect(api.getJob("live-job")).rejects.toThrow(/snapshot/i);
  await expect(api.stopJob("live-job")).rejects.toThrow(/snapshot/i);
  expect(request).not.toHaveBeenCalled();
});
