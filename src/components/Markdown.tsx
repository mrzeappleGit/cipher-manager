// Markdown from Cipher, a transcript or a note, as elements. HTML in it stays plain text, so nothing can run.
// shortcut: covers what assistants and notes write (headings, lists, tables, code, quotes, links); no
// footnotes, reference links or images. Take a real parser if those start to matter.

import type { ReactNode } from "react";
import { api } from "../api";
import { withToast } from "../lib/toast";
import { cn } from "./ui";

/** A web address in running text, without the full stop or bracket after it. */
const ADDRESS = /(https?:\/\/(?:[^\s<>()]|\([^\s<>()]*\))*(?:[^\s<>().,;:!?'"*`]|\([^\s<>()]*\)))/;
const INLINE = new RegExp(/(`+)(.+?)\1|\*\*(.+?)\*\*|\*([^*\s](?:[^*]*[^*\s])?)\*|(?<!\w)__?([^_\s](?:[^_]*[^_\s])?)__?(?!\w)|~~(.+?)~~|\[([^\]]+)\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))+|mailto:[^\s)]+)[^)]*\)|\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/.source + "|" + ADDRESS.source, "g");

function WebLink({ url, className, children }: { url: string; className?: string; children: ReactNode }) {
  return (
    <a href={url} title={url} className={className} onClick={(e) => { e.preventDefault(); void withToast(api.openUrl(url), { error: "Couldn't open the link" }); }}>
      {children}
    </a>
  );
}

/** Text exactly as typed, only its web addresses become links. */
export const withLinks = (text: string) =>
  text.split(ADDRESS).map((part, i) => (i % 2 ? <WebLink key={i} url={part} className="text-cyan underline underline-offset-3">{part}</WebLink> : part));

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    out.push(text.slice(at, m.index));
    at = m.index + m[0].length;
    const [, , code, bold, star, line, gone, label, target, wiki, bare] = m;
    const key = m.index;
    if (code !== undefined) out.push(<code key={key}>{code.trim() || code}</code>);
    else if (bold) out.push(<b key={key}>{inline(bold)}</b>);
    else if (star || line) out.push(m[0].startsWith("__") ? <b key={key}>{inline(line)}</b> : <em key={key}>{inline(star || line)}</em>);
    else if (gone) out.push(<s key={key}>{inline(gone)}</s>);
    else if (wiki) out.push(wiki);
    else {
      out.push(<WebLink key={key} url={target ?? bare}>{label ? inline(label) : bare}</WebLink>);
    }
  }
  out.push(text.slice(at));
  return out;
}

const FENCE = /^\s*(`{3,}|~{3,})/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*$/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TABLE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const starts = (l: string) => FENCE.test(l) || HEADING.test(l) || RULE.test(l) || ITEM.test(l) || /^\s*>/.test(l);
const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));

function blocks(lines: string[]): ReactNode[] {
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const key = i;
    const line = lines[i];
    const fence = line.match(FENCE);
    if (!line.trim()) {
      i++;
    } else if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i]);
      i++;
      out.push(<pre key={key}><code>{body.join("\n")}</code></pre>);
    } else if (HEADING.test(line)) {
      const [, marks, text] = line.match(HEADING)!;
      out.push(marks.length < 3 ? <h2 key={key}>{inline(text)}</h2> : <h3 key={key}>{inline(text)}</h3>);
      i++;
    } else if (RULE.test(line)) {
      out.push(<hr key={key} />);
      i++;
    } else if (/^\s*>/.test(line)) {
      const body: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) body.push(lines[i].replace(/^\s*> ?/, ""));
      out.push(<blockquote key={key}>{blocks(body)}</blockquote>);
    } else if (ITEM.test(line)) {
      const first = line.match(ITEM)!;
      const indent = first[1].length;
      const ordered = /\d/.test(first[2]);
      const items: string[][] = [];
      for (; i < lines.length; i++) {
        const item = lines[i].match(ITEM);
        if (item && item[1].length <= indent + 1) {
          if (item[1].length < indent || /\d/.test(item[2]) !== ordered) break;
          items.push([item[3]]);
        } else if (lines[i].trim() ? /^\s/.test(lines[i]) || !starts(lines[i]) && lines[i - 1].trim() : /^\s+\S/.test(lines[i + 1] ?? "") || ITEM.test(lines[i + 1] ?? "")) {
          items[items.length - 1].push(lines[i]);
        } else break;
      }
      const List = ordered ? "ol" : "ul";
      out.push(
        <List key={key} start={ordered ? parseInt(first[2]) : undefined}>
          {items.map(([text, ...more], n) => {
            const task = text.match(/^\[([ xX])\]\s+(.*)$/);
            // What stands under an item loses the indent it shares, however wide the marker is.
            const cut = Math.min(...more.filter((l) => /^\s+\S/.test(l)).map((l) => l.search(/\S/)));
            return (
              <li key={n} className={task ? "list-none" : undefined}>
                {task && <input type="checkbox" checked={task[1] !== " "} disabled readOnly className="mr-2 align-[-3px]" />}
                {inline(task ? task[2] : text)}
                {blocks(more.map((l) => l.slice(Math.min(cut, l.search(/\S|$/)))))}
              </li>
            );
          })}
        </List>
      );
    } else if (line.includes("|") && TABLE.test(lines[i + 1] ?? "")) {
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes("|"); i++) rows.push(cells(lines[i]));
      out.push(
        <div key={key} className="overflow-x-auto">
          <table>
            <thead><tr>{head.map((c, n) => <th key={n}>{inline(c)}</th>)}</tr></thead>
            <tbody>{rows.map((r, n) => <tr key={n}>{head.map((_, k) => <td key={k}>{inline(r[k] ?? "")}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
    } else {
      const body = [line];
      for (i++; i < lines.length && lines[i].trim() && !starts(lines[i]) && !TABLE.test(lines[i + 1] ?? ""); i++) body.push(lines[i]);
      // Assistants break lines on purpose, so a single line break counts.
      out.push(<p key={key} className="whitespace-pre-wrap">{inline(body.join("\n"))}</p>);
    }
  }
  return out;
}

/** A note's own fields, which can stand above it between two lines of dashes, and its text. */
export function noteParts(text: string): { fields: string; body: string } {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  // An answer can open with a line too, so the next one has to look like a field ("created: …", "date created: …"), or be a comment above one.
  const end = lines[0]?.trim() === "---" && /^(?:#.*\n)*["']?[\p{L}\d_-]+(?: [\p{L}\d_-]+)?["']?:/u.test(lines.slice(1).join("\n")) ? lines.indexOf("---", 1) : -1;
  return end > 0 ? { fields: lines.slice(1, end).join("\n"), body: lines.slice(end + 1).join("\n") } : { fields: "", body: lines.join("\n") };
}

export function Markdown({ text, className }: { text: string; className?: string }) {
  const { fields, body } = noteParts(text);
  return (
    <div className={cn("reading", className)}>
      {fields && <p className="whitespace-pre-wrap text-muted">{fields}</p>}
      {blocks(body.split("\n"))}
    </div>
  );
}
