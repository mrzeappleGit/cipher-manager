// Bookmarks: your own (webpages + file-explorer folders, as pictures or a list)
// and, beside them, a read-only view over Brave's own bookmark files (all
// profiles). Pages open in Brave on desktop; folders open in Explorer. Brave's
// tree is edited in Brave, only your own entries have CRUD.

import { Folder } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";
import { Page } from "../components/Layout";
import { Announce, Button, Choice, cn, EmptyState, ErrorState, Field, Loading, Menu, Press, Section, Spinner, type Option } from "../components/ui";
import {
  addBookmark,
  bookmarkGroups,
  removeBookmark,
  renameBookmark,
  setBookmarkGroup,
  setBookmarkView,
  toggleGroupCollapsed,
  useBookmarkStore,
  type BookmarkView,
} from "../lib/bookmarkStore";
import { isPhone, useWindowSize } from "../lib/frame";
import { notify } from "../lib/toast";
import { useCachedAsync } from "../lib/useAsync";
import type { BookmarkNode, CustomBookmark } from "../types";

const LAYOUTS: Option<BookmarkView>[] = [
  { value: "list", label: "List", title: "List" },
  { value: "grid", label: "Grid", title: "Grid" },
];

function countLinks(nodes: BookmarkNode[]): number {
  return nodes.reduce((n, b) => n + (b.children ? countLinks(b.children) : 1), 0);
}

/** Keep pages matching `q` (name or url) and folders whose name matches
 * (kept whole) or that contain a match. */
function filterTree(nodes: BookmarkNode[], q: string): BookmarkNode[] {
  const out: BookmarkNode[] = [];
  for (const n of nodes) {
    if (n.children) {
      if (n.name.toLowerCase().includes(q)) {
        out.push(n);
        continue;
      }
      const kids = filterTree(n.children, q);
      if (kids.length) out.push({ ...n, children: kids });
    } else if (`${n.name} ${n.url ?? ""}`.toLowerCase().includes(q)) {
      out.push(n);
    }
  }
  return out;
}

const address = (target: string) => target.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");

const openPage = (url: string) => void api.openInBrave(url).catch((e) => notify.error(e));

function openBookmark(b: CustomBookmark): void {
  if (b.kind === "web") openPage(b.target);
  else void api.openPath(b.target).catch((e) => notify.error(e));
}

