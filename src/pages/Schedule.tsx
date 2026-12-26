// The schedule maker is an HTML tool served from /schedule-maker.html (public/); it keeps
// its own state in IndexedDB, borrows this page's styles and sets its own height.
// The frame can't reach Tauri IPC, so its "Push to Website" button posts the
// serialized schedule up to us and we run the backend call + toasts.
import { useEffect, useRef } from "react";
import { api } from "../api";
import { Page } from "../components/Layout";
import { notify } from "../lib/toast";
import { getSettings } from "../lib/settings";
import { useWindowSize } from "../lib/frame";

export default function SchedulePage() {
  const frame = useRef<HTMLIFrameElement>(null);
  const beside = useWindowSize().width >= 1300; // the sentence fits beside the names of the pages
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || e.source !== frame.current?.contentWindow) return;
      const d = e.data as { type?: string; json?: string } | null;
      if (d?.type !== "cipher-push-schedule" || typeof d.json !== "string") return;
      const s = getSettings();
      if (!s.sshHost.trim() || !s.scheduleRemotePath.trim()) {
        notify.error("Configure an SSH host and schedule file path in Settings first.");
        return;
      }
      api
        .pushScheduleSite(d.json, s.sshHost, s.scheduleRemotePath)
        .then(() => notify.success("Schedule published to your configured destination"))
        .catch((err) =>
          notify.error(
            `Schedule push failed: ${err instanceof Error ? err.message : String(err)}`
          )
        );
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  const about = "Fill in the week, then download the picture, copy it for Discord or push it to your website.";
  return (
    <Page title="Schedule maker" subtitle={!beside && about} actions={beside && <p className="text-sm text-muted">{about}</p>}>
      {/* Reaches a little past its room, so a focus ring inside the frame is not cut off. */}
      <iframe ref={frame} src="/schedule-maker.html" title="Schedule maker" className="-mx-2 -mt-1 w-[calc(100%+16px)]" />
    </Page>
  );
}
