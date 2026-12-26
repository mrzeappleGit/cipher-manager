// Push-to-talk mic button: click to record, click again to stop; the
// transcript is handed to the caller. Uses MediaRecorder + the STT proxy.

import { Mic, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { notify } from "../lib/toast";
import { sttProvider, transcribe } from "../lib/stt";
import { IconButton, Spinner } from "./ui";

export function MicButton({ onText, label = "Speak your question" }: { onText: (text: string) => void; label?: string }) {
  const [state, setState] = useState<"idle" | "rec" | "busy">("idle");
  const recRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedRef = useRef(0);
  const gone = useRef(false);
  const opening = useRef(false);

  // Taken away while it records: what was said is dropped, not sent to be written down.
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      if (recRef.current) recRef.current.onstop = null;
      recRef.current?.stream.getTracks().forEach((t) => t.stop());
    };
  }, []);

  async function toggle() {
    if (state === "busy" || opening.current) return;
    if (state === "rec") {
      recRef.current?.stop();
      return;
    }
    if (!sttProvider()) {
      notify.info("Add an ElevenLabs or OpenAI API key in Settings to use voice input");
      return;
    }
    opening.current = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // Taken away before the microphone was handed over: nothing would be left to turn it off with.
      if (gone.current) return stream.getTracks().forEach((t) => t.stop());
      const rec = new MediaRecorder(stream, { mimeType: "audio/webm" });
      chunksRef.current = [];
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: "audio/webm" });
        // Whisper hallucinates text (often Korean) on silence — don't send
        // recordings too short or small to contain speech.
        if (Date.now() - startedRef.current < 600 || blob.size < 2000) {
          notify.info("Didn't catch anything. Record a little longer.");
          setState("idle");
          return;
        }
        setState("busy");
        try {
          const text = await transcribe(blob);
          if (text.trim()) onText(text);
        } catch (e) {
          notify.error(e instanceof Error ? e.message : String(e));
        } finally {
          setState("idle");
        }
      };
      rec.start();
      recRef.current = rec;
      startedRef.current = Date.now();
      setState("rec");
    } catch {
      if (!gone.current) notify.error("Couldn't access the microphone");
    } finally {
      opening.current = false;
    }
  }

  return (
    <IconButton
      size="md"
      title={{ idle: label, rec: "Stop recording", busy: "Turning your words into text…" }[state]}
      className={state === "rec" ? "text-error" : undefined}
      onClick={toggle}
    >
      {state === "busy" ? <Spinner /> : state === "rec" ? <Square className="fill-current p-0.5" /> : <Mic />}
    </IconButton>
  );
}
