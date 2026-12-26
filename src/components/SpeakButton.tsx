import { Square, Volume2 } from "lucide-react";
import { speak, speechSupported, stopSpeaking, useSpeakingId } from "../lib/speech";
import { cn } from "./ui";

/** Reads `text` aloud, and stops again. A quiet icon button, or one with a word when `label` is given, which `outlined` makes a button like any other. `of` says whose text it is where there are many. */
export function SpeakButton({
  id,
  text,
  label,
  of,
  outlined,
  className,
}: {
  id: string;
  text: string;
  label?: string;
  of?: string;
  outlined?: boolean;
  className?: string;
}) {
  const speakingId = useSpeakingId();
  if (!speechSupported()) return null;
  const active = speakingId === id;
  const title = active ? "Stop reading" : "Read aloud";
  return (
    <button
      type="button"
      title={title}
      aria-label={label ? undefined : of ? `${title}: ${of}` : title}
      className={cn("btn btn-sm", !outlined && "btn-quiet", !label && "btn-icon", className)}
      onClick={() => (active ? stopSpeaking() : speak(id, text))}
    >
      {!outlined && (active ? <Square className="fill-current p-0.5" /> : <Volume2 />)}
      {outlined && active ? title : label}
    </button>
  );
}
