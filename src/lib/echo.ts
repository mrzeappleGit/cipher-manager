// Spoken announcements on an Echo, through Home Assistant's Alexa Devices
// integration: notify.send_message on the device's Announce (or Speak) entity.
// The setting may instead name a script taking a `message` field, so Home
// Assistant can decide whether to speak (quiet hours, muted while streaming).

import { api } from "../api";
import { runPrompt } from "./ai";
import { twitchIsLive } from "./creator";
import { keyRef } from "./secrets";
import { getSettings } from "./settings";

export function echoConfigured(): boolean {
  const s = getSettings();
  return s.haUrl.trim() !== "" && s.haAnnounceEntity.trim() !== "";
}

export async function announceEcho(message: string): Promise<void> {
  const s = getSettings();
  const url = s.haUrl.trim();
  const entity = s.haAnnounceEntity.trim();
  if (!url || !entity) return;
  const token = keyRef("ha-token", s.haToken);
  // Alexa drops the whole announcement, silently, when the text has an "&"
  // (it is markup to her) — meeting and task titles often do.
  const text = message
    .replace(/\s*&\s*/g, " and ")
    .replace(/[<>]/g, " ")
    .slice(0, 500);
  if (entity.startsWith("script.")) {
    await api.haCallService(url, token, "script", entity.slice("script.".length), "", text);
  } else {
    await api.haCallService(url, token, "notify", "send_message", entity, text);
  }
}

/** One spoken sentence naming tasks, with long titles shortened by the AI
 * provider ("Two things due today: the monthly report and the event
 * banner."). Returns `fallback` as a sentence when there is nothing to name,
 * AI isn't set up, or the call fails. */
export async function spokenTasks(titles: string[], when: string, fallback: string): Promise<string> {
  const sentence = (t: string) => (/[.!?]$/.test(t) ? t : `${t}.`);
  if (!titles.length) return sentence(fallback);
  try {
    const out = await runPrompt(
      `Write ONE short sentence, to be read aloud by a smart speaker, saying which tasks are ${when}. ` +
        `Start with the count, like "Two things ${when}: the monthly report and the event banner." ` +
        `Shorten each title to a few plain words; drop dates, times, codes and prefixes. ` +
        `There are ${titles.length} in total. Reply with the sentence only.\n\n` +
        titles
          .slice(0, 8)
          .map((t) => `- ${t}`)
          .join("\n"),
      120
    );
    const clean = out.trim().replace(/^["']|["']$/g, "");
    return sentence(clean || fallback);
  } catch {
    return sentence(fallback);
  }
}

let lastLive: boolean | null = null;

/** Mirror Twitch live state into Home Assistant's on-stream toggle so the
 * announce script stays quiet on air. Writes only when the state changes,
 * which leaves a manual flip alone until the stream next starts or ends. */
export async function syncStreamFlag(): Promise<void> {
  const s = getSettings();
  const url = s.haUrl.trim();
  const entity = s.haStreamEntity.trim();
  if (!url || !entity) return;
  const live = await twitchIsLive();
  if (live === null || live === lastLive) return;
  await api.haCallService(
    url,
    keyRef("ha-token", s.haToken),
    "input_boolean",
    live ? "turn_on" : "turn_off",
    entity
  );
  lastLive = live;
}
