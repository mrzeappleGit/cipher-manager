import { Plus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, isSnapshot, isTauri } from "../api";
import { CalendarCity, CalendarList, type View } from "../components/CalendarCity";
import { openMeeting, openTask, useDeckData } from "../components/DeckReminders";
import { Hero, Page } from "../components/Layout";
import { Markdown } from "../components/Markdown";
import { ActionText } from "../components/MeetingActions";
import { actionParts, NoteActions, PrepFollowUps, TodoMeetingLink } from "../components/MeetingFollowUp";
import { SpeakButton } from "../components/SpeakButton";
import { Announce, Button, cn, ErrorState, Field, focusGroup, IconButton, Loading, Modal, Notice, Press, Section, Spinner, Status, Switch } from "../components/ui";
import { isProviderReady, suggestTodos, summarizeDeck } from "../lib/ai";
import { useDay } from "../lib/day";
import * as deck from "../lib/deck";
import { addTodo, clearDoneTodos, removeTodo, toggleIgnore, toggleTodo, useIgnored, useTodos, useTodoStatus } from "../lib/deckStore";
import { formatDate, formatDateTime, formatDay } from "../lib/format";
import { isPhone, useWindowSize } from "../lib/frame";
import {
  aiExtractTasks,
  aiNameSpeakers,
  aiSummarize,
  importAudioNote,
  onlyMe,
  parseMeetingNote,
  renameSpeakers,
  retryRecordingNote,
  transcriptSpeakers,
  useMeetingRec,
  withSummary,
  withTasks,
} from "../lib/meetingRec";
import { matchingPeoplePages, rebuildPeoplePages } from "../lib/people";
import { buildPrep, type PrepData } from "../lib/prep";
import { keyRef } from "../lib/secrets";
import { getSettings, setSettings, toggleHiddenField, toggleHiddenTag, useSettings } from "../lib/settings";
import { noteLink } from "../lib/sourceLinks";
import { notify, withToast } from "../lib/toast";
import { useAsync, useCachedAsync } from "../lib/useAsync";
import type { DocFile, HaEntity, RecordingFile, TaskDetail } from "../types";

type Buckets = Record<deck.Bucket, deck.ParsedTask[]>;

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const errorText = (e: unknown) => String((e as { message?: string })?.message ?? e);
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Open a note of the vault in Obsidian. `rel` is its path inside the vault. */
const openNote = (rel: string) =>
  withToast(api.openUrl(`obsidian://open?path=${encodeURIComponent(`${getSettings().vaultDir.trim().replace(/[/\\]+$/, "")}/${rel}`)}`), { error: "Couldn't open Obsidian" });

export default function DeckPage() {
  const settings = useSettings();
  // Fetched and refreshed every 5 minutes by the shared hook, see DeckReminders.
  const { data, error, loading, reload, updatedAt } = useDeckData();
  const day = useDay();
  const { now } = day;
  const phone = isPhone(useWindowSize());

  const [view, setView] = useState<View>("day");
  const [task, setTask] = useState<deck.ParsedTask | null>(null);
  const [event, setEvent] = useState<{ e: deck.ParsedEvent; prepare?: boolean } | null>(null);

  const tasks = useMemo(() => {
    const hidden = new Set(settings.hiddenTags.map((t) => t.toLowerCase()));
    const mineOnly = settings.deckMineOnly && settings.asanaMe.trim() !== "";
    return (data ? deck.parseTasks(data) : [])
      .filter((t) => !t.tags.some((tag) => hidden.has(tag.toLowerCase())) && (!mineOnly || sameName(t.assignee ?? "", settings.asanaMe)))
      .sort((a, b) => a.due.getTime() - b.due.getTime());
  }, [data, settings.hiddenTags, settings.deckMineOnly, settings.asanaMe]);

  const today = [...day.allDay, ...day.timed];
  const buckets: Buckets = { Overdue: [], Today: [], Upcoming: [] };
  for (const t of tasks) buckets[deck.taskBucket(t.due, now)].push(t);
  const sample = deck.sampleParts(data?.source ?? "");

  const calendar = {
    day, error, view, onView: setView,
    onOpen: (e: deck.ParsedEvent) => setEvent({ e }),
    onPrepare: settings.vaultDir.trim() ? (e: deck.ParsedEvent) => setEvent({ e, prepare: true }) : undefined,
  };

  return (
    <Page title={phone ? "Calendar & tasks" : undefined}>
      {phone ? <CalendarList {...calendar} /> : <Hero><CalendarCity {...calendar} /></Hero>}
      {sample.tasks && (
        <Notice>
          These tasks are samples.{" "}
          <Link to="/settings?tab=calendar" className="link">{sample.events ? "Connect your calendar and Asana" : "Connect Asana"}</Link>
        </Notice>
      )}
      {!!data?.notes.length && <Notice tone="warn">{data.notes.map((n, i) => <p key={i} className="selectable">{n}</p>)}</Notice>}

      <Tasks
        buckets={buckets}
        stats={deck.computeStats(day.events, tasks, now)}
        total={tasks.length}
        sample={sample.tasks}
        now={now}
        synced={updatedAt !== null && !isSnapshot() ? new Date(updatedAt) : null}
        onOpen={setTask}
        state={loading ? <Loading label="Reading your tasks…" /> : error && <ErrorState message="Your tasks couldn't load." onRetry={reload} />}
      >
        <MyList today={today} buckets={buckets} now={now} ready={!!data} />
        <MeetingNotes key={settings.vaultDir} events={day.events} />
        <QuickScripts />
        {settings.haUrl.trim() && settings.haEntities.length > 0 && <HomeCard />}
      </Tasks>

      {task && <TaskDialog task={task} now={now} onClose={() => setTask(null)} />}
      {event && <EventDialog key={JSON.stringify([settings.vaultDir, settings.notesDir])} {...event} now={now} onClose={() => setEvent(null)} />}
    </Page>
  );
}

