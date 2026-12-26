// Compact recall core for voice: keyword + semantic search over transcripts
// and the vault, synthesized into one spoken answer. The Ask page keeps its
// own richer version (per-source rendering, error surfacing) — this is the
// eyes-free path.

import { api } from "../api";
import { answerWithContext, isProviderReady } from "./ai";
import { getSettings } from "./settings";
import { providerKeyRef } from "./secrets";
import type { SearchResult, VaultHit } from "../types";

const STOP = new Set(
  "the a an and or of to in on for with how did do i my me is was are what when where why that this it we you can get set up over about into from your".split(" ")
);

function keywords(q: string): string[] {
  return [...new Set(q.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w)))].slice(0, 6);
}

/** The folder recall reads: the user's wider notes folder when set, else the
 * vault folder the app writes to. Every semantic caller must use this one root
 * — the embeddings index holds a single folder and re-embeds on a switch. */
export function notesRoot(): string {
  const s = getSettings();
  return s.notesDir.trim() || s.vaultDir.trim();
}

/** The chat provider's key, but only for an embeddings server on that provider's own host: nobody else may get it. */
export function embeddingsKey(): string {
  const s = getSettings();
  const host = (url: string) => { try { return new URL(url).host; } catch { return ""; } };
  const own = { anthropic: "", openai: "api.openai.com", gemini: "generativelanguage.googleapis.com", "openai-compatible": host(s.baseUrl) }[s.provider];
  return own && own === host(s.embeddingsUrl) ? providerKeyRef(s.provider, s.apiKeys[s.provider] ?? "") : "";
}

/** Notes for a question: by meaning when an embeddings endpoint is set
 * and answering, by keyword otherwise. A dead endpoint must not silently
 * empty the result — `offline` carries why it fell back. */
export async function vaultRecall(
  q: string,
  terms: string[],
  limit: number
): Promise<{ hits: VaultHit[]; offline?: string }> {
  const s = getSettings();
  const vaultDir = notesRoot();
  if (!vaultDir) return { hits: [] };
  const base = vaultDir.replace(/[/\\]+$/, "");
  const located = (hits: VaultHit[]) => hits.map((h) => ({ ...h, abs: `${base}\\${h.rel}` }));
  const embUrl = s.embeddingsUrl.trim();
  let offline: string | undefined;
  if (embUrl) {
    try {
      return { hits: located(await api.semanticSearch(vaultDir, embUrl, embeddingsKey(), s.embeddingsModel.trim() || "nomic-embed-text", q, limit)) };
    } catch (e) {
      offline = String((e as Error)?.message ?? e);
    }
  }
  const hits = located(await api.searchVault(vaultDir, terms.length ? terms : [q], limit).catch(() => [] as VaultHit[]));
  return offline ? { hits, offline } : { hits };
}

export async function recallAnswer(q: string): Promise<string | null> {
  const s = getSettings();
  const terms = keywords(q);
  const embUrl = s.embeddingsUrl.trim();
  const embModel = s.embeddingsModel.trim() || "nomic-embed-text";
  const [keyword, semantic, vault] = await Promise.all([
    api.searchAny(terms.length ? terms : [q], 8).catch(() => [] as SearchResult[]),
    embUrl
      ? api.semanticSearchSessions(embUrl, embeddingsKey(), embModel, q, 5).catch(() => [] as SearchResult[])
      : Promise.resolve([] as SearchResult[]),
    vaultRecall(q, terms, 5).then((r) => r.hits),
  ]);
  const seen = new Set(keyword.map((r) => r.sessionId));
  const results = [...keyword, ...semantic.filter((r) => !seen.has(r.sessionId))].slice(0, 10);
  if (results.length === 0 && vault.length === 0) return null;
  if (!isProviderReady(s)) {
    const names = [...vault.map((v) => v.name), ...results.map((r) => r.sessionTitle ?? r.projectName)]
      .filter(Boolean)
      .slice(0, 3);
    return `I found ${results.length + vault.length} matches, top: ${names.join(", ")}. Details are on the Recall history page.`;
  }
  const answer = await answerWithContext(q, [
    ...vault.map((v) => ({ projectName: "vault", sessionTitle: v.name, snippet: v.snippet })),
    ...results.map((r) => ({ projectName: r.projectName, sessionTitle: r.sessionTitle, snippet: r.snippet })),
  ]);
  return answer.trim() || null;
}
