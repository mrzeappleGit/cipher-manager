// Meeting briefs combine the most recent related note, people pages and
// still-open Deck tasks. A people page is a source index, never task state.

import { api } from "../api";
import type { DocFile, VaultHit } from "../types";
import { getMeetingRecords, getTodos, requireTodos, todosReady } from "./deckStore";
import {
  actionRecord, actionState, meetingActions, meetingPath, meetingSource, sameVault, type MeetingAction,
} from "./meetingActions";
import { actionHeading, actionOwner, parseMeetingNote } from "./meetingRec";
import { meetingSpeakers, meetingWords, peopleInTitle, personSlug } from "./people";
import { vaultRecall } from "./recall";
import { getSettings } from "./settings";

export interface PrepData {
  people: Array<{ name: string; rel: string; actions: string[] }>;
  followUps: MeetingAction[];
  lastMeeting: { rel: string; title: string; date: string | null; summary: string } | null;
  related: VaultHit[];
}

const noteKey = (rel: string) => rel.replaceAll("\\", "/").replace(/\.md$/i, "").toLowerCase();
function ownedBy(text: string, name: string) {
  const owner = actionOwner(text);
  return !!owner && personSlug(owner) === personSlug(name);
}

// Old pages used [[basename]]. Accept those only when unique across the vault.
// No text from a page is ever passed to the filesystem as a path.
function meetingLinks(files: DocFile[]) {
  const index = new Map<string, DocFile | null>();
  for (const file of files) {
    const key = noteKey(file.name);
    const base = key.split("/").pop()!;
    for (const target of new Set([key, base])) {
      index.set(target, index.has(target) || !meetingPath(file.name) ? null : file);
    }
  }
  return (md: string) => {
    const links = new Set<DocFile>();
    const [actions, meetings = ""] = md.split(/^## Meetings/m);
    const section = actions.split(/^## Action items/m)[1] ?? "";
    const actionLinks = section.matchAll(/^- .* — \[\[([^\]\r\n]+)\]\](?: \([^)\r\n]+\))?\s*$/gm);
    const sharedLinks = meetings.matchAll(/^- \[\[([^\]\r\n]+)\]\] — /gm);
    for (const match of [...actionLinks, ...sharedLinks]) {
      const doc = index.get(noteKey(match[1].split("|")[0]));
      if (doc) links.add(doc);
    }
    return links;
  };
}

export async function buildPrep(title: string): Promise<PrepData> {
  const vault = getSettings().vaultDir.trim();
  if (!vault) throw new Error("Set your vault folder in Settings to build prep briefs.");
  const words = meetingWords(title);
  const normalized = (s: string) => s.toLowerCase().replace(/^\d{4}-\d{2}-\d{2} /, "").replace(/(?: \(\d+\)| [a-f0-9]{24})?\.md$/, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const matches = (text: string) => words.length ? meetingWords(text).some((word) => words.includes(word))
    : !!normalized(title) && normalized(title) === normalized(text);
  const [files, { hits }] = await Promise.all([api.listVault(vault), vaultRecall(title, words, 4), todosReady]);
  requireTodos();

  const links = meetingLinks(files);
  const people = await Promise.all(peopleInTitle(title, files).map(async ({ name, rel, path }) => ({
    name, rel, notes: links(await api.readVaultFile(vault, path).catch(() => "")),
  })));

  // Recorder filenames start with the meeting date. Re-summarizing an older
  // meeting changes its mtime but does not make it the most recent one.
  const filename = (d: DocFile) => d.name.split(/[\\/]/).pop()!;
  const date = (d: DocFile) => filename(d).match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? d.modified ?? "";
  const ordinal = (d: DocFile) => Number(filename(d).match(/ \((\d+)\)\.md$/)?.[1] ?? 1);
  const meetings = files.filter((d) => meetingPath(d.name)).sort((a, b) =>
    date(b).localeCompare(date(a)) || ordinal(b) - ordinal(a));
  let lastMeeting: PrepData["lastMeeting"] = null;
  const candidates: MeetingAction[] = [];
  const shared = new Set<string>();
  for (const doc of meetings) {
    const owners = people.filter((p) => p.notes.has(doc));
    if (!owners.length && (lastMeeting || !matches(filename(doc)))) continue;
    const md = await api.readVaultFile(vault, doc.path).catch(() => "");
    if (!md) continue;
    const parts = parseMeetingNote(md);
    const source = meetingSource(vault, doc.name, parts.title, parts.date);
    const actions = meetingActions(source, parts.actions);
    if (!lastMeeting && matches(parts.title)) {
      lastMeeting = {
        rel: source.rel, title: parts.title, date: parts.date,
        summary: parts.summary.split(/\r?\n/)
          .filter((line) => !actionHeading.test(line) && !parts.actions.includes(line.replace(/^\s*[-*]\s+/, "").trimEnd()))
          .join("\n").trim().slice(0, 1200),
      };
      candidates.push(...actions);
      shared.add(noteKey(source.rel));
    } else {
      // Even if a stale page says a task is open, verify both its current
      // wording and its owner in the linked note.
      const assigned = actions.filter((a) => owners.some((p) => ownedBy(a.text, p.name)));
      candidates.push(...assigned);
      if (assigned.length || meetingSpeakers(md).some((name) => owners.some((p) => personSlug(p.name) === personSlug(name)))) {
        shared.add(noteKey(source.rel));
      }
    }
  }

  // A rewrite may drop a tracked item entirely. Keep it until the user
  // closes it, and deduplicate aliases explicitly linked to the same task.
  for (const { meeting: source, actionId, text, done } of getTodos()) {
    if (!source || !actionId || done || !sameVault(source, vault)) continue;
    if (shared.has(noteKey(source.rel)) || matches(source.title) || people.some((p) => ownedBy(text, p.name))) {
      candidates.push({ id: actionId, source, text });
    }
  }

  const records = getMeetingRecords();
  const open = new Map<string, MeetingAction>();
  for (const action of candidates) {
    const state = actionState(action, records);
    if (state === "new" || state === "open") {
      open.set(actionRecord(action.id, records)?.actionId ?? action.id, action);
    }
  }
  const followUps = [...open.values()];
  if (getSettings().vaultDir.trim() !== vault) throw new Error("The vault changed. Rebuild this brief.");
  return {
    people: people.map(({ name, rel }) => ({
      name, rel, actions: followUps.filter((a) => ownedBy(a.text, name)).map((a) => a.text),
    })),
    followUps,
    lastMeeting,
    related: hits.filter((r) => !/(?:^|[\\/])output[\\/]people[\\/]/i.test(r.rel)),
  };
}
