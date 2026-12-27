// Screenshots: capture the desktop, a single window, or a dragged region.
// Every capture lands on the clipboard as well as on disk, so the usual flow
// is grab → paste. The gallery below is what's already in the folder.

import { useState, type CSSProperties } from "react";
import { api, isTauri } from "../api";
import { Page } from "../components/Layout";
import { Button, EmptyState, ErrorState, Loading, Modal, Notice, PathLine, Spinner, Switch } from "../components/ui";
import { formatBytes, formatRelative } from "../lib/format";
import { setSettings, useSettings } from "../lib/settings";
import { captureShot, shotsChanged, useShotsVersion, type ShotMode } from "../lib/shots";
import { notify, withToast } from "../lib/toast";
import { useAsync } from "../lib/useAsync";
import type { Shot } from "../types";

const DEFAULT_DIR = "~\\.claude\\cipher-manager\\screenshots";

const CAPTURES: Array<{ mode: ShotMode; label: string }> = [
  { mode: "region", label: "Capture region" },
  { mode: "screen", label: "Capture screen" },
  { mode: "window", label: "Capture window" },
];

/** Folder holding `shot`, so Reveal works even on the default (unset) folder. */
function parentOf(path: string): string {
  const i = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return i > 0 ? path.slice(0, i) : "";
}

const SHEET = "grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-x-5 gap-y-7 md:grid-cols-[repeat(auto-fill,minmax(190px,1fr))]";

/** A window in its own proportions, standing on its caption. It takes two rows of the sheet, so captions line up. */
function Print({ thumb, name, note, onClick }: { thumb?: string | null; name: string; note: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="group row-span-2 grid grid-rows-subgrid gap-y-2 text-left">
      {thumb ? (
        <img src={`data:image/jpeg;base64,${thumb}`} alt="" className="max-h-44 max-w-full self-end border border-outline group-hover:border-text" />
      ) : (
        <span className="grid aspect-video place-items-center self-end border border-outline text-muted group-hover:border-text">No preview</span>
      )}
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <span className="line-clamp-2" title={name}>{name}</span>
        <span className="block text-muted">{note}</span>
      </span>
    </button>
  );
}

/** One picture on the wall: a row fills the width, and all pictures in it are as high as each other. A strip gets a wider frame than itself. */
function Picture({ shot: s, onClick }: { shot: Shot; onClick: () => void }) {
  const ratio = Math.min(3, Math.max(0.7, s.width / s.height || 16 / 9));
  return (
    <li style={{ "--ratio": ratio } as CSSProperties}>
      <button type="button" onClick={onClick}>
        {s.thumb ? <img src={`data:image/jpeg;base64,${s.thumb}`} alt="" /> : <span className="none">No preview</span>}
        <span className="line-clamp-2 [overflow-wrap:anywhere]" title={s.name}>{s.name}</span>
        <span className="block text-muted">{formatRelative(new Date(s.takenAt).toISOString())}</span>
      </button>
    </li>
  );
}

/** Pick a window to capture — the same listing the meeting recorder uses. */
function WindowPicker({ onPick, onClose }: { onPick: (title: string) => void; onClose: () => void }) {
  const { data, error, loading, reload } = useAsync(() => api.listCaptureWindows(), []);

  return (
    <Modal open size="lg" title="Capture a window" onClose={onClose}>
      {loading ? (
        <Loading label="Looking for windows…" />
      ) : error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : !data?.length ? (
        <EmptyState title="No open windows." hint="Nothing on screen can be captured." />
      ) : (
        <div className={SHEET}>
          {data.map((w) => <Print key={`${w.app}:${w.title}`} thumb={w.thumb} name={w.title} note={w.app} onClick={() => onPick(w.title)} />)}
        </div>
      )}
    </Modal>
  );
}

