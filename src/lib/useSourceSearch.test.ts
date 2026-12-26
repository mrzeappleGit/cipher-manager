import { StrictMode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useSourceSearch, type SearchSource } from "./useSourceSearch";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("publishes partial matches, retries only eligible reads once, and ignores late timeout results", async () => {
  vi.useFakeTimers();
  let finish!: (hits: string[]) => void;
  const slow = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
    .mockResolvedValue(["recovered"]);
  const fast = vi.fn().mockResolvedValue(["kept"]);
  const empty = vi.fn().mockResolvedValue([]);
  const failed = vi.fn(() => { throw new Error("private detail"); });
  const sources: SearchSource<string>[] = [
    { id: "a", label: "Slow", run: slow },
    { id: "b", label: "Fast", run: fast },
    { id: "c", label: "Empty", run: empty },
    { id: "d", label: "Failed", run: failed },
    { id: "e", label: "Missing" },
  ];
  const { result, rerender } = renderHook(() => useSourceSearch(sources), { wrapper: StrictMode });
  await act(async () => {});
  const first = result.current.hits;
  expect(first).toEqual(["kept"]);
  expect(result.current.pending).toBe(true);
  expect(result.current.issues.map((s) => s.state)).toEqual(["loading", "failed", "missing"]);
  rerender();
  expect(result.current.hits).toBe(first);
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(result.current.pending).toBe(false);
  expect(result.current.issues[0].state).toBe("timeout");
  await act(async () => {
    result.current.retry("a");
    result.current.retryAll();
    result.current.retryAll();
  });
  await act(async () => finish(["late"]));
  expect(result.current.hits).toEqual(["recovered", "kept"]);
  expect(result.current.issues).toEqual([
    { id: "d", label: "Failed", state: "failed" },
    { id: "e", label: "Missing", state: "missing" },
  ]);
  expect(slow).toHaveBeenCalledTimes(2);
  expect(failed).toHaveBeenCalledTimes(2);
  expect(fast).toHaveBeenCalledTimes(1);
  expect(empty).toHaveBeenCalledTimes(1);
});

it("drops previous data before the replacement effect runs and retires old retries", async () => {
  const failed = vi.fn().mockRejectedValue("private detail");
  const initialProps: SearchSource<string>[] = [
    { id: "a", label: "First", run: async () => ["old"] },
    { id: "b", label: "Failed", run: failed },
  ];
  const renders: string[][] = [];
  const { result, rerender } = renderHook((sources) => {
    const search = useSourceSearch(sources);
    renders.push(search.hits);
    return search;
  }, { initialProps });
  await act(async () => {});
  const previous = result.current;
  expect(previous.hits).toEqual(["old"]);
  renders.length = 0;
  rerender([]);
  expect(renders[0]).toEqual([]);
  expect(result.current.issues).toEqual([]);
  await act(async () => previous.retryAll());
  expect(failed).toHaveBeenCalledTimes(1);
});