export default function BookmarksPage() {
  const { items, view, collapsed } = useBookmarkStore();
  const phone = isPhone(useWindowSize());
  const brave = useCachedAsync("bookmarks", api.listBookmarks);
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [group, setGroup] = useState(""); // "Add folder" puts its folder there too

  const query = q.trim().toLowerCase();
  const groups = bookmarkGroups(items);
  const visible = query
    ? items.filter((b) => `${b.name} ${b.target} ${b.group ?? ""}`.toLowerCase().includes(query))
    : items;
  // Ungrouped first, then each group alphabetically.
  const sections = ["", ...groups]
    .map((g) => ({ g, list: visible.filter((b) => (b.group ?? "") === g) }))
    .filter(({ list }) => list.length > 0);
  const profiles = (brave.data ?? []).map((p) => ({ name: p.profile, nodes: query ? filterTree(p.roots, query) : p.roots }));

  function addPage() {
    let u = url.trim();
    if (!u) return;
    if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
    let fallback = u;
    try {
      fallback = new URL(u).hostname.replace(/^www\./, "");
    } catch {
      /* keep full url as name */
    }
    addBookmark(name.trim() || fallback, "web", u, group);
    setUrl("");
    setName("");
    setGroup("");
    setAdding(false);
  }

  function addFolder() {
    api
      .pickFolder()
      .then((path) => {
        if (!path) return;
        addBookmark(path.split(/[\\/]/).filter(Boolean).pop() ?? path, "folder", path, group);
      })
      .catch((e) => notify.error(e));
  }

  return (
    <Page
      title="Bookmarks"
      fixed={!phone}
      subtitle="Pages open in Brave, folders in Explorer"
      actions={
        <>
          <Button title="Bookmark a folder from file explorer" onClick={addFolder}>Add folder</Button>
          <Button title="Bookmark a webpage" aria-expanded={adding} onClick={() => setAdding(!adding)}>Add page</Button>
        </>
      }
    >
      <div className="bookmarks">
        <div className="bm-own">
        {adding && (
          <form
            className="mb-5 flex flex-wrap items-end gap-x-4 gap-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              addPage();
            }}
          >
            <Field label="Address" className="flex-1 basis-60">
              <input className="field" autoFocus placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} />
            </Field>
            <Field label="Name (optional)" className="w-44 max-md:w-full">
              <input className="field" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="Group (optional)" className="w-44 max-md:w-full">
              <input className="field" list="bm-groups" value={group} onChange={(e) => setGroup(e.target.value)} />
            </Field>
            <datalist id="bm-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist>
            <Button type="submit" variant="primary" className="md:min-h-8.5" disabled={!url.trim()}>Add</Button>
          </form>
        )}

        <div className="mb-5 flex items-center gap-x-6 max-md:mb-2">
          <input className="field min-w-0 flex-1" aria-label="Filter bookmarks" placeholder="Filter bookmarks…" value={q} onChange={(e) => setQ(e.target.value)} />
          <Choice label="Layout" options={LAYOUTS} value={view} onChange={setBookmarkView} className="flex-none" />
        </div>

        <Announce>{query && (visible.length ? `${visible.length} of your bookmarks match${visible.length === 1 ? "es" : ""}` : "None of your own bookmarks match")}</Announce>
        <div className="space-y-7 max-md:space-y-5">
          {items.length === 0 ? (
            <EmptyState chapter="/bookmarks" title="Nothing saved yet." hint="Add a webpage or a folder, and it opens from here.">
              <Button onClick={() => setAdding(true)}>Add page</Button>
            </EmptyState>
          ) : (
            visible.length === 0 && (
              <EmptyState title="None of your own bookmarks match.">
                <Button onClick={() => setQ("")}>Clear filter</Button>
              </EmptyState>
            )
          )}
          {sections.map(({ g, list }) => {
            // A filter match always shows its content, collapsed or not.
            const shown = query.length > 0 || !collapsed.includes(g);
            return (
              <details key={g || "(ungrouped)"} open={shown}>
                <summary
                  className="mb-1.5 border-b border-outline pb-1.5 font-semibold wrap-anywhere max-md:pt-3"
                  onClick={(e) => {
                    e.preventDefault();
                    toggleGroupCollapsed(g);
                  }}
                >
                  {g || (groups.length > 0 ? "Ungrouped" : "My bookmarks")} <span className="font-normal text-muted">{list.length}</span>
                </summary>
                {shown && (
                  <ul className={cn(view === "grid" && "grid grid-cols-2 gap-x-5 gap-y-1 pt-1.5 md:grid-cols-[repeat(auto-fill,minmax(210px,1fr))]")}>
                    {list.map((b) => <Item key={b.id} b={b} grid={view === "grid"} groups={groups} />)}
                  </ul>
                )}
              </details>
            );
          })}
        </div>
        </div>

        <i className="note-wall" aria-hidden="true" />
        <Section
          className="bm-brave"
          title="Brave"
          right={brave.data && <Press type="button" className="link" title="Re-read from Brave" disabled={brave.loading} onClick={brave.reload}>{brave.loading ? "Reading…" : "Read again"}</Press>}
        >
          {brave.error ? (
            <ErrorState message={`Couldn't read Brave's bookmarks: ${brave.error}`} onRetry={brave.reload} />
          ) : !brave.data ? (
            <Loading label="Reading Brave bookmarks…" />
          ) : profiles.length === 0 ? (
            <p className="py-1 text-muted">No Brave bookmarks found on this PC.</p>
          ) : (
            <>
              {query && profiles.every((p) => p.nodes.length === 0) && <p className="py-1 text-muted">Nothing in Brave matches.</p>}
              <ul>{profiles.map((p) => <BraveFolder key={p.name} profile name={p.name} nodes={p.nodes} filtering={query.length > 0} />)}</ul>
            </>
          )}
        </Section>
      </div>
    </Page>
  );
}

