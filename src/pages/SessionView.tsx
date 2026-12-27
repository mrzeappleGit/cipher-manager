import { Fragment, memo, useDeferredValue, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, isSnapshot } from "../api";
import { cartridgeStyle, LabelArt } from "../components/CartridgeArt";
import { MissingSession } from "../components/continuity/Resume";
import { Page } from "../components/Layout";
import { Markdown, withLinks } from "../components/Markdown";
import { Button, cn, EmptyState, ErrorState, Here, Loading, Notice, Switch } from "../components/ui";
import { fmtTime } from "../lib/deck";
import { formatBytes, formatCompact, formatDate, formatDateTime, formatNumber } from "../lib/format";
import { getSettings, useSettings } from "../lib/settings";
import { withToast } from "../lib/toast";
import { useAsync, useCachedAsync } from "../lib/useAsync";
import { tokenTotal, type Message, type SessionDetail, type ToolCall } from "../types";
import { cutAtHits } from "./HistoryResult";
import { modelNames, OTHER_TOOL } from "./ProjectParts";

export default function SessionView() {
  const { projectId = "", sessionId = "" } = useParams();
  const navigate = useNavigate();
  const actingMode = useSettings().actingMode;
  const [showThinking, setShowThinking] = useState(true);
  // Layout already maintains this cache. Opening a transcript should never trigger a fresh scan.
  const { data: projects } = useCachedAsync("projects", () => api.listProjects(), false);
  const project = projects?.find(p => p.id === projectId);
  const { data, error, loading, reload } = useAsync(
    () => api.getSession(projectId, sessionId),
    [projectId, sessionId]
  );
  const shown = loading || error ? null : data;
  const summary = shown?.summary;
  const title = summary?.title || summary?.firstPrompt || "Session";

  const [params, setParams] = useSearchParams();
  const anchor = params.get("msg");
  // A new key for the same address: the same search result was chosen again.
  const { key } = useLocation();

  // Before the page is drawn, so that it opens at the message instead of jumping there.
  useLayoutEffect(() => {
    const el = anchor && shown && document.getElementById(`msg-${anchor}`);
    if (!el) return;
    el.focus({ preventScroll: true });
    // The mark stands at its first line, so a tall message has to begin on screen.
    el.scrollIntoView({ block: el.offsetHeight > innerHeight / 2 ? "start" : "center" });
  }, [anchor, shown, key]);

  const lines = useMemo(() => (shown ? linesOf(shown, showThinking) : []), [shown, showThinking]);
  const [find, setFind] = useState("");
  const [hit, setHit] = useState(""); // what was looked for when a message was opened: its line stays open while the field changes

  return (
    <Page
      fill
      back={{ to: `/projects/${projectId}`, label: "Back to project" }}
      // Without a title of its own it is called after its first message, which can be long.
      title={summary && !summary.title ? <span className="line-clamp-3" title={title}>{title}</span> : title}
      subtitle={summary && (
        <ul className="flex flex-wrap gap-x-4">
          {[
            summary.startTime && `Started ${formatDateTime(summary.startTime)}`,
            `${formatNumber(summary.messageCount)} messages`,
            `${formatCompact(tokenTotal(summary.tokens))} tokens`,
            formatBytes(summary.sizeBytes),
            [OTHER_TOOL[summary.tool ?? ""], modelNames(summary.models)].filter(Boolean).join(", "),
            summary.gitBranch,
          ].map((fact) => fact && <li key={fact}>{fact}</li>)}
        </ul>
      )}
      actions={
        <>
          <Switch label="Thinking" title="Show what the model thought" checked={showThinking} onChange={setShowThinking} />
          <Button
            disabled={!shown}
            onClick={() => withToast(api.revealSession(projectId, sessionId), { error: "Couldn't show the file" })}
          >
            Show in folder
          </Button>
          {actingMode && (
            <Button
              variant="primary"
              disabled={!shown}
              title="Resume this conversation in an in-app agent session"
              onClick={async () => {
                const r = await withToast(
                  api.agentSpawn({
                    bin: getSettings().claudeBin || "claude",
                    resume: { projectId, sessionId },
                    // Codepoint-safe: a split surrogate breaks the JSON spawn body.
                    title: Array.from(title).slice(0, 48).join(""),
                  }),
                  { error: "Couldn't start agent session" }
                );
                if (r) navigate(`/agents?attach=${r.id}`);
              }}
            >
              Resume
            </Button>
          )}
        </>
      }
    >
      {loading && <Loading label="Loading transcript…" />}
      {!loading && error && (
        <MissingSession projectId={projectId} sessionId={sessionId} retry={reload}>
          <ErrorState message={error} onRetry={isSnapshot() ? undefined : reload} />
        </MissingSession>
      )}
      {anchor && shown && !shown.messages.some((m) => m.uuid === anchor) && (
        <div role="status"><Notice tone="warn">The matching message is no longer available. Showing the full transcript.</Notice></div>
      )}
      {shown && (lines.length === 0 ? (
        <EmptyState title="No messages to show." hint="This transcript has no displayable messages." />
      ) : (
        <div className="session-page journal-reader">
          <Finder project={project?.name} lines={lines} thinking={showThinking} find={find} onFind={setFind} here={anchor} onOpen={(msg) => { setHit(find.trim()); setParams({ msg }, { replace: true }); }} />
          <ol className="transcript" aria-label="Session transcript">
            {lines.map(({ day, ...line }, i) => (
              <Fragment key={line.message.uuid ?? i}>
                {day && <li className="day">{day}</li>}
                <Line {...line} thinking={showThinking && !!line.message.thinking} here={!!anchor && line.message.uuid === anchor} find={line.message.uuid === anchor ? hit : ""} />
              </Fragment>
            ))}
          </ol>
        </div>
      ))}
    </Page>
  );
}

