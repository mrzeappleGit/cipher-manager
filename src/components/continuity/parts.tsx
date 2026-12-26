// What the panels of the private history share: a moment, a source by its name, and what a statement rests on.

import { isToday } from "date-fns";
import type { ReactNode } from "react";
import { fmtTime } from "../../lib/deck";
import { formatStamp } from "../../lib/format";

export { sourceName, sourceTitle } from "../../lib/continuity/sources";

/** A moment in the app's own date format, without the date when it is today. */
export function When({ at }: { at: number }) {
  const text = formatStamp(at);
  return text ? <time dateTime={new Date(at).toISOString()}>{isToday(at) ? `${fmtTime(new Date(at))} today` : text}</time> : null;
}

/** What a statement rests on: where each piece comes from and when, then its own words. */
export function Evidence({ id, items }: { id?: string; items: { label: ReactNode; text: ReactNode; at?: number }[] }) {
  return (
    <dl id={id} className="selectable mt-2 grid max-w-[60ch] gap-2.5 border-l border-outline-2 pl-3.5">
      {items.map((e, i) => (
        <div key={i}>
          <dt className="text-muted">
            {e.label}
            {!!e.at && <>, <When at={e.at} /></>}
          </dt>
          <dd className="whitespace-pre-line">{e.text}</dd>
        </div>
      ))}
    </dl>
  );
}
