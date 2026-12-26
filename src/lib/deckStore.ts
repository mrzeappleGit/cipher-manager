// Local Deck state: a personal to-do list and the set of tasks the user has
// muted from the AI day summary. Both persist in localStorage.

import { useSyncExternalStore } from "react";
import { mirrorAppState } from "./appState";
import { actionRecord, sameMeeting, type MeetingAction, type MeetingSource } from "./meetingActions";
import { newLocalId } from "./id";

export interface Todo {
  id: string;
  text: string;
  done: boolean;
  createdAt: number;
  meeting?: MeetingSource;
  actionId?: string;
  aliases?: string[];
  receipt?: "done" | "removed";
}

const TODO_KEY = "cipher-manager.deck-todos";
const IGNORE_KEY = "cipher-manager.deck-ignore";

let todos: Todo[] = loadTodos();
let visible = todos.filter(t => !t.receipt);
let ready = false;
let failed = false;
let ignored: Set<string> = loadIgnore();
let listeners: Array<() => void> = [];
let seq = 0;

function emit() {
  for (const l of listeners) l();
}
function subscribe(l: () => void): () => void {
  listeners.push(l);
  return () => {
    listeners = listeners.filter((x) => x !== l);
  };
}

function parseTodos(raw: string): Todo[] {
  const rows = JSON.parse(raw);
  if (!Array.isArray(rows) || rows.some(t =>
    !t || typeof t.id !== "string" || typeof t.text !== "string" || typeof t.done !== "boolean" ||
    (t.aliases != null && (!Array.isArray(t.aliases) || t.aliases.some((a: unknown) => typeof a !== "string"))) ||
    (t.receipt != null && !["done", "removed"].includes(t.receipt)) ||
    (t.meeting != null && (typeof t.meeting.title !== "string" || typeof t.meeting.rel !== "string" ||
      typeof t.meeting.vaultKey !== "string" || (t.meeting.date != null && typeof t.meeting.date !== "string")))
  )) throw new Error("Invalid saved to-dos.");
  return rows;
}
function loadTodos(): Todo[] {
  try {
    return parseTodos(localStorage.getItem(TODO_KEY) || "[]");
  } catch {
    return [];
  }
}
function persistTodos() {
  visible = todos.filter(t => !t.receipt);
  try {
    localStorage.setItem(TODO_KEY, JSON.stringify(todos));
  } catch {
    /* ignore */
  }
  todoDisk.onPersist();
  emit();
}

// Shared on-disk copies — see lib/appState.ts.
const todoDisk = mirrorAppState(
  "deck-todos",
  (raw) => {
    todos = parseTodos(raw);
    visible = todos.filter(t => !t.receipt);
    try { localStorage.setItem(TODO_KEY, raw); } catch { /* disk copy still available */ }
    emit();
  },
  () => JSON.stringify(todos),
  {
    validate: parseTodos,
    onError() { failed = true; },
  }
);

export const todosReady = todoDisk.ready.then(() => { ready = true; emit(); });
export const getMeetingRecords = (): readonly Todo[] => todos;
export const useMeetingRecords = () => useSyncExternalStore(subscribe, getMeetingRecords, getMeetingRecords);
export const useTodoStatus = () => useSyncExternalStore(subscribe, () => failed ? "error" : ready ? "ready" : "loading");

export function requireTodos() {
  if (failed) throw new Error("Your saved list couldn't load. Reopen Cipher to try again.");
  if (!ready) throw new Error("Wait for saved to-dos to load before tracking actions.");
}

export function addMeetingActions(actions: MeetingAction[], restoreRemoved = false) {
  requireTodos();
  const additions: Todo[] = [];
  let next = todos;
  for (const action of actions) {
    if (!action.text.trim()) continue;
    const existing = actionRecord(action.id, next) ?? actionRecord(action.id, additions);
    if (existing && !(existing.receipt === "removed" && restoreRemoved)) continue;
    if (existing) next = next.filter(t => t !== existing);
    additions.push({ id: newLocalId("td"), text: action.text, done: false, createdAt: Date.now(),
      actionId: existing?.actionId ?? action.id, aliases: existing?.aliases, meeting: action.source });
  }
  if (additions.length) {
    todos = [...additions, ...next];
    persistTodos();
  }
  return additions.length;
}

