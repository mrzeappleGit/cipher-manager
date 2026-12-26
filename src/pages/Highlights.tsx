import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Minus, Plus, X } from "lucide-react";
import { Link } from "react-router-dom";
import { ClipStreet } from "../components/ClipStreet";
import { Page } from "../components/Layout";
import { Bar, Button, Choice, cn, EmptyState, Field, focusGroup, IconButton, Menu, Modal, PathLine, Section, Spinner, Status, Switch } from "../components/ui";
import { api, isTauri } from "../api";
import { notify, withToast } from "../lib/toast";
import { getSettings, setSettings, useSettings, type ProviderId } from "../lib/settings";
import { captionStt, ensureWhisperx } from "../lib/meetingRec";
import { CLOUD_MODELS, cloudBackend } from "../lib/cloudVision";
import { clipStreet, LEAST, spread, type Moment } from "../lib/clipStreet";
import { fmtWhen } from "../lib/deck";
import { formatDate } from "../lib/format";
import { cityScale, marginOf, useWindowSize } from "../lib/frame";
import {
  CLIP_LABELS,
  clearClipLog,
  clipsConfigured,
  createTwitchClip,
  latestVods,
  reelText,
  removeClip,
  setClipCount,
  useClipLog,
  vodLength,
  type Vod,
} from "../lib/clips";
import type { Clip, FacecamLayout, Highlight, Job } from "../types";

