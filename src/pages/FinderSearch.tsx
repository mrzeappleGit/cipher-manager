// The standalone universal-search window: the command palette's list, with columns to sort by.
// Runs in its own Tauri window labelled "search", so it deliberately does not
// use Layout: no sidebar, no status bar, no router.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { isTauri } from "../api";
import { SearchHealth } from "../components/SourceHealth";
import { Choice, cn, EmptyState, IconButton, Loading, PathLine, Spinner } from "../components/ui";
import { formatBytes, formatDateTime, formatRelative } from "../lib/format";
import { useSettings } from "../lib/settings";
import { useSourceSearch } from "../lib/useSourceSearch";
import {
  applyView,
  DATE_FILTERS,
  finderSources,
  hideSearchPanel,
  KIND_LABEL,
  matchActions,
  openHit,
  revealHit,
  SCOPES,
  type DateFilterId,
  type ScopeId,
  type SortColumn,
  type UniversalHit,
} from "../lib/universal";

const COLUMNS: { id: SortColumn; label: string }[] = [
  { id: "name", label: "Name" },
  { id: "kind", label: "Kind" },
  { id: "where", label: "Where" },
  { id: "date", label: "Modified" },
  { id: "size", label: "Size" },
];

const SCOPE_OPTIONS = SCOPES.map((s) => ({ value: s.id, label: s.label }));

// sm, not md: the window itself can be 720 wide and still has its columns there.
const GRID = "sm:grid-cols-[minmax(0,2.4fr)_84px_minmax(0,1.7fr)_100px_60px]";

const hideWindow = () => void hideSearchPanel();
const IDLE: ReturnType<typeof finderSources> = [];

/** Enter / click. Actions hide the panel themselves before doing their work
 *  (a capture must not photograph us), so the trailing hide is a no-op there. */
const runHit = (hit: UniversalHit) =>
  void openHit(hit)
    .then(hideWindow)
    .catch(() => hideWindow());