/** One column below the city: its name, how many, its rows. */
const Column = ({ title, n, className, children }: { title: string; n?: number; className?: string; children: ReactNode }) => (
  <section className={cn("column", className)}>
    <h2>{title}{!!n && <span> {n}</span>}</h2>
    {children}
  </section>
);

// ---------------------------------------------------------------------------
// The day in short
// ---------------------------------------------------------------------------

function useDaySummary(today: deck.ParsedEvent[], buckets: Buckets, now: Date) {
  const settings = useSettings();
  const ignored = useIgnored();
  const todos = useTodos();
  const key = `cipher-manager.deck-summary.${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    try {
      setText(localStorage.getItem(key));
    } catch {
      /* no storage: the summary lives until you leave the page */
    }
  }, [key]);

  async function run() {
    setBusy(true);
    try {
      const keep = (t: deck.ParsedTask) => !ignored.has(deck.taskKey(t));
      const name = (t: deck.ParsedTask) => `${t.name} (${t.proj})`;
      // The last comment or two on overdue and today's tasks, for context.
      let comments: string[] = [];
      const token = keyRef("asana-token", settings.asanaToken);
      const due = [...buckets.Overdue, ...buckets.Today].filter(keep);
      const ids = due.map((t) => t.id).filter(Boolean).slice(0, 10);
      if (token && ids.length) {
        try {
          const names = new Map(due.map((t) => [t.id, t.name]));
          comments = (await api.getTaskComments(token, ids)).flatMap((x) => x.comments.map((c) => `${names.get(x.id) ?? "Task"} — ${c.author}: "${c.text.slice(0, 220)}"`));
        } catch {
          /* comments are best-effort */
        }
      }
      const out = await summarizeDeck({
        dateLabel: now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }),
        events: today.map((e) => ({ time: deck.isAllDay(e) ? "All day" : deck.fmtTime(e.start), title: e.title, location: e.location, kind: e.kind })),
        overdue: buckets.Overdue.filter(keep).map(name),
        dueToday: buckets.Today.filter(keep).map(name),
        upcoming: buckets.Upcoming.filter(keep).slice(0, 8).map((t) => `${t.name} (${t.proj}, ${deck.dueLabel(t.due, now)})`),
        todos: todos.filter((t) => !t.done).map((t) => t.text),
        comments,
      });
      setText(out);
      try {
        localStorage.setItem(key, out);
      } catch {
        /* see above */
      }
    } catch (e) {
      notify.error(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return { text, busy, run, ready: isProviderReady(settings) };
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

const FIRST = 10;
/** What comes up in one list, or in three once it is long: up to Sunday, the week after, and the rest. */
const PARTS = ["This week", "Next week", "Later"] as const;
function partOf(due: Date, now: Date): (typeof PARTS)[number] {
  const monday = (d: Date) => deck.startOfDay(d).getTime() - ((d.getDay() + 6) % 7) * 864e5;
  const weeks = Math.round((monday(due) - monday(now)) / (7 * 864e5));
  return PARTS[Math.min(2, Math.max(0, weeks))];
}

function Tasks({ buckets, stats, total, sample, now, synced, onOpen, state, children }: { buckets: Buckets; stats: deck.DeckStats; total: number; sample: boolean; now: Date; synced: Date | null; onOpen: (t: deck.ParsedTask) => void; state: ReactNode; children: ReactNode }) {
  const settings = useSettings();
  const { width } = useWindowSize();
  const [query, setQuery] = useState("");
  const [all, setAll] = useState<string[]>([]);
  const q = query.trim().toLowerCase();
  const match = (t: deck.ParsedTask) => !q || [t.name, t.proj, t.section, t.assignee].some((x) => x?.toLowerCase().includes(q));
  const filterable = total > 0 || settings.deckMineOnly;

  // My list stands in the last of four columns. The other three are for tasks, so what comes up is split when they are free.
  const due = (["Overdue", "Today"] as const).map((name) => ({ name: name as string, tasks: buckets[name] })).filter((g) => g.tasks.length);
  const parts = PARTS.map((name) => ({ name: name as string, tasks: buckets.Upcoming.filter((t) => partOf(t.due, now) === name) })).filter((g) => g.tasks.length);
  const split = buckets.Upcoming.length > 8 && width >= 1180 && parts.length <= 3 - due.length;
  const coming = split ? parts : [{ name: "Coming up", tasks: buckets.Upcoming }];
  const list = ({ name, tasks }: { name: string; tasks: deck.ParsedTask[] }) => {
    const found = tasks.filter(match);
    if (!found.length) return null;
    const cut = !q && !due.some((g) => g.name === name) && found.length > FIRST;
    const open = all.includes(name);
    return (
      <Column key={name} title={name} n={found.length}>
        <ul>{(cut && !open ? found.slice(0, FIRST) : found).map((t, i) => <TaskRow key={t.id || i} t={t} now={now} onOpen={onOpen} />)}</ul>
        {cut && <button type="button" className="link more" aria-label={`${open ? "Show fewer" : `Show ${found.length - FIRST} more`} under ${name}`} onClick={() => setAll(open ? all.filter((n) => n !== name) : [...all, name])}>{open ? "Show fewer" : `Show ${found.length - FIRST} more`}</button>}
      </Column>
    );
  };
  const [first, rest] = [due.map(list).filter(Boolean), coming.map(list).filter(Boolean)];
  // Three columns have one for what is due by today.
  const pair = width < 1180 && first.length > 1;
  const none = !!state || first.length + rest.length === 0;
  const facts = [
    total > 0 && (sample ? count(total, "sample task") : `${count(total, "task")} from Asana`),
    total > 0 && `${stats.tasksDueThisWeek} due this week`,
    stats.overdue > 0 && `${stats.overdue} overdue`,
    synced && `synced ${deck.relLabel(synced, now)}`,
  ].filter(Boolean).join(", ");
  return (
    <div className="deck">
      {(filterable || facts) && (
        <div className="finds">
          {filterable && <input type="search" className="field" aria-label="Filter tasks" placeholder="Filter tasks" title="By name, project, section or person" value={query} onChange={(e) => setQuery(e.target.value)} />}
          {filterable && settings.asanaMe.trim() && <Switch label="Only mine" checked={settings.deckMineOnly} onChange={(deckMineOnly) => setSettings({ deckMineOnly })} />}
          {facts && <p>{facts}</p>}
        </div>
      )}
      {/* My list reaches down beside the groups in the second row. */}
      <div className="columns" style={{ "--mine": none ? 2 : (pair ? 1 : first.length) + rest.length + 1 } as CSSProperties}>
        {state ? <Column title="Tasks">{state}</Column> : none && <Column title="Tasks"><p className="text-muted">{q ? `No task matches “${query.trim()}”.` : "No open tasks."}</p></Column>}
        {pair ? <div className="column pair">{first}</div> : first}
        {rest}
        {children}
      </div>
      <Announce>{q && total > 0 && `${count([...buckets.Overdue, ...buckets.Today, ...buckets.Upcoming].filter(match).length, "task")} found`}</Announce>
    </div>
  );
}

const isPriority = (name: string) => /priorit|urgen/i.test(name);
/** "High" as "high" in the middle of a line. "P1" stays "P1". */
const inLine = (word: string) => (/^[A-Z][a-z]/.test(word) ? word[0].toLowerCase() + word.slice(1) : word);

/** Where a task stands: its Asana section, unless that only says it is open. */
function taskState(section: string | null): { word: string; blocked?: boolean } | null {
  if (!section || /^(to.?do|untitled section|recently assigned)$/i.test(section)) return null;
  if (/block|waiting|on hold/i.test(section)) return { word: inLine(section), blocked: true };
  return { word: /progress|doing|review/i.test(section) ? inLine(section) : section };
}

function TaskRow({ t, now, onOpen }: { t: deck.ParsedTask; now: Date; onOpen: (t: deck.ParsedTask) => void }) {
  const { hiddenFields, asanaMe } = useSettings();
  const ignored = useIgnored().has(deck.taskKey(t));
  const fields = t.fields.filter((f) => !hiddenFields.some((h) => sameName(h, f.name)));
  const priority = fields.find((f) => isPriority(f.name));
  const state = taskState(t.section);
  const bucket = deck.taskBucket(t.due, now);
  const when = bucket === "Overdue" ? `since ${deck.dueWhen(t.due, now)}` : bucket === "Today" && !deck.hasDueTime(t.due) ? null : deck.dueWhen(t.due, now);
  const more = [
    t.assignee && !sameName(t.assignee, asanaMe) && t.assignee,
    ...fields.filter((f) => f !== priority).map((f) => `${f.name} ${f.value}`),
    ...t.tags.map((tag) => `#${tag}`),
    t.numSubtasks > 0 && count(t.numSubtasks, "subtask"),
    ignored && "not in the summary",
  ].filter(Boolean).join(", ");
  return (
    <li>
      <button type="button" className="row task" onClick={() => onOpen(t)}>
        <b>{t.name}</b>
        <small>
          {[t.proj, when, priority && inLine(priority.value), !state?.blocked && state?.word].filter(Boolean).join(", ")}
          {state?.blocked && <>, <Status tone="warn">{state.word}</Status></>}
          {more && `, ${more}`}
        </small>
      </button>
    </li>
  );
}

