import { useEffect, useMemo, useState } from "react";
import { api, isSnapshot } from "../api";
import { Page } from "../components/Layout";
import { Announce, EmptyState, ErrorState, Loading, Notice, Section } from "../components/ui";
import { useSourceSearch } from "../lib/useSourceSearch";
import { SessionResult } from "./HistoryResult";

const LIMIT = 200;

export default function SearchPage() {
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  const active = debounced.length >= 2 && debounced === query.trim() && !isSnapshot();
  const inputs = useMemo(
    () => (active ? [{ id: "sessions", label: "Transcripts", run: () => api.search(debounced, LIMIT) }] : []),
    [debounced, active]
  );
  const { hits: results, pending, issues, retryAll } = useSourceSearch(inputs);

  return (
    <Page
      title="Search"
      subtitle="Every prompt and message in all your projects"
    >
      <form
        role="search"
        className="field-box ask-field"
        onSubmit={(e) => {
          e.preventDefault();
          setDebounced(query.trim());
        }}
      >
        <input
          autoFocus
          aria-label="Search your conversations"
          placeholder="Search your conversations…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          disabled={isSnapshot()}
        />
        <button type="submit" disabled={query.trim().length < 2}>Search</button>
      </form>
      <Announce>{active && !pending && !issues.length && (results.length ? `${results.length} ${results.length === 1 ? "match" : "matches"}` : "No matches")}</Announce>
      {isSnapshot() ? (
        <Notice>Search isn't available in this saved snapshot. Open the app to search.</Notice>
      ) : query.trim().length < 2 ? (
        <p className="text-muted">Type at least 2 characters to search all your transcripts.</p>
      ) : !active || pending ? (
        <Loading label="Searching transcripts…" />
      ) : issues.length > 0 ? (
        <ErrorState message={issues[0].state === "timeout" ? "Transcript search timed out." : "Couldn't search transcripts."} onRetry={retryAll} />
      ) : results.length === 0 ? (
        <EmptyState title={`No matches for “${debounced}”.`} />
      ) : (
        <Section className="@container" title={`${results.length}${results.length === LIMIT ? "+" : ""} ${results.length === 1 ? "match" : "matches"}`}>
          <ul className="hits">
            {results.map((r, i) => <li key={i}><SessionResult hit={r} terms={[debounced]} /></li>)}
          </ul>
        </Section>
      )}
    </Page>
  );
}
