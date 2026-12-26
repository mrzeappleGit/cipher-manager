import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { isTauri } from "../api";
import { Lamp, Part, Setting } from "./SettingRows";
import { Button, Press, Status } from "./ui";

interface ServerStatus {
  state: "running" | "stopped" | "unavailable";
  version: string | null;
  versionMatches: boolean;
  message: string;
}

export function ServerControls() {
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function control(action: "status" | "start" | "stop") {
    setBusy(true);
    setError("");
    try { setStatus(await invoke<ServerStatus>(`local_server_${action}`)); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  useEffect(() => { if (isTauri()) void control("status"); }, []);
  if (!isTauri()) return null;
  const running = status?.state === "running";
  const outdated = running && !status.versionMatches;
  return (
    <Part
      wide
      title="Local server"
      about="Starts on this PC only. Stopping is refused while agent sessions, jobs or recordings are active. Closing the app leaves the server running."
      right={<Press type="button" className="link" disabled={busy} onClick={() => void control("status")}>{busy ? "Working…" : "Refresh status"}</Press>}
    >
      <Setting
        label="Status"
        help={status?.version && `Server version: ${status.version}`}
        side={
          <>
            {/* One button for both, so the focus stays on it when the server has started. */}
            {(running || status?.state === "stopped") && (
              <Button disabled={busy} onClick={() => void control(running ? "stop" : "start")}>{running ? "Stop server" : "Start server"}</Button>
            )}
            {outdated && <Status tone="warn" className="flex basis-full">Finish active work, then stop and start the server to use this app’s bundled version.</Status>}
            {error && <div role="alert" className="basis-full"><Status tone="bad" className="selectable flex">{error}</Status></div>}
          </>
        }
      >
        <div role="status">
          {status?.state === "unavailable" ? <Status tone="warn">{status.message}</Status> : <Lamp on={running}>{status?.message ?? (error ? "Unknown" : "Checking bundled server…")}</Lamp>}
        </div>
      </Setting>
    </Part>
  );
}
