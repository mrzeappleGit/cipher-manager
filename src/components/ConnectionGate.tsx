import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { checkConnection, connectionMode, subscribeConnection } from "../lib/connection";
import { ErrorState, Loading } from "./ui";

const retry = () => void checkConnection();

export function useConnection() {
  return useSyncExternalStore(subscribeConnection, connectionMode);
}

export function ConnectionGate({ children }: { children: ReactNode }) {
  const mode = useConnection();
  const browser = mode !== "tauri" && mode !== "mock" && mode !== "snapshot";
  // Delay importing stores until the first verified live connection. After
  // startup keep the workspace mounted through outages to protect drafts.
  const [admitted, setAdmitted] = useState(!browser || mode === "web");
  useEffect(() => {
    if (mode === "web") setAdmitted(true);
  }, [mode]);
  useEffect(() => {
    if (!browser) return;
    const check = () => {
      if (!document.hidden) void checkConnection(true);
    };
    void checkConnection();
    const timer = setInterval(check, 30_000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    window.addEventListener("offline", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", check);
      window.removeEventListener("offline", check);
    };
  }, [browser]);

  if (admitted) return children;
  return (
    <main className="grid h-dvh place-items-center px-6">
      <div className="w-full max-w-[46ch]">
        <h1 className="text-xl font-medium">cipherManager</h1>
        {mode === "auth" ? (
          <ErrorState message="This browser is no longer paired. Open the pairing link from the remote access settings on your computer." onRetry={retry} />
        ) : mode === "offline" ? (
          <ErrorState message="Can't reach your computer. Check that the local server is running and that this device can reach it." onRetry={retry} />
        ) : (
          <Loading label="Connecting to your workspace…" />
        )}
      </div>
    </main>
  );
}
