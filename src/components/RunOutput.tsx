// What a run left behind: its state in a word, and what it printed. For Jobs and for a mission's results.

import type { MissionRun } from "../lib/missions";
import { Markdown } from "./Markdown";
import { Spinner, Status } from "./ui";

/** Plain states take the colour of the text around them. */
export function RunState({ status, exitCode }: { status: MissionRun["status"]; exitCode?: number | null }) {
  if (status === "launching" || status === "running") return <i><Spinner className="mr-1.5 inline align-[-3px]" />{status === "running" ? "running" : "starting"}</i>;
  if (status === "done" || status === "canceled") return <>{status}</>;
  return <Status tone={status === "failed" ? "bad" : "warn"}>{status}{exitCode ? `, exit code ${exitCode}` : ""}</Status>;
}

/** A run prints its steps between its words: "▸ Bash ls", "· session started". Those lines stay a log, the rest is text. */
export function outputParts(output: string): { log: boolean; text: string }[] {
  const parts: { log: boolean; text: string }[] = [];
  for (const line of output.split("\n")) {
    const last = parts[parts.length - 1];
    const log = /^[▸·✗] /.test(line);
    if (last && (last.log === log || !line.trim())) last.text += `\n${line}`;
    else if (line.trim()) parts.push({ log, text: line });
  }
  return parts;
}

const MONO = "whitespace-pre-wrap font-mono text-xs leading-normal [overflow-wrap:anywhere]";

/** `log` shows it exactly as printed, for errors and progress lists. `none` stands in while there is nothing. */
export function RunOutput({ text, log, command, none }: { text: string; log?: boolean; command?: string; none: string }) {
  if (!command && !text.trim()) return <p className="py-1 text-muted">{none}</p>;
  return (
    <div className="selectable max-h-[50vh] space-y-3 overflow-auto rounded border border-outline bg-bg px-4 py-3">
      {command && <p className={`${MONO} text-muted`}>{command}</p>}
      {!text.trim() ? <p className="text-muted">{none}</p>
        : log ? <pre className={MONO}>{text.trim()}</pre>
        : outputParts(text).map((p, i) => (p.log ? <pre key={i} className={`${MONO} text-muted`}>{p.text.trim()}</pre> : <Markdown key={i} text={p.text} />))}
    </div>
  );
}