/** What a tool gave back is stored as if you had said it. */
const RESULT = "[tool result] ";

interface LineProps {
  message: Message;
  who?: string;
  time?: string;
  tokens?: string;
}

/** The transcript line by line. Like the figures on a scale, a time, a speaker or a count stands only where it changes; each of your messages is a new start. */
function linesOf({ summary, messages }: SessionDetail, thinking: boolean): Array<LineProps & { day?: string }> {
  const seen: Record<string, string | undefined> = { day: formatDate(summary.startTime) };
  const fresh = (kind: string, value: string) => {
    if (seen[kind] === value) return undefined;
    seen[kind] = value;
    return value;
  };
  return messages
    .filter((m) => m.text || m.toolCalls.length || (thinking && m.thinking))
    .map((message, i) => {
      const { role, model, timestamp, isSidechain, tokens } = message;
      const speaks = role !== "system" && !message.text.startsWith(RESULT);
      const who = speaks && fresh("speaker", role === "user" ? `you ${i}` : `${model} ${isSidechain}`) ? (role === "user" ? "You" : OTHER_TOOL[summary.tool ?? ""] ?? "Claude") : undefined;
      if (who) seen.tokens = undefined;
      const day = timestamp ? fresh("day", formatDate(timestamp)) : undefined;
      if (day) seen.time = undefined;
      return {
        message,
        day,
        time: timestamp ? fresh("time", fmtTime(new Date(timestamp))) : undefined,
        who,
        tokens: tokens ? fresh("tokens", formatCompact(tokenTotal(tokens))) : undefined,
      };
    });
}

/** Everything of a message that can be searched, with nothing the switch above has hidden. */
const saidIn = ({ message: m }: LineProps, thinking: boolean) => [m.text, ...m.toolCalls.map(inputText), thinking ? m.thinking : ""].filter(Boolean).join("\n");