function TaskDialog({ task, now, onClose }: { task: deck.ParsedTask; now: Date; onClose: () => void }) {
  // A sample task has no id, and nothing more to read.
  const { data: detail, loading, error, reload } = useAsync<TaskDetail | null>(() => (task.id ? api.getTaskDetail(keyRef("asana-token", getSettings().asanaToken), task.id) : Promise.resolve(null)), [task.id]);
  const { hiddenFields } = useSettings();
  const ignored = useIgnored().has(deck.taskKey(task));
  const empty = detail && !detail.notes?.trim() && !detail.subtasks.length && !detail.comments.length && !detail.attachments.length;
  const due = `${formatDay(task.due.toISOString())}${deck.hasDueTime(task.due) ? `, ${deck.fmtTime(task.due)}` : ""}`;
  return (
    <Modal
      open
      size="lg"
      title={task.name}
      onClose={onClose}
      actions={
        <>
          <Button onClick={() => withToast(navigator.clipboard.writeText(task.name), { success: "Title copied", error: "Couldn't copy" })}>Copy title</Button>
          {task.url && <Button variant="primary" onClick={() => openTask(task.url)}>Open in Asana</Button>}
        </>
      }
    >
      <div className="grid grid-cols-1 gap-6">
        <dl className="pairs">
          <dt>Due</dt>
          <dd>{deck.taskBucket(task.due, now) === "Overdue" ? <Status tone="bad">{due}</Status> : due}</dd>
          <dt>Project</dt>
          <dd>{task.proj}</dd>
          {task.section && <><dt>Section</dt><dd>{task.section}</dd></>}
          {task.assignee && <><dt>Assigned to</dt><dd>{task.assignee}</dd></>}
          {task.tags.length > 0 && (
            <>
              <dt>Tags</dt>
              <dd className="flex flex-wrap gap-x-5 gap-y-1">
                {task.tags.map((tag) => (
                  <span key={tag}>
                    #{tag}{" "}
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        toggleHiddenTag(tag);
                        notify.info(`Tasks tagged #${tag} are hidden now. You can bring them back in Settings.`);
                        onClose();
                      }}
                    >
                      Hide these tasks
                    </button>
                  </span>
                ))}
              </dd>
            </>
          )}
        </dl>
        <Switch label="Use this task in the day summary" checked={!ignored} onChange={() => toggleIgnore(deck.taskKey(task))} />
        {task.fields.length > 0 && (
          <Section small title="Fields" right="Show in the list">
            {task.fields.map((f) => (
              <div key={f.name} className="flex min-h-8 items-center gap-4">
                <span className="w-32 flex-none truncate text-muted" title={f.name}>{f.name}</span>
                <span className="min-w-0 flex-1">{f.value}</span>
                <Switch hideLabel label={`Show ${f.name} in the task list`} checked={!hiddenFields.some((h) => sameName(h, f.name))} onChange={() => toggleHiddenField(f.name)} />
              </div>
            ))}
          </Section>
        )}
        {loading && <Loading label="Reading the task…" />}
        {error && <ErrorState message={error} onRetry={reload} />}
        {empty && <p className="text-muted">No description, comments or subtasks.</p>}
        {!!detail?.notes?.trim() && (
          <Section small title="Description">
            <p className="reading whitespace-pre-wrap break-words">{detail.notes.trim()}</p>
          </Section>
        )}
        {!!detail?.subtasks.length && (
          <Section small title={count(detail.subtasks.length, "subtask")}>
            {detail.subtasks.map((s, i) => (
              <label key={i} className="flex items-center gap-2.5 py-1">
                <input type="checkbox" checked={s.completed} disabled />
                <span className={cn("min-w-0", s.completed && "text-muted")}>{s.name}</span>
              </label>
            ))}
          </Section>
        )}
        {!!detail?.comments.length && (
          <Section small title={count(detail.comments.length, "comment")}>
            <div className="grid gap-3 pt-1">
              {detail.comments.map((c, i) => (
                <div key={i}>
                  <p><b>{c.author}</b>{c.createdAt && <span className="text-muted"> {formatDateTime(c.createdAt)}</span>}</p>
                  <p className="reading whitespace-pre-wrap break-words">{c.text}</p>
                </div>
              ))}
            </div>
          </Section>
        )}
        {!!detail?.attachments.length && (
          <Section small title={count(detail.attachments.length, "attachment")}>
            {detail.attachments.map((a, i) => (
              <p key={i} className="truncate py-1">{a.url ? <button type="button" className="link" onClick={() => withToast(api.openUrl(a.url!), { error: "Couldn't open the attachment" })}>{a.name}</button> : a.name}</p>
            ))}
          </Section>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// A meeting
// ---------------------------------------------------------------------------

const KIND = { Video: "video call", Room: "in person", Block: "blocked time", Other: "" };

/** `prepare` looks up the notes at once. */
function EventDialog({ e, prepare, now, onClose }: { e: deck.ParsedEvent; prepare?: boolean; now: Date; onClose: () => void }) {
  // Pages of people whose name is in the title: the brief for a 1:1.
  const { data: people } = useAsync(() => matchingPeoplePages(e.title), [e.title]);
  const vaultDir = useSettings().vaultDir.trim();
  const recording = useMeetingRec().phase !== "idle";
  const [prep, setPrep] = useState<PrepData | null>(null);
  const [busy, setBusy] = useState(false);
  const today = deck.sameDay(e.start, now);
  const place = deck.whereOf(e);
  // Join opens the link that the calendar reader chose. Another one in the place can only be read here.
  const link = e.location.match(/https?:\/\/\S+/i)?.[0];
  const other = link && link !== e.url;
  // "Zoom" says that it is a video call.
  const kind = e.kind === "Video" && /zoom|teams|meet|webex|\.\w+$/i.test(place) ? "" : KIND[e.kind];
  const started = useRef(false);
  useEffect(() => {
    if (!prepare || started.current) return;
    started.current = true; // once, also where effects run twice
    void runPrep();
  });

  async function runPrep() {
    setBusy(true);
    try {
      setPrep(await buildPrep(e.title));
    } catch (err) {
      notify.error(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      size="lg"
      title={e.title}
      onClose={onClose}
      actions={
        <>
          {isTauri() && (
            <Button
              disabled={recording}
              title="Pick a recording of this meeting. It is transcribed, summarized and filed under this meeting's title."
              onClick={() =>
                void api.pickAudioFile().then((path) => {
                  if (!path) return;
                  onClose();
                  void importAudioNote(path, e.title);
                })
              }
            >
              Transcribe a recording
            </Button>
          )}
          {vaultDir && <Button disabled={busy} onClick={() => void runPrep()}>{busy && <Spinner />}Prepare from my notes</Button>}
          {e.url && <Button variant="primary" onClick={() => openMeeting(e.url)}>Join call</Button>}
        </>
      }
    >
      <div className="grid grid-cols-1 gap-6">
        <dl className="pairs">
          <dt>When</dt>
          <dd>
            {!today && `${formatDay(e.start.toISOString())}, `}
            {deck.isAllDay(e) ? "all day" : [deck.fmtRange(e.start, e.end), e.end > e.start && deck.durLabel(deck.minutesBetween(e.start, e.end))].filter(Boolean).join(", ")}
            {today && !deck.isAllDay(e) && <span className="text-muted"> ({e.end <= now ? "over" : e.start <= now ? `ends ${deck.relLabel(e.end, now)}` : `starts ${deck.relLabel(e.start, now)}`})</span>}
          </dd>
          {(kind || place) && <><dt>Where</dt><dd className="selectable wrap-anywhere">{[other ? e.location : place, kind].filter(Boolean).join(", ")}</dd></>}
          {e.who && <><dt>Who</dt><dd>{e.who}</dd></>}
          {!!people?.length && (
            <>
              <dt>Your notes on</dt>
              <dd className="flex flex-wrap gap-x-4">{people.map((p) => <Link key={p.rel} className="link" title="Open action items and past meetings with this person" to={noteLink(vaultDir, p.rel, "vault")}>{p.name}</Link>)}</dd>
            </>
          )}
        </dl>
        {e.description?.trim() ? <p className="reading whitespace-pre-wrap break-words">{e.description.trim()}</p> : <p className="text-muted">The invite has no text.</p>}
        {prep && <Prep prep={prep} />}
        <Announce>{prep && !busy && (nothingIn(prep) ? "Nothing on file for this meeting yet." : "Your notes for this meeting are below its details.")}</Announce>
      </div>
    </Modal>
  );
}

const nothingIn = (prep: PrepData) => !prep.followUps.length && !prep.lastMeeting && !prep.related.length;

function Prep({ prep }: { prep: PrepData }) {
  const { vaultDir, notesDir } = useSettings();
  if (nothingIn(prep))
    return <p className="text-muted">Nothing on file yet. This fills in once meetings with these people are recorded.</p>;
  return (
    <>
      <PrepFollowUps actions={prep.followUps} />
      {prep.lastMeeting && (
        <Section small title="Last time" right={prep.lastMeeting.date ? formatDate(prep.lastMeeting.date) : undefined}>
          <p className="pt-1 pb-2"><Link className="link inline-block max-w-full" to={noteLink(vaultDir, prep.lastMeeting.rel, "vault")}>{prep.lastMeeting.title}</Link></p>
          {prep.lastMeeting.summary ? <Markdown text={prep.lastMeeting.summary} /> : <p className="text-muted">No summary recorded.</p>}
        </Section>
      )}
      {prep.related.length > 0 && (
        <Section small title="Related notes">
          {prep.related.map((r) => (
            <p key={r.rel} className="py-1">
              <Link className="link block w-fit max-w-full truncate" title={r.snippet} to={noteLink(notesDir?.trim() || vaultDir, r.rel)}>{r.name}</Link>
            </p>
          ))}
        </Section>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// My list
// ---------------------------------------------------------------------------

/** Your own to-dos, and under them the day in a few sentences. */
function MyList({ today, buckets, now, ready: read }: { today: deck.ParsedEvent[]; buckets: Buckets; now: Date; ready: boolean }) {
  const summary = useDaySummary(today, buckets, now);
  const todos = useTodos();
  const status = useTodoStatus();
  const readOnly = isSnapshot() || status !== "ready";
  const ready = isProviderReady(useSettings());
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const done = todos.filter((t) => t.done).length;

  async function suggest() {
    setBusy(true);
    try {
      const known = todos.map((t) => t.text.toLowerCase());
      const items = await suggestTodos({
        dateLabel: now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }),
        agenda: today.map((e) => (deck.isAllDay(e) ? `All day ${e.title}` : `${deck.fmtTime(e.start)} ${e.title}`)),
        tasks: [...buckets.Overdue, ...buckets.Today, ...buckets.Upcoming].slice(0, 15).map((t) => `${t.name} (${t.proj})`),
        existing: todos.filter((t) => !t.done).map((t) => t.text),
      });
      const fresh = items.filter((i) => !known.includes(i.toLowerCase()));
      fresh.forEach(addTodo);
      if (fresh.length) notify.success(`Added ${count(fresh.length, "to-do")}`);
      else notify.info("No new suggestions");
    } catch (e) {
      notify.error(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Column title="My list" n={todos.length - done} className="mine">
      {status === "error" && <Notice tone="bad">Your saved list couldn't load. Reopen Cipher to try again.</Notice>}
      <ul>
        {todos.map((t) => {
          const { who, text } = t.meeting ? actionParts(t.text) : { who: null, text: t.text };
          return (
            <li key={t.id} className="flex items-center gap-1.5">
              <div className="relative isolate flex min-w-0 flex-1 flex-col">
                {/* The whole row ticks, apart from the link to its meeting. */}
                <label className="flex grow gap-3 *:relative before:absolute before:inset-0 before:-z-1">
                  <input type="checkbox" checked={t.done} disabled={readOnly} onChange={() => toggleTodo(t.id)} />
                  {t.meeting ? <ActionText text={text} done={t.done} /> : <span className={cn("min-w-0 break-words", t.done && "text-muted line-through")}>{text}</span>}
                </label>
                {t.meeting && <div className="ml-7 text-xs text-faint"><TodoMeetingLink source={t.meeting} who={who && onlyMe(who) ? null : who} /></div>}
              </div>
              <IconButton title={`Remove ${text}`} disabled={readOnly} onClick={(e) => { focusGroup(e.currentTarget); removeTodo(t.id); }}><X /></IconButton>
            </li>
          );
        })}
      </ul>
      <form
        className="field-box"
        onSubmit={(e) => {
          e.preventDefault();
          addTodo(text);
          setText("");
        }}
      >
        <input aria-label="Add a to-do" placeholder="Add a to-do" disabled={readOnly} value={text} onChange={(e) => setText(e.target.value)} />
        <Press type="submit" title="Add" aria-label="Add" disabled={readOnly || !text.trim()}><Plus /></Press>
      </form>
      <div className="acts">
        {summary.ready ? (
          <Button onClick={() => void summary.run()} disabled={summary.busy || !read}>{summary.busy && <Spinner />}{summary.text ? "Summarize again" : "Summarize my day"}</Button>
        ) : (
          <Link to="/settings?tab=ai" className="btn" title="A summary of your day needs an AI provider">Set up day summaries</Link>
        )}
        {ready && <Press type="button" className="link" disabled={readOnly || busy} title="Suggest to-dos from your meetings and tasks" onClick={() => void suggest()}>{busy ? "Looking…" : "Suggest"}</Press>}
        {done > 0 && <button type="button" className="link" disabled={readOnly} onClick={(e) => { focusGroup(e.currentTarget); clearDoneTodos(); }}>Clear {done} done</button>}
      </div>
      {(summary.text || summary.busy) && (
        <section className="short">
          <div className="group-head small"><h3>Your day in short</h3>{summary.text && <SpeakButton id="deck-summary" text={summary.text} />}</div>
          {summary.text ? <p className="reading whitespace-pre-line">{summary.text}</p> : <Loading label="Summarizing your day…" />}
        </section>
      )}
    </Column>
  );
}

// ---------------------------------------------------------------------------
// Meeting notes from the recorder (output/meetings in the vault)
// ---------------------------------------------------------------------------

const isMeetingNote = (d: DocFile) => d.name.toLowerCase().replace(/\\/g, "/").includes("output/meetings/");
const fileName = (d: DocFile) => d.name.split(/[\\/]/).pop() ?? d.name;
/** "2026-12-18 product-review.md" as its words and its day. */
function noteName(d: DocFile) {
  const [, day, words] = fileName(d).replace(/\.md$/i, "").match(/^(\d{4}-\d{2}-\d{2})?[\s_-]*(.*)$/)!;
  return { words: words || day, day: day ?? d.modified };
}

type NoteWork = "summary" | "tasks" | "names" | "rename";

function MeetingNotes({ events }: { events: deck.ParsedEvent[] }) {
  const vaultDir = useSettings().vaultDir.trim();
  const idle = useMeetingRec().phase === "idle";
  // Read again when the recorder is done: it has just written a note.
  const { data, error, loading, reload } = useAsync<DocFile[]>(() => (vaultDir || isSnapshot() ? api.listVault(vaultDir) : Promise.resolve([])), [vaultDir, idle]);
  const [open, setOpen] = useState<DocFile | null>(null);
  // What the AI is doing, by the note's path. Kept out here: it goes on, and writes, when the note's dialog is closed.
  const [working, setWorking] = useState<Record<string, NoteWork | undefined>>({});
  const [writeUp, setWriteUp] = useState<RecordingFile | "import" | null>(null);

  const all = (data ?? []).filter(isMeetingNote);
  const notes = [...all].sort((a, b) => (b.modified ?? "").localeCompare(a.modified ?? "")).slice(0, 6);

  // Recordings of the last two weeks that never became a note, matched by the notes' `audio:` line.
  const { data: orphans } = useAsync<RecordingFile[]>(async () => {
    if (!vaultDir || !data) return [];
    const recent = (await api.listRecordings().catch(() => [] as RecordingFile[])).filter((r) => r.modified && new Date(r.modified).getTime() >= Date.now() - 14 * 86_400_000);
    if (!recent.length) return [];
    // Only a note from the oldest recording's day or later can belong to one.
    const oldest = recent.map((r) => r.modified!.slice(0, 10)).sort()[0];
    const used = new Set<string>();
    await Promise.all(
      all.filter((d) => fileName(d).slice(0, 10) >= oldest).map(async (d) => {
        const audio = (await api.readVaultFile(vaultDir, d.path).catch(() => "")).match(/^audio: (.+)$/m)?.[1];
        if (audio) used.add(audio.trim().split("/").pop()!.toLowerCase());
      })
    );
    return recent.filter((r) => !used.has(r.name.toLowerCase()));
  }, [vaultDir, data]);

  if (!vaultDir) return null;
  return (
    <Column title="Meeting notes">
      {!!orphans?.length && (
        <div className="pb-3">
          <Status tone="warn" className="py-1">{count(orphans.length, "recording")} without a note</Status>
          {orphans.map((r) => (
            <div key={r.path} className="flex items-center gap-3 py-1">
              <span className="min-w-0 flex-1">
                <span className="block truncate" title={r.path}>{r.name}</span>
                <span className="block text-muted">{r.modified && `${formatDateTime(r.modified)}, `}{Math.max(1, Math.round(r.seconds / 60))} min</span>
              </span>
              <Button disabled={!idle} onClick={() => setWriteUp(r)}>Transcribe</Button>
            </div>
          ))}
        </div>
      )}
      {error ? <ErrorState message={error} onRetry={reload} /> : loading && !data ? <Loading label="Reading your notes…" /> : !notes.length && <p className="py-1 text-muted">Record a meeting or import a recording, and its note appears here.</p>}
      <ul>
        {notes.map((d) => {
          const { words, day } = noteName(d);
          return (
            <li key={d.path}>
              <button type="button" className="row" onClick={() => setOpen(d)}>
                <span className="min-w-0 flex-1 truncate" title={words}>{words}</span>
                <span className="flex-none text-muted">{formatDate(day)}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <button type="button" className="link more" disabled={!idle} onClick={() => setWriteUp("import")}>Import a recording</button>
      {open && <NoteDialog doc={open} busy={working[open.path]} setBusy={(work) => setWorking((w) => ({ ...w, [open.path]: work }))} onClose={() => setOpen(null)} />}
      {/* Always there, so a stray click beside it does not lose what you typed. */}
      <WriteUpDialog open={writeUp === "import"} recording={null} events={events} onClose={() => setWriteUp(null)} />
      {writeUp && writeUp !== "import" && <WriteUpDialog open recording={writeUp} events={events} onClose={() => setWriteUp(null)} />}
    </Column>
  );
}

/** A recording becomes a note: a file you pick, or one the recorder left behind. */
function WriteUpDialog({ open, recording, events, onClose }: { open: boolean; recording: RecordingFile | null; events: deck.ParsedEvent[]; onClose: () => void }) {
  const [path, setPath] = useState("");
  const [title, setTitle] = useState("");
  const done = () => {
    setPath("");
    setTitle("");
    onClose();
  };
  const ready = useMeetingRec().phase === "idle" && (!!recording || !!path.trim());
  const meetings = recording?.modified ? events.filter((e) => deck.sameDay(e.start, new Date(recording.modified!)) && e.kind !== "Block" && !deck.isAllDay(e)) : [];
  return (
    <Modal
      open={open}
      title={recording ? "Transcribe this recording" : "Import a recording"}
      onClose={onClose}
      actions={
        <>
          <Button onClick={done}>Cancel</Button>
          <Button variant="primary" type="submit" form="write-up" disabled={!ready}>Transcribe and summarize</Button>
        </>
      }
    >
      <form
        id="write-up"
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ready) return;
          // Progress is shown in the foot, errors as messages.
          void (recording ? retryRecordingNote(recording, title) : importAudioNote(path, title));
          done();
        }}
      >
        {recording ? (
          <p className="break-words">{recording.name}<span className="block text-muted">{recording.modified && `${formatDateTime(recording.modified)}, `}{Math.max(1, Math.round(recording.seconds / 60))} min</span></p>
        ) : (
          <div className="flex items-end gap-2.5">
            <Field label="Audio or video file on the PC" className="min-w-0 flex-1">
              <input autoFocus className="field" placeholder="C:\path\to\recording.mp3" value={path} onChange={(e) => setPath(e.target.value)} />
            </Field>
            {isTauri() && <Button type="button" onClick={() => void api.pickAudioFile().then((p) => p && setPath(p))}>Browse…</Button>}
          </div>
        )}
        {meetings.length > 0 && (
          <Field label="Meetings that day">
            <select className="field" value={meetings.some((e) => e.title === title) ? title : ""} onChange={(e) => setTitle(e.target.value)}>
              <option value="">Choose one for the title</option>
              {meetings.map((e, i) => <option key={i} value={e.title}>{deck.fmtTime(e.start)}, {e.title}</option>)}
            </select>
          </Field>
        )}
        <Field label="Title (optional)">
          <input className="field" value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
      </form>
    </Modal>
  );
}

function NoteDialog({ doc, busy, setBusy, onClose }: { doc: DocFile; busy?: NoteWork; setBusy: (work?: NoteWork) => void; onClose: () => void }) {
  const vaultDir = useSettings().vaultDir.trim();
  // Read again when the AI is done: this can be a second look at a note it was still writing.
  const { data, loading, error, reload } = useAsync(() => api.readVaultFile(vaultDir, doc.path), [doc.path, busy]);
  const [edited, setEdited] = useState<string | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const raw = edited ?? data;
  const note = useMemo(() => (raw ? parseMeetingNote(raw) : null), [raw]);
  const speakers = useMemo(() => (raw ? transcriptSpeakers(raw) : []), [raw]);

  /** Changes the text as it is in the file by now: a note can change while the AI is still working on it. */
  async function rewrite(change: (md: string) => string, said: string) {
    const now = await api.readVaultFile(vaultDir, doc.path);
    if (getSettings().vaultDir.trim() !== vaultDir) throw new Error("The vault changed meanwhile, so nothing was written. Open the note again.");
    const next = change(now);
    if (next !== now) {
      // Writing needs the path inside the vault, which is the document's name.
      await api.writeVaultFile(vaultDir, doc.name, next);
      rebuildPeoplePages(vaultDir).catch(() => 0).finally(() => api.syncVaultGit(vaultDir).catch(() => {}));
    }
    setEdited(next);
    notify.success(said);
  }

  async function act(kind: NoteWork, work: (md: string) => Promise<void>) {
    if (!raw || busy) return;
    if (kind !== "rename" && !isProviderReady(getSettings())) return void notify.error("Add an AI provider in Settings first.");
    setBusy(kind);
    try {
      await work(raw);
    } catch (e) {
      notify.error(errorText(e));
    } finally {
      setBusy();
    }
  }
  async function findTasks(md: string) {
    const tasks = await aiExtractTasks(md);
    await rewrite((now) => withTasks(now, tasks), "Tasks found.");
  }
  async function summarize(md: string) {
    const text = await aiSummarize(md);
    await rewrite((now) => withSummary(now, text), "Summary written.");
  }

  const { words, day } = noteName(doc);
  return (
    <Modal
      open
      size="lg"
      title={note?.title || words}
      unsaved={Object.values(names).some((v) => v.trim())}
      onClose={onClose}
      actions={
        <>
          <Button onClick={() => openNote(doc.name)}>Open in Obsidian</Button>
          {note && <Button disabled={!!busy} onClick={() => void act("tasks", findTasks)}>{busy === "tasks" && <Spinner />}Find tasks</Button>}
          {note && <Button disabled={!!busy} onClick={() => void act("summary", summarize)}>{busy === "summary" && <Spinner />}{note.summary ? "Summarize again" : "Summarize"}</Button>}
        </>
      }
    >
      {loading && !raw && <Loading label="Reading the note…" />}
      {error && <ErrorState message={error} onRetry={reload} />}
      {note && raw && (
        <div className="grid grid-cols-1 gap-6">
          <div className="flex flex-wrap items-center justify-between gap-x-6 text-muted">
            <span>{[formatDateTime(note.date ?? day), note.duration].filter((x) => x && x !== "—").join(", ")}</span>
            {note.summary && <SpeakButton id={`meeting-note-${doc.path}`} text={note.summary.replace(/[*#_`]/g, "")} label="Read summary" />}
          </div>
          {note.summary ? <Markdown text={note.summary} /> : <p className="text-muted">No summary yet. The transcript is in the note itself.</p>}

          <NoteActions key={doc.path} vault={vaultDir} rel={doc.name} note={note} busy={!!busy} />

          {speakers.length > 0 && (
            <Section small title="Who is who">
              <form
                className="grid gap-2.5 pt-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  // The form goes away once everyone has a name.
                  if (speakers.every((s) => names[s]?.trim())) focusGroup(e.currentTarget.closest("[role=dialog]"));
                  void act("rename", async () => {
                    await rewrite((now) => renameSpeakers(now, names), "Speakers renamed.");
                    setNames({});
                  });
                }}
              >
                {speakers.map((s) => (
                  <label key={s} className="flex items-center gap-3">
                    <span className="w-28 flex-none truncate text-muted" title={s}>{s}</span>
                    <input className="field max-w-60" placeholder="Name" value={names[s] ?? ""} onChange={(e) => setNames((n) => ({ ...n, [s]: e.target.value }))} />
                  </label>
                ))}
                <div className="flex flex-wrap gap-2.5">
                  <Button
                    type="button"
                    disabled={!!busy}
                    onClick={() =>
                      void act("names", async (md) => {
                        const guessed = await aiNameSpeakers(md);
                        if (!Object.keys(guessed).length) notify.info("The transcript doesn't give any names away.");
                        // What you typed yourself wins.
                        setNames((n) => ({ ...guessed, ...n }));
                      })
                    }
                  >
                    {busy === "names" && <Spinner />}Guess names
                  </Button>
                  <Button type="submit" disabled={!!busy || !Object.values(names).some((v) => v.trim())}>{busy === "rename" && <Spinner />}Rename in the note</Button>
                </div>
              </form>
            </Section>
          )}
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Scripts and home
// ---------------------------------------------------------------------------

/** Your own .bat and .ps1 files. They run on the PC, so only in acting mode. */
function QuickScripts() {
  const acting = useSettings().actingMode;
  const { data } = useAsync<string[]>(() => (acting ? api.listUserScripts().catch(() => []) : Promise.resolve([])), [acting]);
  const [busy, setBusy] = useState<string | null>(null);
  if (!acting || !data?.length) return null;

  async function run(name: string) {
    setBusy(name);
    try {
      const out = await api.runUserScript(name);
      notify.success(`${name}: ${out.split(/\r?\n/).filter(Boolean).pop() ?? "done"}`);
    } catch (e) {
      notify.error(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Column title="Scripts on the PC">
      <div className="flex flex-wrap gap-2.5 pt-1.5">
        {data.map((s) => <Button key={s} disabled={busy !== null} onClick={() => void run(s)}>{busy === s && <Spinner />}{s.replace(/\.(bat|cmd|ps1)$/i, "")}</Button>)}
      </div>
    </Column>
  );
}

const HA_SERVICE: Record<string, [string, string]> = {
  light: ["homeassistant", "toggle"],
  switch: ["homeassistant", "toggle"],
  scene: ["scene", "turn_on"],
  script: ["script", "turn_on"],
};

/** Lights, switches, scenes and sensors from Home Assistant, picked in Settings. */
function HomeCard() {
  const s = useSettings();
  const url = s.haUrl.trim();
  const ids = s.haEntities;
  const key = `ha:${url}:${ids.join(",")}`;
  const { data, error, refresh } = useCachedAsync<HaEntity[]>(key, () => api.haStates(url, keyRef("ha-token", s.haToken), ids));
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    const timer = setInterval(() => void refresh(), 30_000); // silent: what was there stays when it fails
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  async function act(e: HaEntity) {
    const service = HA_SERVICE[e.domain];
    if (!service || busy) return;
    setBusy(e.id);
    try {
      await api.haCallService(url, keyRef("ha-token", s.haToken), service[0], service[1], e.id);
      await refresh();
    } catch (err) {
      notify.error(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  const of = (...domains: string[]) => (data ?? []).filter((e) => domains.includes(e.domain));
  const [toggles, runs, sensors] = [of("light", "switch"), of("scene", "script"), of("sensor", "binary_sensor")];
  return (
    <Column title="Home">
      {!data && (error ? <Status tone="warn" className="py-1">Home Assistant can't be reached.</Status> : <Loading label="Reading your home…" />)}
      {toggles.length > 0 && <div className="flex flex-wrap gap-x-7 gap-y-1 py-1">{toggles.map((e) => <Switch key={e.id} label={e.name} checked={e.state === "on"} disabled={busy !== null} onChange={() => void act(e)} />)}</div>}
      {runs.length > 0 && <div className="flex flex-wrap gap-2.5 py-1.5">{runs.map((e) => <Button key={e.id} disabled={busy !== null} onClick={() => void act(e)}>{busy === e.id && <Spinner />}{e.name}</Button>)}</div>}
      {sensors.length > 0 && <dl className="pairs pt-1.5">{sensors.map((e) => [<dt key={e.id}>{e.name}</dt>, <dd key={`${e.id}-state`}>{e.state} {e.unit}</dd>])}</dl>}
    </Column>
  );
}