export default function FinderSearch() {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<ScopeId>("all");
  const [dateFilter, setDateFilter] = useState<DateFilterId>("any");
  const [sort, setSort] = useState<SortColumn>("relevance");
  const [desc, setDesc] = useState(true);
  const [activeId, setActiveId] = useState<string>();

  const inputRef = useRef<HTMLInputElement>(null);
  const healthRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLSelectElement>(null);
  // Scrolling and new rows fire mouse events too, although the pointer has not moved.
  const pointer = useRef("");
  const pointed = useRef(false);
  const now = Date.now();

  // Re-arm every time the window is shown by the hotkey.
  useEffect(() => {
    if (!isTauri()) return;
    const unlisten = import("@tauri-apps/api/event").then(({ listen }) =>
      listen("search-window-shown", () => {
        setQuery("");
        setActiveId(undefined);
        inputRef.current?.focus();
        inputRef.current?.select();
      })
    );
    return () => { void unlisten.then((un) => un()); };
  }, []);

  // Invalidate the old search immediately, including during the debounce.
  const { notesDir, vaultDir, screenshotDir } = useSettings();
  const q = query.trim();
  const sources = useMemo(() => finderSources(q, scope), [q, scope, notesDir, vaultDir, screenshotDir]);
  const [ready, setReady] = useState(IDLE);
  useEffect(() => {
    setActiveId(undefined);
    if (!sources.length) {
      setReady(IDLE);
      return;
    }
    const t = setTimeout(() => setReady(sources), 180);
    return () => clearTimeout(t);
  }, [sources]);
  const { hits: raw, pending, issues, retry, retryAll } = useSourceSearch(ready === sources ? sources : IDLE);
  const loading = pending || (sources.length > 0 && ready !== sources);
  const desktopOnly = issues.find((s) => s.state === "missing" && s.id !== "note");
  const failed = issues.some((s) => s.state === "failed" || s.state === "timeout");
  const slow = issues.filter((s) => s.state === "loading").map((s) => s.label);
  const late = slow.length > 0 ? `, still searching ${slow.length > 2 ? `${slow.length} sources` : slow.join(" and ")}` : "";

  // Synchronous, so a shortcut is on screen before the debounced content
  // search has even fired.
  const actions = useMemo(() => matchActions(query), [query]);

  const results = useMemo(
    () => applyView([...actions, ...raw], { query, scope, date: dateFilter, sort, desc, now }),
    // `now` is deliberately excluded: it changes every render and would rebuild
    // the list constantly. The date buckets are far coarser than a render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [actions, raw, query, scope, dateFilter, sort, desc]
  );

  // Keep a keyboard selection attached to its hit as new matches sort in.
  const active = Math.max(0, results.findIndex((hit) => hit.id === activeId));
  const selected = results[active];
  const tooShort = q.length < 2;
  const narrowed = scope !== "all" || dateFilter !== "any";

  // New matches must not push the chosen row out of sight. Under the pointer the list stays still.
  useEffect(() => {
    if (pointed.current) pointed.current = false;
    else document.getElementById(`hit-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const moveTo = (index: number) => {
    setActiveId(results[index]?.id);
    document.getElementById(`hit-${index}`)?.scrollIntoView({ block: "nearest" });
  };

  const cycleScope = useCallback(
    (step: number) => {
      const i = SCOPES.findIndex((s) => s.id === scope);
      setScope(SCOPES[(i + step + SCOPES.length) % SCOPES.length].id);
    },
    [scope]
  );

  // A click on a choice leaves the focus in the field, so the arrow keys go on working.
  const stay = (e: React.MouseEvent) => {
    if (!(e.target instanceof HTMLSelectElement)) e.preventDefault();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      moveTo(Math.min(results.length - 1, active + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      moveTo(Math.max(0, active - 1));
    } else if (e.key === "Home") {
      e.preventDefault();
      moveTo(0);
    } else if (e.key === "End") {
      e.preventDefault();
      moveTo(Math.max(0, results.length - 1));
    } else if (e.key === "Tab") {
      e.preventDefault();
      const retryButton = healthRef.current?.querySelector("button");
      if (retryButton && !e.shiftKey) retryButton.focus();
      else cycleScope(e.shiftKey ? -1 : 1);
    } else if (e.key === "F6") {
      e.preventDefault();
      filterRef.current?.focus();
    } else if (e.key === "Enter" && selected) {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) void revealHit(selected).catch(() => {});
      else runHit(selected);
    }
  };

  function toggleSort(col: SortColumn) {
    if (sort === col) setDesc((d) => !d);
    else {
      setSort(col);
      setDesc(col === "date" || col === "size");
    }
  }

  return (
    <div
      className="journal-paper flex h-screen w-screen flex-col overflow-hidden"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        hideWindow();
      }}
    >
      {/* The whole strip drags the window, the controls inside don't. */}
      <header data-tauri-drag-region="deep" className="flex flex-none flex-wrap items-center gap-x-8 gap-y-2 pb-2.5 pl-6 pr-3 pt-3.5 sm:flex-nowrap">
        <div className="mr-auto min-w-46">
          <h1 className="font-[family-name:var(--journal-serif)] text-xl">Universal search</h1>
          <div className="flex min-h-5.25 gap-4 text-muted">
            <span role="status">
              {tooShort ? "Type two letters or more" : results.length > 0 ? `${results.length} ${results.length === 1 ? "item" : "items"}${late}` : !loading && <span className="sr-only">{desktopOnly ? "Only in the desktop app" : issues.length > 0 ? "Search incomplete" : "No matches"}</span>}
            </span>
            {sort !== "relevance" && results.length > 0 && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  setSort("relevance");
                  // This button goes away, and the focus must not go with it.
                  inputRef.current?.focus();
                }}
              >
                Back to relevance
              </button>
            )}
          </div>
        </div>
        <div className="field-box min-h-11.5 max-sm:order-last max-sm:mr-2 max-sm:basis-full sm:-mr-5 sm:flex-1">
          <input
            ref={inputRef}
            autoFocus
            role="combobox"
            aria-label="Search everything"
            aria-expanded={results.length > 0}
            aria-controls="hits"
            aria-activedescendant={selected && `hit-${active}`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Search sessions, notes, projects, files, apps"
            spellCheck={false}
          />
          <span className="grid w-10 place-items-center text-muted">{loading && results.length > 0 && <Spinner />}</span>
        </div>
        <IconButton title="Close (Esc)" onClick={hideWindow}>
          <X />
        </IconButton>
      </header>

      <div className="flex flex-none flex-wrap items-center justify-between gap-x-2 gap-y-1.5 pb-1 pl-6 pr-5" onMouseDown={stay}>
        <Choice label="Search in" options={SCOPE_OPTIONS} value={scope} onChange={setScope} />
        <select ref={filterRef} aria-label="Modified" className="field w-44" value={dateFilter} onChange={(e) => setDateFilter(e.target.value as DateFilterId)}>
          {DATE_FILTERS.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </select>
      </div>

      {!desktopOnly && (
        <div ref={healthRef} className="flex-none pl-6 pr-5">
          <SearchHealth
            className="pb-2.5 pt-1.5"
            sources={issues.filter((s) => s.state !== "loading")}
            onRetry={(id) => { retry(id); inputRef.current?.focus(); }}
            onRetryAll={() => { retryAll(); inputRef.current?.focus(); }}
          />
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto pb-2 pl-6 pr-2.5 [scrollbar-gutter:stable]">
        {tooShort ? (
          <EmptyState title="Sessions, vault notes, projects, documents, skills, local files, installed apps and screenshots, all at once." />
        ) : desktopOnly ? (
          <EmptyState title={desktopOnly.label} hint="Search this source in the desktop app." />
        ) : results.length === 0 ? (
          loading ? (
            <Loading label="Searching…" />
          ) : issues.length > 0 ? (
            <EmptyState
              title="Search incomplete"
              hint={issues.some((s) => s.state === "missing") ? "Set a notes or vault folder in Settings to include notes." : "No matches so far. Try the sources above again."}
            />
          ) : (
            <EmptyState
              title={`Nothing found for “${q}”${narrowed ? " with these filters" : ""}.`}
              hint={narrowed ? "Choose All and Any date to search everything." : undefined}
            />
          )
        ) : (
          <>
            <div role="group" aria-label="Sort by" onMouseDown={stay} className={cn(GRID, "sticky top-0 z-1 mb-1 flex gap-4 border-b border-outline bg-bg text-xs font-medium text-muted sm:grid")}>
              {COLUMNS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={sort === c.id}
                  onClick={() => toggleSort(c.id)}
                  className={cn("-mx-1.5 flex min-h-7 items-center gap-1 px-1.5 -outline-offset-2 hover:text-text max-sm:min-h-10", sort === c.id && "text-cyan", c.id === "size" && "flex-row-reverse max-sm:hidden")}
                >
                  {c.label}
                  {sort === c.id && <span aria-hidden="true">{desc ? "↓" : "↑"}</span>}
                </button>
              ))}
            </div>
            <div id="hits" role="listbox" aria-label="Results">
              {results.map((hit, i) => (
                <button
                  key={hit.id}
                  id={`hit-${i}`}
                  type="button"
                  role="option"
                  aria-selected={i === active}
                  tabIndex={-1}
                  onMouseMove={(e) => {
                    const at = `${e.clientX},${e.clientY}`;
                    if (pointer.current === at) return;
                    pointer.current = at;
                    pointed.current = i !== active;
                    setActiveId(hit.id);
                  }}
                  onClick={() => runHit(hit)}
                  className={cn(GRID, "row grid min-h-12.5 scroll-mt-9 scroll-mb-2 grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0 text-muted")}
                >
                  <span className="max-sm:row-span-2">
                    <span className="block truncate text-text" title={hit.name}>{hit.name}</span>
                    {hit.snippet ? <span className="block truncate">{hit.snippet}</span> : <span className="block truncate sm:hidden">{hit.where}</span>}
                  </span>
                  <span className="max-sm:self-start max-sm:text-right">{KIND_LABEL[hit.kind]}</span>
                  <PathLine path={hit.where} className="max-sm:hidden" />
                  <span className="max-sm:text-right" title={hit.date === null ? undefined : formatDateTime(new Date(hit.date).toISOString())}>
                    {hit.date !== null && formatRelative(new Date(hit.date).toISOString())}
                  </span>
                  <span className="text-right max-sm:hidden">{hit.size !== null && formatBytes(hit.size)}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <footer className="hidden min-h-9 flex-none items-center gap-6 border-t border-outline bg-surface-1 pl-6 pr-5 text-xs text-muted sm:flex">
        {selected ? (
          <>
            <PathLine path={selected.via === "os" ? selected.target : selected.where} className="flex-1" />
            <span className="flex-none">
              <kbd className="text-text">Enter</kbd> opens
              {(selected.via === "os" || selected.reveal) && <>, <kbd className="text-text">Ctrl+Enter</kbd> shows it in its folder</>}
            </span>
          </>
        ) : (
          <span>
            <kbd className="text-text">↑ ↓</kbd> move, <kbd className="text-text">Tab</kbd> {failed ? "goes to Try again" : "changes what is searched"}, <kbd className="text-text">F6</kbd> goes to the date and the sorting, <kbd className="text-text">Esc</kbd> closes
          </span>
        )}
      </footer>
    </div>
  );
}
