/// <reference types="vite/client" />

export type DataMode = "snapshot" | "tauri" | "web" | "mock" | "checking" | "offline" | "auth";
type ServerState = "web" | "offline" | "auth";

let server: ServerState | "checking" = "checking";
let probe: Promise<ServerState> | undefined;
let revision = 0;
const listeners = new Set<() => void>();

export function connectionMode(): DataMode {
  if (typeof window !== "undefined") {
    if ("__CIPHER_SNAPSHOT__" in window) return "snapshot";
    if ("__TAURI_INTERNALS__" in window) return "tauri";
  }
  // The Vite development and unit-test builds are explicit preview environments.
  // A production browser session must never infer demo mode from a failed fetch.
  if (import.meta.env.MODE === "development" || import.meta.env.MODE === "test") return "mock";
  return server;
}

export function subscribeConnection(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish(state: typeof server) {
  if (state === server) return;
  server = state;
  revision++;
  for (const listener of listeners) listener();
}

async function health(): Promise<ServerState> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch("/api/health", {
      method: "POST", cache: "no-store", signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403) return "auth";
    if (!res.ok) return "offline";
    const payload = await res.json();
    return payload?.ok === true && payload.application === "cipher-manager-serve" && payload.protocol === 1
      ? "web" : "offline";
  } catch {
    return "offline";
  } finally {
    clearTimeout(timer);
  }
}

/** Only health checks are retried. A command whose delivery is uncertain is never replayed. */
export async function checkConnection(background = false): Promise<DataMode> {
  const mode = connectionMode();
  if (mode === "tauri" || mode === "snapshot" || mode === "mock") return mode;
  if (probe) return probe;
  if (!background && mode !== "web") publish("checking");
  const started = revision;
  probe = health().then(result => {
    if (started === revision) publish(result);
    return server === "checking" ? result : server;
  }).finally(() => { probe = undefined; });
  return probe;
}

function unavailable(status: DataMode) {
  return new Error(status === "auth"
    ? "Pair this browser with Cipher, then try again."
    : "Cipher's local server is unavailable. Check the connection and try again.");
}

export async function isWebServer() {
  const mode = connectionMode();
  if (mode === "web") return true;
  if (mode === "mock" || mode === "tauri" || mode === "snapshot") return false;
  const status = await checkConnection();
  if (status !== "web") throw unavailable(status);
  return true;
}

export async function httpCall<T>(cmd: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const started = revision;
  const body = JSON.stringify(args);
  function fail(reason: "offline" | "auth"): never {
    signal?.throwIfAborted();
    if (started === revision) publish(reason);
    throw unavailable(reason);
  }
  let res: Response;
  try {
    res = await fetch("/api/" + cmd, {
      method: "POST", headers: { "Content-Type": "application/json" }, body, signal,
    });
  } catch {
    return fail("offline");
  }
  if (res.status === 401 || res.status === 403) return fail("auth");
  if ([502, 503, 504].includes(res.status)) return fail("offline");
  if (!res.ok) {
    // A command can fail while the server itself remains available.
    const detail = await res.json().catch(() => null);
    throw new Error(detail?.error || cmd + " failed (" + res.status + ")");
  }
  try {
    return await res.json() as T;
  } catch {
    return fail("offline");
  }
}