// --- Your own ------------------------------------------------------------------

// Session-lifetime snapshot cache (base64 image per url); "" = failed/none.
const snapCache = new Map<string, string>();

/** User-picked images may be jpg/webp, so sniff the base64 magic bytes. */
function snapMime(b64: string): string {
  if (b64.startsWith("/9j/")) return "image/jpeg";
  if (b64.startsWith("UklGR")) return "image/webp";
  return "image/png";
}

/** A new `gen` fetches again, with `refresh` it also retakes the screenshot. The one it
 * starts with counts for nothing: the picture comes back with every change to the grid. */
function Snapshot({ url, gen }: { url: string; gen: { refresh: boolean } }) {
  const [img, setImg] = useState<string | undefined>(snapCache.get(url));
  const [start] = useState(gen);
  useEffect(() => {
    if (gen === start && snapCache.has(url)) return;
    let alive = true;
    setImg(undefined);
    api
      .snapshotUrl(url, gen !== start && gen.refresh)
      .then((b64) => {
        snapCache.set(url, b64);
        if (alive) setImg(b64);
      })
      .catch(() => {
        snapCache.set(url, "");
        if (alive) setImg("");
      });
    return () => {
      alive = false;
    };
  }, [url, gen, start]);

  if (img === undefined) return <Spinner />;
  if (img === "") return <>No picture</>;
  return <img src={`data:${snapMime(img)};base64,${img}`} alt="" className="size-full object-cover" />;
}

/** One of your own: name and address, in the grid under its picture. All of it can be clicked. */
function Item({ b, grid, groups }: { b: CustomBookmark; grid: boolean; groups: string[] }) {
  const web = b.kind === "web";
  const [gen, setGen] = useState({ refresh: false });
  // "edited" gives the focus back to the name when the keyboard ended the renaming.
  const [name, setName] = useState<"shown" | "editing" | "edited">("shown");

  function pickImage() {
    api
      .pickSnapshotImage(b.target)
      .then((set) => {
        if (!set) return;
        snapCache.delete(b.target);
        setGen({ refresh: false });
      })
      .catch((e) => notify.error(e));
  }

  return (
    <li className={cn("relative -mx-2 min-w-0 rounded px-2 hover:bg-surface-2", grid ? "py-2" : "py-1")}>
      {grid && (
        <div className="mb-2 grid aspect-[8/5] place-items-center overflow-hidden rounded border border-outline text-muted">
          {web ? <Snapshot url={b.target} gen={gen} /> : <Folder className="size-10 stroke-[0.8]" />}
        </div>
      )}
      <div className={cn("flex gap-1", !grid && "items-center")}>
        <div className={cn("min-w-0 flex-1", grid ? "h-10.5" : "flex min-h-[calc(var(--row)-8px)] items-center")}>
          {name === "editing" ? (
            <NameInput b={b} done={(byKey) => setName(byKey ? "edited" : "shown")} />
          ) : (
            // Lies over the picture too. The click that ends a renaming starts before this is back, so it opens nothing.
            <button
              type="button"
              autoFocus={name === "edited"}
              title={b.target}
              className={cn("block w-full text-left after:absolute after:inset-0", !grid && "md:flex md:gap-3")}
              onClick={() => openBookmark(b)}
            >
              <span className={cn("block truncate font-semibold", !grid && "md:flex-1")}>{b.name}</span>
              <span className={cn("block truncate text-muted", !grid && "md:w-1/2")}>{address(b.target)}</span>
            </button>
          )}
        </div>
        <div className={cn("relative -mr-1.5", grid && "-mt-1 max-md:-mt-2")}>
          <Menu title={`More for ${b.name}`}>
            <button type="button" onClick={() => setName("editing")}>Rename</button>
            {grid && web && (
              <>
                <button type="button" onClick={() => { snapCache.delete(b.target); setGen({ refresh: true }); }}>Take the picture again</button>
                <button type="button" title="Take a screenshot of the page yourself, then pick the file" onClick={pickImage}>Use my own picture…</button>
              </>
            )}
            <hr />
            <GroupField b={b} groups={groups} />
            <hr />
            <button type="button" className="danger" onClick={() => removeBookmark(b.id)}>Remove bookmark</button>
          </Menu>
        </div>
      </div>
    </li>
  );
}

