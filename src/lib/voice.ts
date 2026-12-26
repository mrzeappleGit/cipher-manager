// Voice assistant brain: the Rust ear emits voice-wake / voice-command events;
// this module transcribes the clip, keeps the instant recording commands, and
// hands everything else to the AI shell (lib/shell.ts), speaking its replies.
// Desktop only.

import { useSyncExternalStore } from "react";
import { api, isTauri } from "../api";
import { getSettings } from "./settings";
import { sttProvider } from "./stt";
import { speak } from "./speech";
import { notify } from "./toast";
import { startMeetingRecording, stopMeetingRecording } from "./meetingRec";
import { approve, deny, getPending, send } from "./shell";
import { keyRef, keyConfigured } from "./secrets";

export type VoicePhase = "off" | "listening" | "awake" | "thinking" | "speaking";

let phase: VoicePhase = "off";
let lastHeard = "";
let listeners: Array<() => void> = [];

function emit(next: VoicePhase, heard?: string) {
  phase = next;
  if (heard !== undefined) lastHeard = heard;
  for (const l of listeners) l();
}

export function useVoice(): { phase: VoicePhase; lastHeard: string } {
  return useSyncExternalStore(
    (cb) => {
      listeners.push(cb);
      return () => {
        listeners = listeners.filter((l) => l !== cb);
      };
    },
    () => snapshot()
  );
}
let snap: { phase: VoicePhase; lastHeard: string } = { phase, lastHeard };
function snapshot() {
  if (snap.phase !== phase || snap.lastHeard !== lastHeard) snap = { phase, lastHeard };
  return snap;
}

/** Soft two-tone chime on wake — WebAudio, no asset. */
function chime() {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.value = 660;
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    osc.start();
    osc.frequency.setValueAtTime(880, ctx.currentTime + 0.09);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25);
    osc.stop(ctx.currentTime + 0.26);
    osc.onended = () => void ctx.close();
  } catch {
    /* no audio out — fine */
  }
}

// Follow-up window: after a reply that expects an answer (a shell approval, or
// a Home Assistant command that may get "and the kitchen too") the mic
// re-arms. A silent window is cancelled by the ear (3s no-speech).
let followUpArmed = false;

async function reply(text: string, followUp = false) {
  emit("speaking");
  notify.success(`🎙 ${text}`);
  try {
    await speak("voice-reply", text);
  } catch {
    /* TTS not configured — toast already shown */
  }
  emit("listening");
  if (followUp) {
    followUpArmed = true;
    api.triggerVoice().catch(() => {
      followUpArmed = false;
    });
  }
}

/** Transcribe a command wav via the configured cloud STT (fast for 3s clips). */
async function transcribeClip(path: string): Promise<string> {
  const s = getSettings();
  const provider = sttProvider();
  if (!provider) throw new Error("Add an ElevenLabs or OpenAI API key for voice commands.");
  const text =
    provider === "elevenlabs"
      ? await api.transcribeRecording(
          path,
          "https://api.elevenlabs.io/v1/speech-to-text",
          { "xi-api-key": keyRef("eleven-api-key", s.elevenApiKey) },
          { model_id: "scribe_v1", language_code: "en" },
          4 * 3600
        )
      : await api.transcribeRecording(
          path,
          "https://api.openai.com/v1/audio/transcriptions",
          { Authorization: `Bearer ${keyRef("openai-api-key", s.apiKeys.openai)}` },
          { model: "whisper-1", language: "en" },
          600
        );
  // Diarization labels are noise for a one-speaker command.
  return text.replace(/\*\*[^*]+:\*\*\s*/g, "").trim();
}

const YES_RE = /^(yes|yeah|yep|yup|sure|ok(ay)?|do it|go ahead|please do|confirm(ed)?)\b/;

async function route(text: string, followUpTurn: boolean): Promise<void> {
  const t = text.toLowerCase().replace(/[.,!?]+$/, "").trim();
  if (!t) return void reply("I didn't catch that.");

  // The spoken answer to the shell's "Want me to …?".
  if (followUpTurn && getPending()) {
    const r = YES_RE.test(t) ? await approve() : await deny();
    return void reply(r.text || "Okay.", r.followUp);
  }

  // Recording stays a regex fast-path: it has to start now, not after a model call.
  if (/^(stop|end) (the )?recording\b/.test(t)) {
    await stopMeetingRecording();
    return void reply("Stopping the recording.");
  }
  if (/^(start|begin) (a )?(meeting )?recording\b|^record (this|the) meeting\b/.test(t)) {
    await startMeetingRecording();
    return void reply("Recording.");
  }

  // Everything else is the AI shell — the same thread as Home and the panel.
  const r = await send(text, { voice: true });
  return void reply(r.text || "Done.", r.followUp);
}

async function onCommand(path: string) {
  const wasFollowUp = followUpArmed;
  followUpArmed = false;
  emit("thinking");
  try {
    const text = await transcribeClip(path);
    if (!text.trim()) {
      // Declined follow-up windows end silently; real commands get a nudge.
      return void (wasFollowUp ? emit("listening") : reply("I didn't catch that."));
    }
    emit("thinking", text);
    await route(text, wasFollowUp);
  } catch (e) {
    if (wasFollowUp) return void emit("listening");
    notify.error(String((e as Error).message ?? e));
    emit("listening");
  }
}

// --- Lifecycle ---------------------------------------------------------------

let wired = false;

/** Start/stop the ear to match settings + meeting-recorder state. Safe to call
 * repeatedly; VoicePill calls it on every relevant change. */

export async function syncVoice(recActive: boolean): Promise<void> {
  if (!isTauri()) return;
  const s = getSettings();
  const want = s.voiceEnabled && !recActive && !!sttProvider() && keyConfigured("picovoice-key", s.picovoiceKey);

  if (!wired && want) {
    wired = true;
    const { listen } = await import("@tauri-apps/api/event");
    await listen("voice-wake", () => {
      chime();
      emit("awake");
    });
    await listen<{ path: string; seconds: number }>("voice-command", (e) => {
      void onCommand(e.payload.path);
    });
    // The ear cancelled a capture that never heard speech (stray wake or a
    // declined follow-up window) — reset quietly.
    await listen("voice-cancel", () => {
      const armed = followUpArmed;
      followUpArmed = false;
      emit("listening");
      // Silence after "Want me to …?" means no.
      if (armed && getPending()) void deny().then((r) => reply(r.text || "Okay, I won't.", r.followUp));
    });
  }

  if (want) {
    try {
      await api.startVoice(keyRef("picovoice-key", s.picovoiceKey), s.wakeKeywordPath.trim());
      if (phase === "off") emit("listening");
    } catch (e) {
      emit("off");
      notify.error(`Voice assistant: ${String((e as Error).message ?? e)}`);
    }
  } else {
    await api.stopVoice().catch(() => {});
    emit("off");
  }
}