/** A person explicitly identified a rewritten action in the same note. */
export function linkRewrittenAction(action: MeetingAction, todoId: string) {
  const old = visible.find(t => t.id === todoId);
  if (failed || !ready || !old?.meeting || !old.actionId || !sameMeeting(old.meeting, action.source) ||
      actionRecord(action.id, todos)) return false;
  todos = todos.map(t => t === old ? { ...t, text: action.text, meeting: action.source,
    aliases: [...(t.aliases ?? []), action.id] } : t);
  persistTodos();
  return true;
}

export function setMeetingDone(action: MeetingAction, done: boolean) {
  const old = actionRecord(action.id, todos);
  if (failed || !ready || !old || old.receipt === "removed" || old.done === done) return;
  todos = todos.map(t => t === old ? { ...t, done, receipt: undefined,
    text: action.text, meeting: action.source } : t);
  persistTodos();
}

function loadIgnore(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(IGNORE_KEY) || "[]");
    return new Set(Array.isArray(v) ? v : []);
  } catch {
    return new Set();
  }
}
const ignoreDisk = mirrorAppState(
  "deck-ignore",
  (raw) => {
    try {
      const v = JSON.parse(raw);
      if (Array.isArray(v)) {
        ignored = new Set(v);
        try {
          localStorage.setItem(IGNORE_KEY, raw);
        } catch {
          /* ignore */
        }
        emit();
      }
    } catch {
      /* bad file — keep local */
    }
  },
  () => JSON.stringify([...ignored])
);

function persistIgnore() {
  try {
    localStorage.setItem(IGNORE_KEY, JSON.stringify([...ignored]));
  } catch {
    /* ignore */
  }
  ignoreDisk.onPersist();
  emit();
}

// ---- To-dos ----

export function addTodo(text: string): void {
  requireTodos();
  const t = text.trim();
  if (!t) return;
  if (visible.some((x) => !x.done && x.text.trim().toLowerCase() === t.toLowerCase())) return;
  todos = [{ id: `td${Date.now()}_${seq++}`, text: t, done: false, createdAt: Date.now() }, ...todos];
  persistTodos();
}
export function toggleTodo(id: string): void {
  requireTodos();
  todos = todos.map((t) => (t.id === id && !t.receipt ? { ...t, done: !t.done } : t));
  persistTodos();
}
// Keep only opaque references after a linked task is cleared. Its text,
// meeting name and path disappear, but a later import can't resurrect it.
function receipt(t: Todo): Todo[] {
  if (!t.actionId) return [];
  return [{ id: t.id, createdAt: t.createdAt, text: "", done: true, actionId: t.actionId,
    aliases: t.aliases, receipt: t.done ? "done" : "removed" }];
}
export function removeTodo(id: string): void {
  requireTodos();
  todos = todos.flatMap(t => t.id === id && !t.receipt ? receipt(t) : [t]);
  persistTodos();
}
export function clearDoneTodos(): void {
  requireTodos();
  todos = todos.flatMap(t => t.done && !t.receipt ? receipt(t) : [t]);
  persistTodos();
}

export const getTodos = () => visible;
export function useTodos(): Todo[] {
  return useSyncExternalStore(subscribe, getTodos, getTodos);
}

// ---- Ignored-from-summary tasks ----

export function toggleIgnore(key: string): void {
  const next = new Set(ignored);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  ignored = next;
  persistIgnore();
}

const getIgnored = () => ignored;
export function useIgnored(): Set<string> {
  return useSyncExternalStore(subscribe, getIgnored, getIgnored);
}