/** Full-size view of one shot, with the actions that act on it. */
function Viewer({ shot, dir, onClose }: { shot: Shot; dir: string; onClose: () => void }) {
  const { data, error, loading, reload } = useAsync(() => api.readScreenshot(dir, shot.name), [dir, shot.name]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await api.copyScreenshot(dir, shot.name);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch (e) {
      notify.error(`Couldn't copy: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function remove() {
    try {
      await api.deleteScreenshot(dir, shot.name);
      setConfirmDelete(false);
      shotsChanged();
      onClose();
    } catch (e) {
      notify.error(`Couldn't delete: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return (
    <>
      <Modal
        open
        size="xl"
        title={shot.name}
        onClose={onClose}
        actions={
          <>
            <span className="mr-auto self-center text-muted max-md:w-full">{shot.width}×{shot.height}, {formatBytes(shot.bytes)}</span>
            <Button variant="danger" onClick={() => setConfirmDelete(true)}>Delete</Button>
            <Button onClick={() => withToast(api.revealPath(shot.path), { error: "Couldn't show the file" })}>Show in folder</Button>
            <Button variant="primary" onClick={copy}>{copied ? "Copied" : "Copy"}</Button>
          </>
        }
      >
        {loading ? (
          <Loading label="Opening the picture…" />
        ) : error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : (
          <img src={`data:image/png;base64,${data}`} alt={shot.name} className="mx-auto max-h-[calc(100dvh-11.5rem)] max-w-full border border-outline" />
        )}
      </Modal>
      <Modal
        open={confirmDelete}
        title="Delete this screenshot?"
        onClose={() => setConfirmDelete(false)}
        actions={
          <>
            <Button onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button variant="danger" onClick={remove}>Delete</Button>
          </>
        }
      >
        <p className="[overflow-wrap:anywhere]">{shot.name} will be removed from disk. This can't be undone.</p>
      </Modal>
    </>
  );
}

export default function Screenshots() {
  const settings = useSettings();
  const version = useShotsVersion();
  const dir = settings.screenshotDir;
  const { data, error, loading, reload } = useAsync(() => api.listScreenshots(dir), [dir, version]);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState<ShotMode | null>(null);
  const [open, setOpen] = useState<Shot | null>(null);

  const shots = [...(data ?? [])].sort((a, b) => b.takenAt - a.takenAt);
  // The default folder is resolved in Rust; borrow it from any shot we listed.
  const folder = dir.trim() || (shots[0] ? parentOf(shots[0].path) : "");

  async function grab(mode: ShotMode, title?: string) {
    setBusy(mode);
    await captureShot(mode, title);
    setBusy(null);
  }

  async function chooseFolder() {
    try {
      const picked = await api.pickFolder();
      if (picked) setSettings({ screenshotDir: picked });
    } catch (e) {
      notify.error(`Couldn't open the folder picker: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return (
    <Page
      title="Screenshots"
      actions={CAPTURES.map(({ mode, label }) => (
        <Button
          key={mode}
          className="max-[1000px]:px-2.5"
          variant={mode === "region" ? "primary" : "subtle"}
          disabled={busy !== null || !isTauri()}
          onClick={() => (mode === "window" ? setPicking(true) : void grab(mode))}
        >
          {busy === mode && <Spinner />}
          {label}
        </Button>
      ))}
    >
      {!isTauri() && <Notice>Taking and viewing screenshots only works in the desktop app.</Notice>}
      <div className="shot-settings">
        <span className="flex min-w-0 gap-1.5" title={folder || DEFAULT_DIR}><span className="flex-none text-muted">Saved to</span> <PathLine path={folder || DEFAULT_DIR} /></span>
        <button type="button" className="link" disabled={!isTauri()} onClick={chooseFolder}>Change folder</button>
        <button type="button" className="link" disabled={!folder || !isTauri()} onClick={() => withToast(api.openPath(folder), { error: "Couldn't open the folder" })}>Open folder</button>
        <span className="clip-note">Captures also go to your clipboard</span>
        <Switch
          checked={settings.shotHotkey}
          onChange={(shotHotkey) => setSettings({ shotHotkey })}
          label="Ctrl+Alt+S captures a region, even with the app in the tray"
        />
      </div>

      {isTauri() && (loading && shots.length === 0 ? (
        <Loading label="Reading your screenshots…" />
      ) : error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : shots.length === 0 ? (
        <EmptyState chapter="/screenshots" title="No screenshots yet." hint="Choose Capture region, then drag a box anywhere on screen." />
      ) : (
        <ul className="shot-wall" aria-label="Screenshots, newest first">
          {shots.map((s) => <Picture key={s.name} shot={s} onClick={() => setOpen(s)} />)}
        </ul>
      ))}

      {picking && (
        <WindowPicker
          onClose={() => setPicking(false)}
          onPick={(title) => {
            setPicking(false);
            void grab("window", title);
          }}
        />
      )}
      {open && <Viewer shot={open} dir={dir} onClose={() => setOpen(null)} />}
    </Page>
  );
}