/** Finds in the transcript, and until something is typed lists what you asked for. One of them opens at its place. */
function Finder({ project, lines, thinking, find, onFind, here, onOpen }: { project?: string; lines: LineProps[]; thinking: boolean; find: string; onFind: (find: string) => void; here: string | null; onOpen: (uuid: string) => void }) {
  const q = useDeferredValue(find.trim());
  // Once for the first letter, not again for every one.
  const said = useMemo(() => (q ? lines.map((line) => saidIn(line, thinking)) : []), [lines, thinking, !q]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = useMemo(() => lines.flatMap((line, i) => {
    const { uuid, role, text, timestamp } = line.message;
    if (!uuid) return [];
    if (!q) return role === "user" && !text.startsWith(RESULT) && text ? [{ uuid, timestamp, words: text.slice(0, 300) }] : [];
    const all = said[i], at = all.toLowerCase().indexOf(q.toLowerCase());
    return at < 0 ? [] : [{ uuid, timestamp, words: (at > 30 ? "…" : "") + all.slice(at > 30 ? at - 30 : 0, at + 200) }];
  }), [lines, said, q]);
  return (
    <aside className={cn("session-find", !q && "asked")} aria-label="Find in this session">
      <div className="reader-index journal-night">
        <span><LabelArt art={cartridgeStyle(project || "").art} /></span>
        <div><strong>Session journal</strong>{project && <p title={project}>{project}</p>}</div>
      </div>
      <input className="field" type="search" aria-label="Find in this session" placeholder="Find in this session" value={find} onChange={(e) => onFind(e.target.value)} />
      <h2 role="status">{q ? (rows.length ? `${rows.length} ${rows.length === 1 ? "message" : "messages"}` : `Nothing with “${q}”`) : rows.length > 0 && "What you asked"}</h2>
      <ul>
        {rows.map(({ uuid, timestamp, words }) => (
          <li key={uuid}>
            <button type="button" aria-current={uuid === here || undefined} onClick={() => onOpen(uuid)}>
              <span>{cutAtHits(words, [q]).map((part, i) => (i % 2 ? <b key={i}>{part}</b> : part))}</span>
              {timestamp && <small>{fmtTime(new Date(timestamp))}</small>}
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}

const Line = memo(function Line({ message: m, who, time, tokens, thinking, here, find }: LineProps & { thinking: boolean; here: boolean; find: string }) {
  const results = m.text.startsWith(RESULT) ? m.text.slice(RESULT.length).split(`\n\n${RESULT}`) : null;
  const system = m.role === "system";
  const own = m.role === "user" && !results;
  // What was found in a closed line is open when you get there.
  const has = (text: string) => !!find && text.toLowerCase().includes(find.toLowerCase());
  return (
    <li id={m.uuid ? `msg-${m.uuid}` : undefined} tabIndex={here ? -1 : undefined} aria-current={here || undefined} className={cn(own && "yours", who && "starts")}>
      {here && <Here />}
      <div className="who">
        {who && <b>{who}</b>}
        {(time || here) && (
          <time dateTime={m.timestamp ?? undefined} title={formatDateTime(m.timestamp)}>
            {time ?? (m.timestamp && fmtTime(new Date(m.timestamp)))}
          </time>
        )}
        {who && m.model && <span>{modelNames([m.model])}</span>}
        {who && m.isSidechain && <span>subagent</span>}
        {tokens && <span>{tokens} tokens</span>}
      </div>
      <div className="said">
        {thinking && m.thinking && (
          <Fold name="Thinking" about={m.thinking.replace(/[*#`]/g, "")} open={has(m.thinking)}><Markdown text={m.thinking} className="text-muted" /></Fold>
        )}
        {results?.map((r, i) => <Fold key={i} name="Result" about={r} open={here}><pre className={MONO}>{r}</pre></Fold>)}
        {system && <p className="selectable text-muted">{m.text.replace(/^\[system: (\w+)\]$/, (_, kind: string) => `System: ${kind.replace(/_/g, " ")}`)}</p>}
        {/* Your own words exactly as typed: as Markdown, __init__ or indented code would lose characters. */}
        {own && m.text && <p className={cn("selectable whitespace-pre-wrap", m.text.length < 300 && "font-semibold")}>{withLinks(m.text)}</p>}
        {!own && !results && !system && m.text && <Markdown text={m.text} />}
        {m.toolCalls.map((t, i) => <Tool key={i} tool={t} open={has(inputText(t))} />)}
      </div>
    </li>
  );
});

const MONO = "selectable font-mono text-xs leading-normal whitespace-pre-wrap wrap-anywhere";

/** One quiet line that opens. */
function Fold({ name, about, open, children }: { name: string; about: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="group">
      <summary className="truncate py-0.5 text-muted hover:text-text max-md:py-2.5">
        {name}<span className="group-open:hidden">: {about.trim().slice(0, 200)}</span>
      </summary>
      <div className="reader-fold pt-1.5 pb-2 pl-3.25">{children}</div>
    </details>
  );
}

/** Ends JSON that stops in the middle. */
function closed(json: string): string {
  let ends = "", quoted = false;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (quoted && c === "\\") i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "{" || c === "[")) ends = (c === "{" ? "}" : "]") + ends;
    else if (!quoted && (c === "}" || c === "]")) ends = ends.slice(1);
  }
  return json + (quoted ? '"' : "") + ends;
}

/** How the backend marks a long input that it cut (parse.rs). */
const CUT = " …[truncated]";

/** A tool's input by name and value. */
function inputOf({ inputPreview }: ToolCall): Record<string, string> {
  const cut = inputPreview.endsWith(CUT);
  const json = cut ? inputPreview.slice(0, -CUT.length) : inputPreview;
  // Cut inside a name or an escape, it can't be closed there, only a few characters before.
  for (let end = json.length; end > 0; end--) {
    try {
      const values = Object.entries(JSON.parse(closed(json.slice(0, end))) as object).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v, null, 2)]);
      if (cut && values.length) values[values.length - 1][1] += CUT;
      return Object.fromEntries(values);
    } catch {
      if (!cut) break;
    }
  }
  return { input: inputPreview };
}

/** The same as it reads on the page: in JSON a path has every backslash twice. */
const inputText = (t: ToolCall) => Object.values(inputOf(t)).join("\n");

/** "browser_batch (claude-in-chrome)" for mcp__claude-in-chrome__browser_batch. A server that is only an id says nothing. */
const toolName = (name: string) => name.replace(/^mcp__(.+?)__(.+)$/, (_, server: string, tool: string) => (/^[\da-f]{8}-/.test(server) ? tool : `${tool} (${server})`));

function Tool({ tool, open }: { tool: ToolCall; open: boolean }) {
  const input = inputOf(tool);
  // A file is known by its end.
  const file = input.file_path?.replace(/^.*(?=([\\/][^\\/]+){3}$)/, "…");
  const about = input.description ?? file ?? input.pattern ?? input.query ?? input.command ?? Object.values(input)[0] ?? "";
  return (
    <Fold name={toolName(tool.name)} about={about} open={open}>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1">
        {Object.entries(input).map(([name, value]) => (
          <Fragment key={name}>
            <dt className="text-muted">{name.replace(/_/g, " ")}</dt>
            <dd><pre className={MONO}>{value}</pre></dd>
          </Fragment>
        ))}
      </dl>
    </Fold>
  );
}