function clock(t: number): string {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/** The mashup/compilation file has no score/bounds; sink it to the bottom. */
function isStitched(c: Clip): boolean {
  return c.name === "mashup.mp4" || c.name.startsWith("compilation");
}

function sortClips(clips: Clip[], byScore: boolean): Clip[] {
  return [...clips].sort((a, b) => {
    if (isStitched(a) !== isStitched(b)) return isStitched(a) ? 1 : -1;
    return byScore ? b.score - a.score : a.name.localeCompare(b.name);
  });
}

/** What happens in it, or the file name when nothing was written about it. */
function clipTitle(c: Clip): string {
  if (c.name === "mashup.mp4") return "All clips in one video";
  if (isStitched(c)) return `Compilation ${parseInt(c.name.replace(/\D+/, ""), 10) || ""}`.trim();
  return c.reason || c.name;
}

/** AI scores are 0–100; old/audio-only clips keep their dB over the baseline. */
function clipFigure(c: Clip): string | null {
  if (c.aiScored) return String(Math.round(c.score));
  return c.score > 0 ? `+${c.score.toFixed(1)}` : null;
}
function clipWord(c: Clip): string {
  const [hot, spicy] = c.aiScored ? [85, 70] : [18, 10];
  return [!c.aiScored && "dB", c.score >= hot ? "hot" : c.score >= spicy && "spicy"].filter(Boolean).join(", ");
}
/** "score 92, hot" */
function clipScore(c: Clip): string | null {
  const figure = clipFigure(c);
  return figure && (c.aiScored ? ["score " + figure, clipWord(c)].filter(Boolean).join(", ") : `${figure} ${clipWord(c)}`);
}

const isCut = (c: Clip) => c.end > c.start;
const clipSpan = (c: Clip) => `${clock(c.start)} to ${clock(c.end)}`;
const clipLength = (c: Clip) => `${Math.round(c.end - c.start)} s`;
const clipFormat = (c: Clip) => [c.vertical && "vertical", c.name.endsWith("_cap.mp4") && "with captions"].filter(Boolean).join(", ");

/** The clip that one with burned-in captions is a copy of. They share a house. */
const originalOf = (c: Clip, clips: Clip[]) => (c.name.endsWith("_cap.mp4") ? clips.find((o) => o.name === c.name.replace(/_cap\.mp4$/, ".mp4")) : undefined);

/** What stands on the street: clips with a time and a score. 18 dB are as hot as a score of 85, so they are as tall. */
function momentsOf(clips: Clip[]): Moment[] {
  return clips.flatMap((c) => {
    const figure = clipFigure(c);
    if (isStitched(c) || !isCut(c) || !figure || originalOf(c, clips)) return [];
    return [{ id: c.name, start: c.start, end: c.end, level: Math.min(100, Math.max(0, c.aiScored ? c.score : (c.score * 85) / 18)), figure, word: clipWord(c) }];
  });
}

/** What is known about the clip in the player. */
function ClipFacts({ clip: c }: { clip: Clip }) {
  const facts = [isCut(c) && clipSpan(c), isCut(c) && clipLength(c), clipScore(c), clipFormat(c), clipTitle(c) !== c.name && c.name];
  return <p className="flex flex-wrap gap-x-4 text-muted">{facts.map((f, i) => f && <span key={i} className="[overflow-wrap:anywhere]">{f}</span>)}</p>;
}

/** Live clip creation (Helix POST /clips) + the labelled clip log/reel. */
function LiveClips({ className }: { className?: string }) {
  const settings = useSettings();
  const log = useClipLog();
  const [label, setLabel] = useState<string>(CLIP_LABELS[0]);
  const [note, setNote] = useState("");
  const [clipping, setClipping] = useState(false);
  const [all, setAll] = useState(false); // the whole log, not only the newest
  const configured = clipsConfigured();

  async function clipIt() {
    if (clipping) return;
    setClipping(true);
    try {
      const entry = await createTwitchClip(label, note.trim());
      setNote("");
      notify.success(`Clip saved! (${entry.label})`, () => void withToast(api.openUrl(entry.url), { error: "Couldn't open the clip" }));
    } catch (e) {
      notify.error(e);
    } finally {
      setClipping(false);
    }
  }

  function copyReel() {
    navigator.clipboard
      .writeText(reelText())
      .then(() => notify.success("Reel playlist copied."))
      .catch(() => notify.error("Couldn't copy"));
  }

  return (
    <Section
      small
      title="Live clips"
      className={className}
      right={
        <Switch
          label="!clip in chat"
          title="You and your mods can type !clip in chat to save a clip"
          checked={settings.clipChatCommand}
          onChange={(on) => setSettings({ clipChatCommand: on })}
        />
      }
    >
      {!configured ? (
        <EmptyState
          title="Connect Twitch to clip your live stream."
          hint="In Settings, enter the client ID, client secret and channel, then press Connect."
        >
          <Link to="/settings?tab=connections" className="btn">Twitch settings</Link>
        </EmptyState>
      ) : (
        <>
          <Choice label="Kind of clip" options={CLIP_LABELS.map((l) => ({ value: l as string, label: l }))} value={label} onChange={setLabel} />
          <div className="mt-2 flex gap-2.5">
            <input className="field" aria-label="Note for the clip" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
            <Button onClick={clipIt} disabled={clipping}>
              {clipping && <Spinner />}
              Clip it
            </Button>
          </div>
          {log.length > 0 && (
            <div className="log" role="group" aria-label="Logged clips">
              <div className="flex items-center gap-x-2 text-muted">
                <span className="mr-auto">{log.length} clip{log.length === 1 ? "" : "s"} logged</span>
                <button type="button" className="link" title="Copy reel playlist" onClick={copyReel}>Copy reel</button>
                <Menu title="More for the log">
                  <button type="button" className="danger" onClick={clearClipLog}>Clear log</button>
                </Menu>
              </div>
              <ul>
                {(all ? log : log.slice(0, 5)).map((c) => (
                  <li key={c.id + c.at} className="flex items-center">
                    <button type="button" className="row" title="Open clip" onClick={() => withToast(api.openUrl(c.url), { error: "Couldn't open the clip" })}>
                      <span>{c.label}</span>
                      <span className="line-clamp-2 min-w-0 flex-1 text-muted">{c.note}</span>
                      <span className="flex-none text-muted">{fmtWhen(new Date(c.at), new Date())}</span>
                    </button>
                    <IconButton title="Remove from log" onClick={(e) => { focusGroup(e.currentTarget); removeClip(c.id); }}><X /></IconButton>
                  </li>
                ))}
              </ul>
              {log.length > 5 && (
                <button type="button" className="link mt-1" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${log.length - 5} more`}</button>
              )}
            </div>
          )}
        </>
      )}
    </Section>
  );
}

const CAPTION_STYLES = [
  { value: "bold", label: "Bold pop" },
  { value: "karaoke", label: "Karaoke" },
  { value: "minimal", label: "Minimal" },
] as const;

const AI_MODES = [
  { value: "local", label: "This PC", title: "Ollama on this PC, started and stopped for you." },
  { value: "remote", label: "Remote", title: "Ollama on another computer." },
  { value: "cloud", label: "Cloud API", title: "Leaves the GPU free. Gemini Flash costs pennies per VOD." },
] as const;

const checkLine = "flex min-h-7 items-center gap-2.5 max-md:min-h-11";

export default function HighlightsPage() {
  const settings = useSettings();
  const size = useWindowSize();
  const clipsDir = settings.clipsDir.trim() || undefined; // undefined = default folder
  const [src, setSrc] = useState("");
  const [topN, setTopN] = useState(8);
  const [vertical, setVertical] = useState(false);
  const [mashup, setMashup] = useState(false);
  const [layoutSrc, setLayoutSrc] = useState<string | null>(null);

  const [detecting, setDetecting] = useState(false);
  const [highlights, setHighlights] = useState<Highlight[] | null>(null);

  const [job, setJob] = useState<Job | null>(null);
  const [clips, setClips] = useState<Clip[] | null>(null);
  const [jobId, setJobId] = useState<string | null>(null); // job that owns `clips` (for re-cut / compile)
  const [sortByScore, setSortByScore] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set()); // clip names picked for a compilation
  const [editing, setEditing] = useState<Clip | null>(null); // clip in the Adjust start&end modal
  const [playing, setPlaying] = useState<Clip | null>(null); // clip in the in-app player
  const [compiling, setCompiling] = useState(false);
  const [captioning, setCaptioning] = useState<string | null>(null); // clip name in flight
  const pollRef = useRef<number | null>(null);
  const activeJobRef = useRef<string | null>(null); // id of the job we're polling
  const submittingRef = useRef(false); // synchronous re-entry guard for make()

  // Clips that are ready put the street over the form. A field in use stays where it is.
  const typing = useRef<{ field: Element; top: number } | null>(null);
  function showClips(next: Clip[]) {
    const field = document.activeElement?.closest("input:not([type=checkbox]), select");
    typing.current = field ? { field, top: field.getBoundingClientRect().top } : null;
    setClips(next);
  }
  useLayoutEffect(() => {
    const was = typing.current;
    typing.current = null;
    if (was) was.field.closest("main")?.scrollBy?.(0, was.field.getBoundingClientRect().top - was.top);
    setClipCount(clips?.filter((c) => !isStitched(c)).length ?? 0);
  }, [clips]);
  useEffect(() => () => setClipCount(0), []);

  const [vods, setVods] = useState<Vod[] | null>(null);
  const [loadingVods, setLoadingVods] = useState(false);

  const trimmed = src.trim();
  const isUrl = /^https?:\/\//i.test(trimmed);
  const running = job?.status === "running";
  const busy = detecting || running;

  async function pickVod() {
    if (loadingVods) return;
    if (vods) {
      setVods(null); // toggle the list closed
      return;
    }
    setLoadingVods(true);
    try {
      setVods(await latestVods(5));
    } catch (e) {
      notify.error(e);
    } finally {
      setLoadingVods(false);
    }
  }

  function stopPolling() {
    if (pollRef.current) window.clearInterval(pollRef.current);
    pollRef.current = null;
  }
  useEffect(() => stopPolling, []); // clear on unmount

  async function detect() {
    if (!trimmed || isUrl || busy) return;
    stopPolling();
    activeJobRef.current = null;
    setDetecting(true);
    setHighlights(null);
    setClips(null);
    setJob(null);
    try {
      setHighlights(await api.detectHighlights(trimmed, topN));
    } catch (e) {
      notify.error(e);
    } finally {
      setDetecting(false);
    }
  }

  function startPolling(id: string) {
    stopPolling(); // never leave a prior interval running
    activeJobRef.current = id;
    const tick = async () => {
      if (activeJobRef.current !== id) return; // superseded — stop working
      let j: Job;
      try {
        j = await api.getJob(id);
      } catch {
        return; // transient — next tick retries
      }
      if (activeJobRef.current !== id) return; // superseded while awaiting
      setJob(j);
      if (j.status !== "running") {
        stopPolling(); // clear BEFORE the async tail so no tick overlaps it
        activeJobRef.current = null;
        if (j.status === "done") {
          try {
            showClips(await api.listClips(id, clipsDir));
            setJobId(id);
            setSelected(new Set());
            notify.success("Clips ready.");
          } catch (e) {
            notify.error(String(e));
          }
        } else {
          notify.error("The highlight job failed. The reason is on the page.");
        }
      }
    };
    void tick();
    pollRef.current = window.setInterval(tick, 1200);
  }

  // Jobs run in the backend; this page's state doesn't survive a tab switch.
  // On mount, re-attach to the newest sizzle job: resume polling if it's still
  // running, or restore its clips workspace if it finished while we were away.
  useEffect(() => {
    void (async () => {
      try {
        const mine = (await api.listJobs()).filter((j) => j.skill === "sizzle");
        const latest = mine[0]; // newest-first
        if (!latest || activeJobRef.current) return;
        if (latest.status === "running") {
          setJob(latest);
          startPolling(latest.id);
        } else if (latest.status === "done") {
          const c = await api.listClips(latest.id, clipsDir);
          if (c.length > 0) {
            setJob(latest);
            showClips(c);
            setJobId(latest.id);
          }
        }
      } catch {
        /* mock/snapshot mode — nothing to re-attach */
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function make(srcOverride?: string) {
    const source = srcOverride ?? trimmed;
    if (!source || submittingRef.current || activeJobRef.current) return;
    submittingRef.current = true;
    stopPolling();
    activeJobRef.current = null;
    setHighlights(null);
    setClips(null);
    setJob(null);
    // Dialog-assisted scoring: hand the caption STT parts to the job so the
    // fine scan can hear spoken jokes. No STT configured → vision-only.
    let stt;
    try {
      const c = captionStt();
      stt = {
        url: c.url,
        headers: c.headers,
        fields: c.fields,
        fileField: c.fileField,
        container: c.whisperx ? settings.whisperxContainer.trim() : "",
      };
    } catch {
      /* vision-only scoring */
    }
    try {
      const id = await api.startSizzle({
        src: source,
        topN,
        vertical,
        mashup,
        outDir: clipsDir,
        ollamaUrl:
          settings.sizzleAiMode === "remote"
            ? settings.sizzleOllamaUrl.trim() || undefined
            : undefined,
        cloud: settings.sizzleAiMode === "cloud" ? cloudBackend(settings) : undefined,
        facecam:
          vertical && settings.sizzleFacecamOn ? settings.sizzleFacecam ?? undefined : undefined,
        stt,
      });
      startPolling(id);
    } catch (e) {
      notify.error(e);
    } finally {
      submittingRef.current = false;
    }
  }

  // Re-run the AI scan on the finished job's already-downloaded video (no
  // re-download); the current number of clips applies, so raising it first
  // yields more clips.
  async function reanalyze() {
    if (!jobId || submittingRef.current || activeJobRef.current) return;
    try {
      await make(await api.sizzleSource(jobId, clipsDir));
    } catch (e) {
      notify.error(e);
    }
  }

  // Burn captions into a copy of the clip. WhisperX docker lifecycle mirrors
  // the meeting recorder: start it if needed, stop it only if we started it.
  async function caption(c: Clip) {
    if (!jobId || captioning) return;
    let startedWx = false;
    setCaptioning(c.name);
    try {
      const stt = captionStt();
      if (stt.whisperx) startedWx = await ensureWhisperx();
      await api.captionClip({
        jobId,
        name: c.name,
        style: settings.sizzleCaptionStyle,
        sttUrl: stt.url,
        sttHeaders: stt.headers,
        sttFields: stt.fields,
        fileField: stt.fileField,
        outDir: clipsDir,
      });
      setClips(await api.listClips(jobId, clipsDir));
      notify.success("Captions burned in.");
    } catch (e) {
      notify.error(e);
    } finally {
      if (startedWx)
        api.dockerContainer(getSettings().whisperxContainer.trim(), "stop").catch(() => {});
      setCaptioning(null);
    }
  }

  const progress = job?.output
    ?.trim()
    .split("\n")
    .filter(Boolean)
    .pop();

  // Rough percent from the job's stage log:
  // fetch → loudness → sample → AI scan → refine → cut i/N → mashup.
  const pct = (() => {
    if (!progress) return 0;
    if (job?.status === "done") return 100;
    const cut = progress.match(/Cutting clip (\d+)\/(\d+)/);
    if (cut) return 75 + Math.round((20 * (+cut[1] - 1)) / +cut[2]);
    if (progress.includes("mashup")) return 95;
    if (progress.includes("Found")) return 75;
    const fine = progress.match(/Refining candidate (\d+)\/(\d+)/);
    if (fine) return 50 + Math.round((25 * (+fine[1] - 1)) / +fine[2]);
    const coarse = progress.match(/AI scan batch (\d+)\/(\d+)/);
    if (coarse) return 22 + Math.round((28 * (+coarse[1] - 1)) / +coarse[2]);
    const samp = progress.match(/Sampling video… (\d+)\/(\d+)/);
    if (samp) return 16 + Math.round((6 * +samp[1]) / +samp[2]);
    if (progress.includes("Sampling")) return 16;
    if (progress.includes("Scanning")) return 15;
    const dl = progress.match(/Downloading\D*(\d+)%/);
    if (dl) return 1 + Math.round(+dl[1] * 0.14); // yt-dlp: 1–15
    return 1; // fetching source
  })();

  const lead = !!trimmed && !busy; // then Make clips is the main button, else playing the best clip
  const street = !!clips && momentsOf(clips).length > 0;
  const about = street ? "The street is the stream. Every clip is a house at its minute, as tall as its score." : "Clip your stream while you are live, or let AI find and cut the best moments of a video.";
  const beside = size.width >= 1300; // the sentence fits beside the names of the pages

  return (
    <Page title="Highlights" subtitle={!beside && about} actions={beside && <p className="text-sm text-muted">{about}</p>}>
      {clips && clips.length > 0 && (
        <ClipsWorkspace
          clips={clips}
          jobId={jobId}
          lead={!lead}
          sortByScore={sortByScore}
          setSortByScore={setSortByScore}
          selected={selected}
          setSelected={setSelected}
          compiling={compiling}
          onEdit={setEditing}
          onPlay={setPlaying}
          onCaption={caption}
          captioning={captioning}
          onCompile={async () => {
            if (!jobId || selected.size < 2 || compiling) return;
            setCompiling(true);
            try {
              // Preserve grid order (score or time) in the compilation.
              const order = sortClips(clips, sortByScore).map((c) => c.name);
              const names = order.filter((n) => selected.has(n));
              await api.makeCompilation(jobId, names, clipsDir);
              setClips(await api.listClips(jobId, clipsDir));
              setSelected(new Set());
              notify.success("Compilation built.");
            } catch (e) {
              notify.error(e);
            } finally {
              setCompiling(false);
            }
          }}
        />
      )}

      <div className="clip-form">
        <Section small title="Cut a video" right={!running && job?.status === "done" && <span className="selectable">{progress}</span>}>
          <div className="mb-1.5 flex justify-between gap-4 text-muted">
            <label htmlFor="source">Video</label>
            {clipsConfigured() && (
              <button type="button" className="link" aria-expanded={!!vods} title="Pick from your recent VODs" onClick={pickVod}>
                {loadingVods && <Spinner />}
                {vods ? "Hide VODs" : "Latest VODs"}
              </button>
            )}
          </div>
          <input id="source" className="field" value={src} onChange={(e) => setSrc(e.target.value)} placeholder="https://twitch.tv/videos/…" />
          {vods ? (
            <ul className="mt-1.5">
              {vods.length === 0 && <li className="py-1 text-muted">No VODs found.</li>}
              {vods.map((v) => (
                <li key={v.id}>
                  <button
                    type="button"
                    className="row"
                    onClick={() => {
                      setSrc(v.url);
                      setVods(null);
                    }}
                  >
                    {v.thumb && (
                      <img
                        src={v.thumb}
                        alt=""
                        loading="lazy"
                        onError={(e) => ((e.target as HTMLImageElement).style.display = "none")}
                        className="h-[45px] w-20 flex-none object-cover"
                      />
                    )}
                    <span className="min-w-0">
                      <span className="line-clamp-2">{v.title}</span>
                      <span className="block text-muted">{[v.game, vodLength(v.duration), formatDate(v.date)].filter(Boolean).join(", ")}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1.5 text-xs text-faint">A Twitch or YouTube link, or a video file on the PC, such as D:\clips\stream.mp4.</p>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="sm" variant="primary" onClick={() => make()} disabled={!trimmed || busy}>
              {running && <Spinner />}
              {running ? "Working…" : "Make clips"}
            </Button>
            {jobId && (
              <Button
                size="sm"
                onClick={reanalyze}
                disabled={busy}
                title="Runs the AI scan on the last video again, without downloading it. Raise the number of clips first to get more."
              >
                Analyze again
              </Button>
            )}
            <Button
              size="sm"
              onClick={detect}
              disabled={!trimmed || isUrl || busy}
              title={isUrl ? "Quick scan works on local files. Use Make clips for links." : "Lists the loud moments without cutting anything"}
            >
              {detecting && <Spinner />}
              {detecting ? "Scanning…" : "Quick audio scan"}
            </Button>
          </div>

          {progress && job?.status !== "done" &&
            (running ? (
              <div className="mt-4" role="progressbar" aria-label="Making clips" aria-valuenow={pct} aria-valuetext={`${pct}%, ${progress}`}>
                <div className="mb-1.5 flex justify-between gap-4">
                  <span className="min-w-0 [overflow-wrap:anywhere]">{progress}</span>
                  <span>{pct}%</span>
                </div>
                <Bar value={pct} max={100} />
              </div>
            ) : (
              <Status tone={job?.status === "failed" ? "bad" : "warn"} className="selectable mt-4 [overflow-wrap:anywhere]">
                {progress}
              </Status>
            ))}
        </Section>

        <section className="options" aria-label="How the clips are made">
          <label htmlFor="how-many">How many clips</label>
          <div className="flex items-center gap-2.5">
            <input id="how-many" type="number" className="field" aria-describedby="how-many-hint" min={1} max={50} value={topN} onChange={(e) => setTopN(Math.max(1, Math.min(50, +e.target.value || 1)))} />
            <span id="how-many-hint" className="text-xs text-faint">The strongest moments, 50 at most</span>
          </div>
          <span>Format</span>
          <div role="group" aria-label="Format">
            <label className={checkLine}>
              <input type="checkbox" checked={vertical} onChange={(e) => setVertical(e.target.checked)} />
              Vertical, 9:16
            </label>
            {vertical && (
              <div className="flex flex-wrap items-center gap-x-5 pl-[26px]">
                <label className={checkLine}>
                  <input type="checkbox" checked={settings.sizzleFacecamOn} onChange={(e) => setSettings({ sizzleFacecamOn: e.target.checked })} />
                  Facecam above the gameplay
                </label>
                {settings.sizzleFacecamOn && isTauri() && (
                  <button
                    type="button"
                    className="link"
                    title="Position the facecam and gameplay boxes on a frame of the video"
                    onClick={async () => {
                      try {
                        if (!jobId) throw new Error("Make clips first. The layout is set on their video.");
                        setLayoutSrc(await api.sizzleSource(jobId, clipsDir));
                      } catch (e) {
                        notify.error(e);
                      }
                    }}
                  >
                    {settings.sizzleFacecam ? "Adjust layout" : "Set layout"}
                  </button>
                )}
            </div>
          )}
            <label className={checkLine}>
              <input type="checkbox" checked={mashup} onChange={(e) => setMashup(e.target.checked)} />
              Also join all clips into one video
            </label>
          </div>
          <span title="Used when you add captions to a clip.">Caption style</span>
          <div>
            <Choice label="Caption style" options={CAPTION_STYLES} value={settings.sizzleCaptionStyle} onChange={(style) => setSettings({ sizzleCaptionStyle: style })} />
            <p className="hint">Used when you add captions to a clip.</p>
          </div>
          <span>Where the AI runs</span>
          <div>
            <Choice label="Where the AI runs" options={AI_MODES} value={settings.sizzleAiMode} onChange={(mode) => setSettings({ sizzleAiMode: mode })} />
            <p className={cn("hint", settings.sizzleAiMode !== "local" && "shown")}>{AI_MODES.find((m) => m.value === settings.sizzleAiMode)?.title}</p>
            {settings.sizzleAiMode === "remote" && (
              <Field className="mt-3" label="Its address" hint="Ollama has to run there with OLLAMA_HOST=0.0.0.0 and have the model.">
                <input className="field" value={settings.sizzleOllamaUrl} onChange={(e) => setSettings({ sizzleOllamaUrl: e.target.value })} placeholder="http://192.168.1.50:11434" />
              </Field>
            )}
            {settings.sizzleAiMode === "cloud" && (
              <div className="mt-3 space-y-3">
                <Field label="Model" hint="Uses the API keys from Settings.">
                  <select className="field" value={settings.sizzleCloudModel} onChange={(e) => setSettings({ sizzleCloudModel: e.target.value })}>
                    {CLOUD_MODELS.map((m) => (
                      <option key={m.id} value={m.id}>{m.label}</option>
                    ))}
                    <option value="custom">Custom…</option>
                  </select>
                </Field>
                {settings.sizzleCloudModel === "custom" && (
                  <>
                    <Field label="Address (OpenAI chat completions)">
                      <input className="field" value={settings.sizzleCloudUrl} onChange={(e) => setSettings({ sizzleCloudUrl: e.target.value })} placeholder="https://host/v1/chat/completions" />
                    </Field>
                    <Field label="Model ID">
                      <input className="field" value={settings.sizzleCloudModelId} onChange={(e) => setSettings({ sizzleCloudModelId: e.target.value })} />
                    </Field>
                    <Field label="API key to send">
                      <select className="field" value={settings.sizzleCloudKey} onChange={(e) => setSettings({ sizzleCloudKey: e.target.value as ProviderId })}>
                        {(["openai", "anthropic", "gemini", "openai-compatible"] as const).map((k) => (
                          <option key={k} value={k}>{k}</option>
                        ))}
                      </select>
                    </Field>
                  </>
                )}
              </div>
            )}
          </div>
          {isTauri() && (
            <>
              <span title="Clips and downloaded VODs">Save in</span>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="min-w-0" title={settings.clipsDir || undefined}>{settings.clipsDir ? <PathLine path={settings.clipsDir} /> : "The default folder"}</span>
                <button
                  type="button"
                  className="link"
                  title="Choose where clips and downloaded VODs are saved"
                  onClick={() =>
                    api
                      .pickFolder()
                      .then((p) => p && setSettings({ clipsDir: p }))
                      .catch((e) => notify.error(String(e)))
                  }
                >
                  Change folder
                </button>
                {settings.clipsDir && (
                  <button type="button" className="link" title="Reset to the default folder" onClick={(e) => { focusGroup(e.currentTarget); setSettings({ clipsDir: "" }); }}>Use the default</button>
                )}
              </div>
            </>
          )}
        </section>

        <LiveClips className="live" />
      </div>

      {highlights && !clips && (
        <Section title="Loud moments" className="mt-8" right={highlights.length > 0 && "Louder than usual by"}>
          {highlights.length === 0 ? (
            <EmptyState title="No loud moments found. Does the video have an audio track?" />
          ) : (
            <ol className="moments">
              {highlights.map((h, i) => <li key={i}><span>{clock(h.start)} to {clock(h.end)}</span><span>{h.score.toFixed(1)} dB</span></li>)}
            </ol>
          )}
        </Section>
      )}

      {playing && <PlayerModal clip={playing} onClose={() => setPlaying(null)} />}
      {layoutSrc && <LayoutModal source={layoutSrc} onClose={() => setLayoutSrc(null)} />}

      {editing && jobId && (
        <TrimModal
          clip={editing}
          jobId={jobId}
          clipsDir={clipsDir}
          onClose={() => setEditing(null)}
          onSave={async (start, end) => {
            try {
              await api.recutClip(jobId, editing.name, start, end, clipsDir);
              setClips(await api.listClips(jobId, clipsDir));
              setEditing(null);
              notify.success("Clip re-cut.");
            } catch (e) {
              notify.error(e);
            }
          }}
        />
      )}
    </Page>
  );
}

const ORDER = [
  { value: "score", label: "By excitement" },
  { value: "time", label: "By time" },
] as const;

/** Under so many clips every one has a column under its house, if the window is wide enough. More of them stand in rows. */
const COLUMNS = 6;
const ROWS = 10;

/** The cut clips: the street, and what can be done with each: play, captions, adjust, show the file, join some of them into one. */
function ClipsWorkspace({
  clips,
  jobId,
  lead,
  sortByScore,
  setSortByScore,
  selected,
  setSelected,
  compiling,
  onEdit,
  onPlay,
  onCaption,
  captioning,
  onCompile,
}: {
  clips: Clip[];
  jobId: string | null;
  /** Playing the best clip is what the page leads with. */
  lead: boolean;
  sortByScore: boolean;
  setSortByScore: (v: boolean) => void;
  selected: Set<string>;
  setSelected: (s: Set<string>) => void;
  compiling: boolean;
  onEdit: (c: Clip) => void;
  onPlay: (c: Clip) => void;
  onCaption: (c: Clip) => void;
  captioning: string | null;
  onCompile: () => void;
}) {
  const canEdit = isTauri() || jobId !== null; // recut/compile need a live backend
  const toggle = (name: string) => {
    const next = new Set(selected);
    next.has(name) ? next.delete(name) : next.add(name);
    setSelected(next);
  };
  const single = clips.filter((c) => !isStitched(c)).length; // as the run itself counts them

  const size = useWindowSize();
  const [margin, k] = [marginOf(size), cityScale(size)];
  const room = size.width - 2 * margin;
  const root = useRef<HTMLElement>(null);
  const [over, setOver] = useState<string | null>(null); // the clip that is pointed at, on the street or below it
  const [all, setAll] = useState(false);

  const moments = useMemo(() => momentsOf(clips), [clips]);
  const street = useMemo(() => (moments.length && room / moments.length >= LEAST ? clipStreet(moments, size.width, margin, k) : null), [moments, size.width, room, margin, k]);
  const best = moments.reduce((a, b) => (b.level > a.level ? b : a), moments[0])?.id;
  const byName = (name: string) => clips.find((c) => c.name === name)!;
  const columns = !!street && moments.length <= Math.min(COLUMNS, Math.floor((room + 20) / 225)) && clips.every((c) => isStitched(c) || originalOf(c, clips) || moments.some((m) => m.id === c.name));
  const gap = moments.length > 5 ? 20 : 24;
  const wide = Math.min(moments.length > 3 ? room : 320, (room - gap * (moments.length - 1)) / moments.length); // a few stay near their houses
  const lefts = columns ? spread(street.houses.map((h) => h.from - wide / 2), street.houses.map(() => wide), gap, margin, margin + room) : [];

  const ordered = sortClips(clips, sortByScore).filter((c) => !columns || !moments.some((m) => m.id === c.name));
  const short = ordered.filter((c, i) => i < ROWS || isStitched(c)); // what was just joined is never behind "Show more"
  const more = columns || ordered.length <= ROWS + 2 ? 0 : ordered.length - short.length;
  const shown = moments.some((m) => m.id === over) ? over : best; // a joined video has no house

  /** From a house to its clip. */
  function goTo(name: string) {
    if (!short.some((c) => c.name === name)) flushSync(() => setAll(true));
    const place = [...root.current!.querySelectorAll<HTMLElement>("[data-clip]")].find((e) => e.dataset.clip === name);
    (place?.querySelector<HTMLElement>(".do button") ?? place?.querySelector("input"))?.focus({ preventScroll: true });
    place?.scrollIntoView?.({ block: "nearest" });
  }
  // The bar for joining clips goes away with its own buttons.
  useEffect(() => {
    if (!selected.size && document.activeElement === document.body && root.current?.dataset.picked) focusGroup(root.current.firstElementChild);
    if (root.current) root.current.dataset.picked = selected.size ? "1" : "";
  }, [selected]);

  /** Pointing at a clip or being in it marks its house. */
  const marks = (c: Clip) => {
    const house = originalOf(c, clips)?.name ?? c.name;
    return { "data-clip": c.name, onPointerEnter: () => setOver(house), onPointerLeave: () => setOver(null), onFocus: () => setOver(house), onBlur: () => setOver(null) };
  };
  const tick = (c: Clip) => canEdit && !isStitched(c) && (
    <label className="tick" title="Add to compilation">
      <input type="checkbox" aria-label={`Add to compilation: ${clipTitle(c)}`} checked={selected.has(c.name)} onChange={() => toggle(c.name)} />
    </label>
  );
  const buttons = (c: Clip) => (
    <div className="do">
      {isTauri() && <Button size="sm" variant={lead && c.name === best ? "primary" : "subtle"} aria-label={`Play ${clipTitle(c)}`} onClick={() => onPlay(c)}>Play</Button>}
      {canEdit && !isStitched(c) && (
        <Button size="sm" aria-label={`Add captions: ${clipTitle(c)}`} onClick={() => onCaption(c)} disabled={captioning !== null} title="Burn animated captions into a copy of this clip">
          {captioning === c.name && <Spinner />}
          Add captions
        </Button>
      )}
      {isTauri() && (
        <Menu title={`More for ${clipTitle(c)}`}>
          {!isStitched(c) && canEdit && <button type="button" onClick={() => onEdit(c)}>Adjust start and end</button>}
          <button type="button" onClick={() => api.revealPath(c.path).catch((e) => notify.error(String(e)))}>Show in folder</button>
        </Menu>
      )}
    </div>
  );
  const order = <Choice label="Order of the clips" options={ORDER} value={sortByScore ? "score" : "time"} onChange={(by) => setSortByScore(by === "score")} />;

  return (
    <section ref={root} className="clips" aria-label={`${single} clip${single === 1 ? "" : "s"}`}>
      {street && (
        <ClipStreet
          {...{ street, k, best, over }}
          width={size.width}
          onOver={setOver}
          onPick={goTo}
          label={(name) => { const c = byName(name); return `${clipSpan(c)}, ${clipScore(c)}: ${clipTitle(c)}`; }}
          columns={columns ? lefts.map((x) => ({ x, w: wide })) : undefined}
        />
      )}
      {columns ? (
        <ul className={cn("clip-columns", wide < 230 && "tight")}>
          {street.houses.map(({ id }, i) => {
            const c = byName(id);
            return (
              <li key={c.path} style={{ width: wide, marginLeft: i ? lefts[i] - lefts[i - 1] - wide : lefts[0] - margin }} {...marks(c)}>
                <div className="flex justify-between gap-2 text-muted">
                  <span>{[clipSpan(c), clipLength(c), clipFormat(c)].filter(Boolean).join(", ")}</span>
                  {tick(c)}
                </div>
                <h3 title={clipTitle(c)}>{clipTitle(c)}</h3>
                {clipTitle(c) !== c.name && <p className="file" title={c.name}>{c.name}</p>}
                {buttons(c)}
              </li>
            );
          })}
        </ul>
      ) : (
        <>
          {/* The rows can be out of sight: what the marked house is stands right under it. */}
          {street && shown && <p className="pointed" aria-hidden="true"><b>{clipFigure(byName(shown))}</b> {clipWord(byName(shown))}<span>{clipSpan(byName(shown))}, {clipLength(byName(shown))}</span><span className="truncate">{clipTitle(byName(shown))}</span></p>}
          <div className="group-head">
            <h2>{single} clip{single === 1 ? "" : "s"}</h2>
            <div className="right">{order}</div>
          </div>
        </>
      )}
      {!isTauri() && <p className="selectable my-3 text-muted [overflow-wrap:anywhere]">On the PC in {clips[0].path.slice(0, -clips[0].name.length - 1)}</p>}
      {ordered.length > 0 && (
        <ul className={cn("clip-rows", columns && "rest")}>
          {(more && !all ? short : ordered).map((c) => (
            <li key={c.path} className={cn(selected.has(c.name) && "picked", over !== null && over === (originalOf(c, clips)?.name ?? c.name) && "over")} {...marks(c)}>
              {canEdit && <div className="at-tick">{tick(c)}</div>}
              <div className="at-score">{clipFigure(c) && <><b>{clipFigure(c)}</b> {clipWord(c)}</>}</div>
              <div className="at-what"><span className="line-clamp-2" title={clipTitle(c)}>{clipTitle(c)}</span></div>
              {clipTitle(c) !== c.name && <div className="file">{c.name}</div>}
              <div className="at-when">
                {isCut(c) && <><span>{clipSpan(c)}</span><span>{clipLength(c)}</span></>}
                <span>{clipFormat(c)}</span>
              </div>
              {buttons(c)}
            </li>
          ))}
        </ul>
      )}
      {more > 0 && <button type="button" className="link mt-2 self-start text-sm" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${more} more`}</button>}

      {selected.size > 0 && (
        <div className="dock sticky bottom-0 z-10 -mx-2 mt-3 flex flex-wrap items-center gap-x-5 gap-y-2.5 border-t border-outline-2 bg-surface-1 px-2 py-2.5">
          <span className="mr-auto">{selected.size < 2 ? "Pick one more clip" : `${selected.size} clips selected`}</span>
          {columns && selected.size > 1 && order}
          <Button variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
          <Button onClick={onCompile} disabled={selected.size < 2 || compiling}>
            {compiling && <Spinner />}
            Make compilation
          </Button>
        </div>
      )}
    </section>
  );
}

/** In-app clip player — streams the file over Tauri's asset protocol, so no
 * external video app is needed. */
function PlayerModal({ clip, onClose }: { clip: Clip; onClose: () => void }) {
  return (
    <Modal open size="lg" title={clipTitle(clip)} onClose={onClose}>
      <video src={convertFileSrc(clip.path)} aria-label={clipTitle(clip)} controls autoPlay className="mb-2.5 max-h-[70vh] w-full bg-bg" />
      <ClipFacts clip={clip} />
    </Modal>
  );
}

/** Adjust start & end: trim OR extend a clip's bounds (seconds), then re-cut. */
function TrimModal({
  clip,
  jobId,
  clipsDir,
  onClose,
  onSave,
}: {
  clip: Clip;
  jobId: string | null;
  clipsDir?: string;
  onClose: () => void;
  onSave: (start: number, end: number) => void | Promise<void>;
}) {
  const [start, setStart] = useState(clip.start);
  const [end, setEnd] = useState(clip.end);
  const [saving, setSaving] = useState(false);
  const [source, setSource] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<"in" | "out" | null>(null);
  const len = Math.max(0, end - start);

  // Window the timeline to ±30s around the clip's original bounds; handles
  // clamp at the edges (extend further with the number fields if needed).
  const win0 = Math.max(0, clip.start - 30);
  const win1 = clip.end + 30;
  const pos = (t: number) => Math.min(100, Math.max(0, ((t - win0) / (win1 - win0)) * 100));

  useEffect(() => {
    if (!isTauri() || !jobId) return;
    api
      .sizzleSource(jobId, clipsDir)
      .then(setSource)
      .catch(() => {}); // no source → numeric-only modal, same as web
  }, [jobId, clipsDir]);

  function trackTime(e: React.PointerEvent): number {
    const r = trackRef.current!.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    return win0 + f * (win1 - win0);
  }

  function onTrackDown(e: React.PointerEvent) {
    const t = trackTime(e);
    // Grab the nearer handle; plain clicks scrub the preview.
    const dIn = Math.abs(t - start);
    const dOut = Math.abs(t - end);
    if (Math.min(dIn, dOut) < (win1 - win0) * 0.03) {
      dragRef.current = dIn <= dOut ? "in" : "out";
      (e.target as Element).setPointerCapture(e.pointerId);
    } else if (videoRef.current) {
      videoRef.current.currentTime = t;
    }
  }

  function onTrackMove(e: React.PointerEvent) {
    if (!dragRef.current) return;
    const t = Math.round(trackTime(e) * 10) / 10;
    if (dragRef.current === "in") setStart(Math.min(t, end - 0.5));
    else setEnd(Math.max(t, start + 0.5));
  }

  function playSelection() {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = start;
    void v.play();
  }

  const step = (setter: (v: number) => void, cur: number, delta: number) =>
    setter(Math.max(0, Math.round((cur + delta) * 10) / 10));

  async function save() {
    if (!(end > start) || saving) return;
    setSaving(true);
    try {
      await onSave(start, end);
    } finally {
      setSaving(false);
    }
  }

  const bound = (label: string, value: number, setter: (v: number) => void) => (
    <div className="min-w-44 flex-1">
      <div className="mb-1 flex justify-between gap-3">
        <label htmlFor={`trim-${label}`} className="text-muted">{label}, in seconds</label>
        <span>{clock(value)}</span>
      </div>
      <div className="field-box">
        <button type="button" title="1 second earlier" aria-label={`${label} 1 second earlier`} onClick={() => step(setter, value, -1)}><Minus /></button>
        <input id={`trim-${label}`} type="number" step={0.5} min={0} value={value} onChange={(e) => setter(Math.max(0, +e.target.value || 0))} className="text-center" />
        <button type="button" title="1 second later" aria-label={`${label} 1 second later`} onClick={() => step(setter, value, 1)}><Plus /></button>
      </div>
    </div>
  );

  return (
    <Modal
      open
      size="lg"
      title="Adjust start and end"
      unsaved={start !== clip.start || end !== clip.end}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={save} disabled={!(end > start) || saving}>
            {saving && <Spinner />}
            Re-cut
          </Button>
        </>
      }
    >
      <p>{clipTitle(clip)}</p>
      <p className="mb-4 text-muted">Trim it, or go past its old start and end. It is cut again from the source video.</p>
      {source && (
        <div className="mb-5">
          <video
            ref={videoRef}
            src={convertFileSrc(source)}
            className="max-h-[min(40vh,100dvh_-_410px)] w-full bg-bg"
            onLoadedMetadata={() => {
              if (videoRef.current) videoRef.current.currentTime = start;
            }}
            onTimeUpdate={() => {
              const v = videoRef.current;
              if (v && !v.paused && v.currentTime >= end) v.pause();
            }}
            controls={false}
          />
          <div
            ref={trackRef}
            className="relative mt-3 h-8 cursor-pointer touch-none bg-bg"
            onPointerDown={onTrackDown}
            onPointerMove={onTrackMove}
            onPointerUp={() => (dragRef.current = null)}
            onPointerCancel={() => (dragRef.current = null)}
          >
            <div className="absolute inset-y-0 bg-edge" style={{ left: `${pos(start)}%`, width: `${Math.max(0, pos(end) - pos(start))}%` }} />
            <div className="absolute inset-y-0 w-1.5 bg-cyan" style={{ left: `calc(${pos(start)}% - 3px)` }} />
            <div className="absolute inset-y-0 w-1.5 bg-cyan" style={{ left: `calc(${pos(end)}% - 3px)` }} />
          </div>
          <div className="mt-1.5 flex items-start justify-between text-xs text-muted">
            <span>{clock(win0)}</span>
            <Button size="sm" className="text-sm" onClick={playSelection}>Preview selection</Button>
            <span>{clock(win1)}</span>
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-x-7 gap-y-4">
        {bound("Start", start, setStart)}
        {bound("End", end, setEnd)}
        <div>
          <div className="mb-1 text-muted">Length</div>
          <div className="flex min-h-8 items-center text-lg">{Math.round(len)} s</div>
        </div>
      </div>
    </Modal>
  );
}

type Box = keyof FacecamLayout;

/** Output slot aspect (w/h) each box must keep, in *source pixels*. */
const SLOT_ASPECT: Record<Box, number> = { cam: 1080 / 640, game: 1080 / 1280 };

/** Position the facecam + gameplay crop boxes on a frame of the source video.
 * Boxes are normalized 0–1 and aspect-locked to their 1080×640 / 1080×1280
 * output slots. Saved to settings, reused by every facecam job. */
function LayoutModal({ source, onClose }: { source: string; onClose: () => void }) {
  const settings = useSettings();
  const [layout, setLayout] = useState<FacecamLayout>(
    settings.sizzleFacecam ?? {
      cam: { x: 0.72, y: 0.02, w: 0.26, h: 0.26 },
      game: { x: 0.05, y: 0.05, w: 0.9, h: 0.9 },
    }
  );
  const [moved, setMoved] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  // key of the box being dragged + mode, e.g. { key: "cam", resize: true }
  const dragRef = useRef<{ key: Box; resize: boolean; dx: number; dy: number } | null>(null);

  /** Moves a box or gives it a new width. Its height follows the slot, and it stays inside the frame. */
  function place(key: Box, change: { x?: number; y?: number; w?: number }) {
    const v = videoRef.current;
    const tallest = SLOT_ASPECT[key] / (v && v.videoWidth ? v.videoWidth / v.videoHeight : 16 / 9); // width at full height
    setLayout((l) => {
      const b = { ...l[key], ...change };
      b.w = Math.min(1, tallest, Math.max(0.08, b.w));
      b.h = b.w / tallest;
      b.x = Math.min(Math.max(b.x, 0), 1 - b.w);
      b.y = Math.min(Math.max(b.y, 0), 1 - b.h);
      return { ...l, [key]: b };
    });
  }

  function onPointerDown(e: React.PointerEvent, key: Box, resize: boolean) {
    e.stopPropagation();
    const r = frameRef.current!.getBoundingClientRect();
    const b = layout[key];
    dragRef.current = {
      key,
      resize,
      dx: (e.clientX - r.left) / r.width - (resize ? b.w : b.x),
      dy: (e.clientY - r.top) / r.height - b.y,
    };
    (e.target as Element).setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: React.PointerEvent) {
    const d = dragRef.current;
    if (!d) return;
    const r = frameRef.current!.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - d.dx;
    setMoved(true);
    place(d.key, d.resize ? { w: x } : { x, y: (e.clientY - r.top) / r.height - d.dy });
  }

  function onKeyDown(e: React.KeyboardEvent, key: Box) {
    const dx = { ArrowLeft: -0.01, ArrowRight: 0.01 }[e.key] ?? 0;
    const dy = { ArrowUp: -0.01, ArrowDown: 0.01 }[e.key] ?? 0;
    if (!dx && !dy) return;
    e.preventDefault();
    setMoved(true);
    const b = layout[key];
    place(key, e.shiftKey ? { w: b.w + dx + dy } : { x: b.x + dx, y: b.y + dy });
  }

  return (
    <Modal
      open
      size="xl"
      title="Facecam layout"
      unsaved={moved}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => {
              setSettings({ sizzleFacecam: layout, sizzleFacecamOn: true });
              notify.success("Layout saved. Vertical clips will use it.");
              onClose();
            }}
          >
            Save layout
          </Button>
        </>
      }
    >
      <p className="mb-3 text-muted">
        In a vertical clip the camera goes on top and the gameplay below. Drag a box to move it and its corner to resize it, or use the arrow keys, with Shift to resize.
      </p>
      <div
        ref={frameRef}
        className="relative mx-auto w-fit select-none"
        onPointerMove={onPointerMove}
        onPointerUp={() => (dragRef.current = null)}
        onPointerCancel={() => (dragRef.current = null)}
      >
        <video
          ref={videoRef}
          src={convertFileSrc(source)}
          className="max-h-[calc(100dvh-280px)] max-w-full bg-bg"
          muted
          // The boxes take their slots' shapes once the video reports its real dimensions.
          onLoadedMetadata={() => {
            place("cam", {});
            place("game", {});
          }}
        />
        {(["game", "cam"] as const).map((key) => (
          <div
            key={key}
            role="group"
            aria-label={key === "cam" ? "Camera box" : "Gameplay box"}
            tabIndex={0}
            className={cn("absolute cursor-move touch-none border-2", key === "cam" ? "border-cyan text-cyan" : "border-text text-text")}
            style={{
              left: `${layout[key].x * 100}%`,
              top: `${layout[key].y * 100}%`,
              width: `${layout[key].w * 100}%`,
              height: `${layout[key].h * 100}%`,
            }}
            onPointerDown={(e) => onPointerDown(e, key, false)}
            onKeyDown={(e) => onKeyDown(e, key)}
          >
            <span className="absolute left-0 top-0 bg-surface-1 px-2 py-0.5">{key === "cam" ? "Camera" : "Gameplay"}</span>
            <div onPointerDown={(e) => onPointerDown(e, key, true)} className="absolute -bottom-3.5 -right-3.5 grid size-7 cursor-nwse-resize place-items-center">
              <span className="size-3 bg-current" />
            </div>
          </div>
        ))}
      </div>
      <p className="mt-3 text-muted">This is the first frame of the video. If your camera is not on it yet, look at a clip first to see where it sits.</p>
    </Modal>
  );
}
