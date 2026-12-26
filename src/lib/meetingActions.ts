import { fingerprint } from "./id";
import type { Todo } from "./deckStore";

export type MeetingSource = { vaultKey: string; rel: string; title: string; date: string | null };
export type MeetingAction = { id: string; text: string; source: MeetingSource };

const windowsPath = (s: string) => s.trim().replaceAll("\\", "/").replace(/^\/\/\?\//, "").replace(/\/+$/, "").toLowerCase();

export function meetingPath(path: string) {
  const rel = path.replaceAll("\\", "/");
  return !/[:\x00-\x1f]/.test(rel) && !rel.split("/").some(p => !p || p === "." || p === "..") &&
    /(?:^|\/)output\/meetings\/.+\.md$/i.test(rel) ? rel : "";
}

export function meetingSource(vault: string, path: string, title: string, date: string | null): MeetingSource {
  const rel = meetingPath(path);
  if (!rel || !vault.trim()) throw new Error("Choose a meeting note in the current vault.");
  return { vaultKey: fingerprint(windowsPath(vault)), rel, title: title.trim() || "Meeting", date };
}

export function sameVault(source: MeetingSource, vault: string) {
  return !!vault.trim() && source.vaultKey === fingerprint(windowsPath(vault)) &&
    typeof source.rel === "string" && !!meetingPath(source.rel);
}
export function sameMeeting(a: MeetingSource, b: MeetingSource) {
  return a.vaultKey === b.vaultKey && windowsPath(a.rel) === windowsPath(b.rel);
}

// Preserve owner, numbers, negation and word order. Do not guess equivalence
// across different notes or assign completion by position in a new summary.
function normalizeAction(text: string) {
  return text.normalize("NFKC").trim().toLowerCase()
    .replace(/^\[[ x]\]\s*/i, "").replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\s*(?:→|->|=>)\s*/g, " → ").replace(/\s+/g, " ").replace(/[.!。]+$/, "").trim();
}

export function meetingActions(source: MeetingSource, actions: string[]): MeetingAction[] {
  const distinct = new Map<string, MeetingAction>();
  for (const line of actions) {
    const text = line.trim();
    const key = normalizeAction(text);
    if (!key || /^(?:none(?: recorded)?|n\/a|no action items?)$/i.test(key)) continue;
    const id = fingerprint(JSON.stringify([source.vaultKey, windowsPath(source.rel), key]));
    if (!distinct.has(id)) distinct.set(id, { id, source, text });
  }
  return [...distinct.values()];
}

export function actionRecord(id: string, records: readonly Todo[]) {
  return records.find(t => t.actionId === id || t.aliases?.includes(id));
}
export function actionState(action: MeetingAction, records: readonly Todo[]): "new" | "open" | "done" | "removed" {
  const t = actionRecord(action.id, records);
  return !t ? "new" : t.receipt ?? (t.done ? "done" : "open");
}
