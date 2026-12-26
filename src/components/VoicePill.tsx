// What the voice assistant is doing, as words in the foot, and the effects that keep the Rust ear
// in step with the settings and the meeting recorder. Stays mounted even when it shows nothing.

import { useEffect } from "react";
import { api } from "../api";
import { useMeetingRec } from "../lib/meetingRec";
import { useSettings } from "../lib/settings";
import { syncVoice, useVoice } from "../lib/voice";
import { useSecretPresence } from "../lib/secrets";
import { cn } from "./ui";

export function VoicePill() {
  const { phase, lastHeard } = useVoice();
  const rec = useMeetingRec().phase;
  const s = useSettings();
  const pico = useSecretPresence()["picovoice-key"] === true;

  useEffect(() => {
    void syncVoice(rec !== "idle");
  }, [s.voiceEnabled, s.picovoiceKey, pico, s.wakeKeywordPath, rec]);

  useEffect(() => {
    api.setPttHotkey(s.pttHotkey).catch(() => {});
  }, [s.pttHotkey]);

  if (phase === "off") return null;
  const label = { listening: "Voice on", awake: "Listening…", thinking: lastHeard ? `“${lastHeard}”` : "Thinking…", speaking: "Speaking" }[phase];

  return (
    <span role="status" title="Voice assistant: say the wake word, then speak" className={cn("max-w-56 truncate", phase === "listening" ? "text-muted" : "text-cyan")}>
      {label}
    </span>
  );
}