/** Enter or clicking elsewhere saves, Escape does not. */
function NameInput({ b, done }: { b: CustomBookmark; done: (byKey: boolean) => void }) {
  const [v, setV] = useState(b.name);
  return (
    <input
      className="field"
      aria-label="Name"
      autoFocus
      value={v}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== "Escape") return;
        e.preventDefault(); // the focus moves to the name, and this Enter would open it
        if (e.key === "Enter") renameBookmark(b.id, v);
        done(true);
      }}
      onBlur={() => {
        renameBookmark(b.id, v);
        done(false);
      }}
    />
  );
}

/** Existing groups in a select, "New group…" swaps to a text input: Enter saves, leaving it does not. */
function GroupField({ b, groups }: { b: CustomBookmark; groups: string[] }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [byKey, setByKey] = useState(false); // then the focus goes back to the list of groups
  function move(group: string) {
    setBookmarkGroup(b.id, group);
    // It stands in the other group now, drawn anew and with its menu closed.
    setTimeout(() => document.querySelector<HTMLElement>(`[title="${CSS.escape(`More for ${b.name}`)}"]`)?.focus());
  }
  return (
    <Field label="Move to group" className="px-2.5 pt-1 pb-2">
      {draft !== null ? (
        <input
          className="field"
          placeholder="Group name"
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== "Escape") return;
            e.preventDefault(); // Escape would close the menu around it too
            if (e.key === "Enter") move(draft);
            setByKey(true);
            setDraft(null);
          }}
          onBlur={() => setDraft(null)}
        />
      ) : (
        <select
          className="field"
          aria-label={`Group for ${b.name}`}
          autoFocus={byKey}
          value={b.group ?? ""}
          onChange={(e) => (e.target.value === "__new__" ? setDraft("") : move(e.target.value))}
        >
          <option value="">No group</option>
          {groups.map((g) => <option key={g} value={g}>{g}</option>)}
          <option value="__new__">New group…</option>
        </select>
      )}
    </Field>
  );
}

// --- Brave's tree --------------------------------------------------------------

/** A profile or a folder. All start closed, except a profile's first folder; a filter opens whatever is left. */
function BraveFolder({ name, nodes, filtering, profile, start = false }: { name: string; nodes: BookmarkNode[]; filtering: boolean; profile?: boolean; start?: boolean }) {
  const [open, setOpen] = useState(start);
  if (filtering && nodes.length === 0) return null;
  const shown = filtering || open;
  const links = countLinks(nodes);
  return (
    <li>
      <details open={shown}>
        <summary
          className="row"
          onClick={(e) => {
            e.preventDefault();
            setOpen(!open);
          }}
        >
          <span className={cn("min-w-0 flex-1 truncate", profile && "font-semibold")} title={name}>{name}</span>
          <span className="text-muted">{links}{profile && (links === 1 ? " page" : " pages")}</span>
        </summary>
        {shown && (
          <ul className="pl-3.5">
            {nodes.map((n, i) =>
              n.children ? (
                <BraveFolder key={`${n.name}-${i}`} name={n.name || "(unnamed folder)"} nodes={n.children} filtering={filtering} start={profile && i === 0} />
              ) : (
                <li key={`${n.url}-${i}`}>
                  <button type="button" className="row py-1.5 pl-5.25" title={n.url} onClick={() => openPage(n.url!)}>
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 wrap-anywhere">{n.name || address(n.url!)}</span>
                      {n.name && <span className="block truncate text-muted">{address(n.url!)}</span>}
                    </span>
                  </button>
                </li>
              )
            )}
          </ul>
        )}
      </details>
    </li>
  );
}
