// Every finished job leaves a card with the end of its output and links to the notes it wrote.

import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import { api } from "../api";
import { dismissCard, openJobs, useJobs } from "../lib/jobs";
import { withToast } from "../lib/toast";
import { IconButton, Mark } from "./ui";

export function ResultTrail() {
  const { cards } = useJobs();
  const list = useRef<HTMLUListElement>(null);
  const some = cards.length > 0;
  // Pages keep this much room at their end, so they scroll clear of the cards.
  useEffect(() => {
    const ul = list.current;
    if (!ul) return;
    const watch = new ResizeObserver(() => ul.closest<HTMLElement>(".app")?.style.setProperty("--cards", `${ul.offsetHeight + 32}px`));
    watch.observe(ul);
    return () => watch.disconnect();
  }, [some]);
  if (!some) return null;

  return (
    <ul ref={list} className="flex max-h-[50vh] flex-col-reverse gap-2 overflow-y-auto" aria-label="Finished jobs">
      {cards.map((c) => (
        <li key={c.id} className="floating flex-none px-4 pt-2 pb-3">
          <div className="flex items-center gap-2">
            <Mark tone={c.ok ? "ok" : "bad"} />
            <b className="min-w-0 flex-1 truncate" title={c.label}>{c.label}</b>
            <button type="button" className="link" onClick={() => openJobs(c.id)}>Output</button>
            <IconButton title={`Dismiss ${c.label}`} onClick={() => dismissCard(c.id)}>
              <X />
            </IconButton>
          </div>
          {!c.ok && <p className="text-error">Failed</p>}
          {c.excerpt && <p className="selectable line-clamp-3 text-muted">{c.excerpt}</p>}
          {c.files.map((f) => (
            <button
              key={f.path}
              type="button"
              className="link mt-1 block max-w-full truncate"
              title={`Open ${f.name} in Obsidian`}
              onClick={() => withToast(api.openUrl(`obsidian://open?path=${encodeURIComponent(f.path)}`), { error: "Couldn't open Obsidian" })}
            >
              {f.name}
            </button>
          ))}
        </li>
      ))}
    </ul>
  );
}
