import { api } from "../api";
import type { SearchResult, VaultHit } from "../types";
import { embeddingsKey, notesRoot } from "./recall";
import { getSettings } from "./settings";
import { noteLink } from "./sourceLinks";
import type { SearchSource } from "./useSourceSearch";

type Hit = { kind: "keyword" | "semantic"; session: SearchResult }
  | { kind: "note"; note: VaultHit & { link: string } };

export function historySources(q: string, keywords: string[]): SearchSource<Hit>[] {
  const settings = getSettings();
  const terms = keywords.length ? keywords : [q];
  const root = notesRoot();
  const url = settings.embeddingsUrl.trim();
  const model = settings.embeddingsModel.trim() || "nomic-embed-text";
  function key() {
    const current = getSettings();
    if (current.embeddingsUrl.trim() !== url || current.provider !== settings.provider) {
      throw new Error("Search settings changed");
    }
    return embeddingsKey();
  }
  const fromNotes = (fetch: () => Promise<VaultHit[]>) => async (): Promise<Hit[]> => {
    if (notesRoot() !== root) throw new Error("Notes folder changed");
    const notes = await fetch();
    return notes.map(note => ({ kind: "note", note: { ...note, link: noteLink(root, note.rel) } }));
  };
  const sources: SearchSource<Hit>[] = [
    { id: "sessions", label: "Transcripts", run: async () =>
      (await api.searchAny(terms, 12)).map(session => ({ kind: "keyword", session })) },
    { id: "notes", label: "Vault notes",
      run: root ? fromNotes(() => api.searchVault(root, terms, 6)) : undefined },
  ];
  if (url) {
    sources.push({ id: "semanticSessions", label: "Transcript meaning search", run: async () =>
      (await api.semanticSearchSessions(url, key(), model, q, 6)).map(session => ({ kind: "semantic", session })) });
    if (root) sources.push({ id: "semanticNotes", label: "Note meaning search",
      run: fromNotes(() => api.semanticSearch(root, url, key(), model, q, 6)) });
  }
  return sources;
}

export function historyMatches(hits: Hit[]) {
  const seen = new Set<string>();
  const notes = new Map<string, VaultHit & { link: string }>();
  const sources: SearchResult[] = [];
  for (const hit of hits) {
    if (hit.kind === "note") {
      if (!notes.has(hit.note.link)) notes.set(hit.note.link, hit.note);
    } else {
      const id = JSON.stringify([hit.session.projectId, hit.session.sessionId]);
      if (hit.kind === "semantic" && seen.has(id)) continue;
      seen.add(id);
      sources.push(hit.session);
    }
  }
  return { sources, vaultHits: [...notes.values()] };
}
