// Meeting recorder: the Record button for the calendar page, the running state in the foot
// (so Stop is reachable from every page), and the window picker.

import { useEffect, useRef, useState } from "react";
import type { CaptureWindow } from "../types";
import { chooseCaptureWindow, hydrateMeetingRec, startMeetingRecording, stopMeetingRecording, useMeetingRec } from "../lib/meetingRec";
import { Button, focusGroup, Modal, Spinner } from "./ui";

function useElapsed(startedAt: number | null): string {
  const [, tick] = useState(0);
  useEffect(() => {
    if (startedAt === null) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [startedAt]);
  if (startedAt === null) return "0:00";
  const s = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

/** Pass the current or next meeting's title, so the note is named after it. */
export function RecordMeetingButton({ title }: { title?: string }) {
  const rec = useMeetingRec();
  if (rec.phase !== "idle") return null; // the foot shows the running recording
  return (
    <Button onClick={(e) => { focusGroup(e.currentTarget); startMeetingRecording(title); }} title="Record this meeting (microphone and computer sound) and file a transcript note">
      Record
    </Button>
  );
}

/** The running recording, in the foot of every page. */
export function RecordingPill() {
  const rec = useMeetingRec();
  const elapsed = useElapsed(rec.startedAt);
  const [showLog, setShowLog] = useState(false);
  useEffect(() => {
    hydrateMeetingRec();
  }, []);

  if (rec.phase === "idle") return null;
  return (
    <>
      {rec.phase === "recording" ? (
        <div className="flex items-center gap-2.5" title={rec.sources || undefined}>
          <span className="flex items-center gap-2">
            <i className="size-2.5 flex-none rounded-full bg-error" />
            <span className="max-md:sr-only">Recording</span> {elapsed}
          </span>
          <Button size="sm" title="Stop and write the note" onClick={stopMeetingRecording}>Stop</Button>
        </div>
      ) : (
        <button type="button" className="link flex items-center gap-2" title="Show the steps" onClick={() => setShowLog(true)}>
          <Spinner />
          {rec.phase === "transcribing" ? "Transcribing…" : "Filing the note…"}
        </button>
      )}
      <StepLog open={showLog && rec.phase !== "recording"} log={rec.log} onClose={() => setShowLog(false)} />
      {/* No way out by Escape or a stray click: this recording is not asked about its picture again. */}
      {rec.windows && (
        <WindowPicker title="Which window should be recorded?" windows={rec.windows} cancelLabel="Only record sound" onPick={(t) => void chooseCaptureWindow(t)} />
      )}
    </>
  );
}

/** What the transcribe and file steps are doing, live. */
function StepLog({ open, log, onClose }: { open: boolean; log: string[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollTo(0, ref.current.scrollHeight);
  }, [log.length, open]);
  return (
    <Modal open={open} title="Writing the meeting note" size="lg" onClose={onClose}>
      <div ref={ref} className="selectable max-h-88 overflow-y-auto border border-outline bg-bg px-3 py-2 font-mono text-xs">
        {log.length ? log.map((l, i) => <div key={i}>{l}</div>) : <div className="text-muted">Nothing yet.</div>}
      </div>
    </Modal>
  );
}

/** Pick a window by its picture. `onPick(null)` is the cancel or skip button. */
export function WindowPicker({ title, windows, cancelLabel, onPick, onClose }: { title: string; windows: CaptureWindow[]; cancelLabel: string; onPick: (title: string | null) => void; onClose?: () => void }) {
  return (
    <Modal open size="lg" title={title} onClose={onClose} actions={<Button onClick={() => onPick(null)}>{cancelLabel}</Button>}>
      <ul className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
        {windows.map((w) => (
          <li key={`${w.app}:${w.title}`}>
            <button type="button" className="group block w-full text-left" title={w.title} onClick={() => onPick(w.title)}>
              {w.thumb ? (
                <img src={`data:image/jpeg;base64,${w.thumb}`} alt="" className="aspect-video w-full border border-outline-2 object-cover object-top group-hover:border-text" />
              ) : (
                <span className="flex aspect-video w-full items-center justify-center border border-outline-2 bg-bg text-muted group-hover:border-text">No picture</span>
              )}
              <span className="mt-1 block truncate group-hover:underline">{w.title}</span>
              <span className="block truncate text-muted">{w.app}</span>
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
