import { useEffect, useMemo, useState } from "react";

export type SearchSource<T> = { id: string; label: string; run?: () => Promise<T[]> };
type Issue = { id: string; label: string; state: "loading" | "failed" | "timeout" | "missing" };
type Result<T> = { hits: T[]; issue?: Issue };

function unavailable<T>({ id, label }: SearchSource<T>, state: Issue["state"]): Result<T> {
  return { hits: [], issue: { id, label, state } };
}

// Native reads cannot be cancelled. Settle each attempt once, ignoring late
// completions and keeping provider errors out of both the UI and shell output.
async function read<T>(source: SearchSource<T>, signal?: AbortSignal): Promise<Result<T>> {
  const { run } = source;
  if (!run) return unavailable(source, "missing");
  let timer: ReturnType<typeof setTimeout>;
  let stop: () => void;
  const deadline = new Promise<Result<T>>((resolve) => {
    stop = () => resolve(unavailable(source, "timeout"));
    timer = setTimeout(stop, 15_000);
    signal?.addEventListener("abort", stop);
  });
  try {
    return await Promise.race([deadline, run().then((hits) => ({ hits }))]);
  } catch {
    return unavailable(source, "failed");
  } finally {
    clearTimeout(timer!);
    signal?.removeEventListener("abort", stop!);
  }
}

function collect<T>(results: Result<T>[]) {
  const issues = results.flatMap((r) => r.issue ? [r.issue] : []);
  return {
    hits: results.flatMap((r) => r.hits),
    issues,
    pending: issues.some((s) => s.state === "loading"),
  };
}

/** Non-React callers get the same bounded reads in source order. */
export async function searchSources<T>(sources: SearchSource<T>[]) {
  return collect(await Promise.all(sources.map((source) => read(source))));
}

/** Memoize sources for one query/scope. An empty array means idle. */
export function useSourceSearch<T>(sources: SearchSource<T>[]) {
  const initial = useMemo(() => sources.map((s) => unavailable(s, s.run ? "loading" : "missing")), [sources]);
  const [batch, setBatch] = useState<{
    initial: Result<T>[];
    results: Result<T>[];
    retry: (id?: string) => void;
  }>();

  useEffect(() => {
    setBatch(undefined);
    const controller = new AbortController();
    const results = [...initial];
    const publish = () => setBatch({ initial, results: [...results], retry });
    const start = async (i: number) => {
      results[i] = await read(sources[i], controller.signal);
      if (!controller.signal.aborted) publish();
    };
    function retry(id?: string) {
      if (controller.signal.aborted) return;
      results.forEach(({ issue }, i) => {
        if (issue?.state !== "failed" && issue?.state !== "timeout") return;
        if (id !== undefined && id !== issue.id) return;
        // Claim synchronously so repeated clicks can't enqueue a duplicate.
        results[i] = unavailable(sources[i], "loading");
        void start(i);
      });
      publish();
    }
    // Skip the discarded mount under StrictMode.
    queueMicrotask(() => {
      if (!controller.signal.aborted) {
        sources.forEach((source, i) => { if (source.run) void start(i); });
      }
    });
    return () => controller.abort();
  }, [initial, sources]);

  // Never render the previous query, even before the new effect starts.
  const current = batch?.initial === initial ? batch : undefined;
  const results = current?.results ?? initial;
  const report = useMemo(() => collect(results), [results]);
  return {
    ...report,
    retry: (id: string) => current?.retry(id),
    retryAll: () => current?.retry(),
  };
}
