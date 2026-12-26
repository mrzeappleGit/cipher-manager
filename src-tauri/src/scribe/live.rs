//! The live watcher (Grammarly-style): a background thread that follows the
//! focused text field, docks the status nib to it, runs the debounced
//! auto-check, and pushes the nib/panel UI events. Ported from cipherScribe's
//! `spawn_nib_watcher` (desktop/src-tauri/src/lib.rs ~1081) plus the dispatch
//! half of its `start_check`.
//!
//! Rust never reads settings, so the whole config — including
//! whether any of this runs at all — is pushed in from `ScribeRunner` in
//! App.tsx through `scribe_set_live`. Nothing starts on its own: the loop
//! polls the focused field and installs a system-wide keyboard hook, so it is
//! strictly opt-in and off by default.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::collections::{BTreeMap, BTreeSet};
use std::{
    thread,
    time::{Duration, Instant},
};

use tauri::{AppHandle, Emitter, Manager};

use super::{net, uia};

/// Logical pixel offset from the field's bottom-right corner, saved per app.
#[derive(Clone, Copy, Debug, serde::Serialize, serde::Deserialize)]
pub struct NibOffset {
    pub x: f64,
    pub y: f64,
}

impl NibOffset {
    fn valid(self) -> bool {
        self.x.is_finite() && self.y.is_finite() && self.x.abs() <= 100_000.0 && self.y.abs() <= 100_000.0
    }
}

/// How long a typing pause must last before we read + check the field.
const CHECK_DEBOUNCE_MS: u64 = 600;
/// Don't ship huge documents to LT on every pause.
///
/// `pub(super)`: `mod.rs`'s `hotkey_check` (Ctrl+Alt+G) checks the focused
/// field against this same ceiling — explicit user intent justifies skipping
/// the live loop's 3-char floor and debounce, not its size ceiling.
pub(super) const MAX_CHECK_BYTES: usize = 20_000;
/// Poll interval. Fast enough to follow a caret between fields, slow enough
/// that a UI Automation round trip per tick is invisible.
const TICK_MS: u64 = 350;

// --- Config, pushed in from the frontend ---------------------------------

/// Everything the loop needs that lives in frontend settings. Cloned once per
/// tick so no lock is held across a UI Automation call or a network check.
///
/// `pub(crate)`: `mod.rs`'s `hotkey_check`/`hotkey_rewrite` (Ctrl+Alt+G/R) read
/// `endpoint`/`token`/`language`/`style` via `network_config()`, and
/// `dispatch_check` takes the whole struct instead of three positional `&str`
/// — a named field can't be swapped past another one at a call site the way
/// three bare strings can.
#[derive(Clone)]
pub(crate) struct LiveConfig {
    pub(crate) enabled: bool,
    pub(crate) endpoint: String,
    /// `{{secret:scribe-token}}` — resolved against the vault in the network
    /// path (secrets.rs), never stored here in plaintext.
    pub(crate) token: String,
    pub(crate) language: String,
    /// Rewrite style wire value (`scribeRewriteStyle` in Settings — formal /
    /// casual / concise / expand / leet). Only `hotkey_rewrite` (Ctrl+Alt+R)
    /// reads this; there is no per-invocation picker (see its `ponytail:`
    /// note in `mod.rs`).
    pub(crate) style: String,
    pub(crate) ignore_fullscreen: bool,
    pub(crate) disabled_apps: Vec<String>,
    pub(crate) nib_offsets: BTreeMap<String, NibOffset>,
    pub(crate) dictionary: Vec<String>,
    pub(crate) ignored_rules: Vec<String>,
    pub(crate) quiet_mode: bool,
    pub(crate) app_levels: BTreeMap<String, String>,
    revision: u64,
}

static CONFIG: Mutex<LiveConfig> = Mutex::new(LiveConfig {
    enabled: false,
    endpoint: String::new(),
    token: String::new(),
    language: String::new(),
    style: String::new(),
    ignore_fullscreen: true,
    disabled_apps: Vec::new(),
    nib_offsets: BTreeMap::new(),
    dictionary: Vec::new(),
    ignored_rules: Vec::new(),
    quiet_mode: false,
    app_levels: BTreeMap::new(),
    revision: 0,
});

/// One watcher thread per process, and one keyboard hook for the process'
/// lifetime (there is no unhook — turning the setting off stops the loop).
static RUNNING: AtomicBool = AtomicBool::new(false);
static HOOKED: AtomicBool = AtomicBool::new(false);

/// Clears `RUNNING` on drop rather than a plain store, so a panic mid-tick
/// (a poisoned `SESSION` lock — this codebase treats that as recoverable
/// elsewhere, see `unwrap_or_else(|e| e.into_inner())` at `mod.rs:664` — or a
/// panic inside a Tauri window call) still releases the flag on unwind. Without
/// this, a panicked watcher leaves `RUNNING == true` with no thread behind it,
/// and every later `scribe_set_live(true)` is a permanent no-op until the app
/// restarts.
struct RunFlag;
impl Drop for RunFlag {
    fn drop(&mut self) {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

/// Where the watcher last docked the nib (physical px) — the panel anchors to
/// it, including from `scribe_toggle_panel`, which has no other way to know.
static NIB_POS: Mutex<(i32, i32, i32, i32)> = Mutex::new((0, 0, 22, 22));
static NIB_HIDDEN_UNTIL: Mutex<Option<Instant>> = Mutex::new(None);
static NIB_FIELD: Mutex<Option<uia::FieldInfo>> = Mutex::new(None);
static NIB_MOVING: AtomicBool = AtomicBool::new(false);
static NIB_STATUS: Mutex<String> = Mutex::new(String::new());

struct NibMove;
impl Drop for NibMove {
    fn drop(&mut self) {
        NIB_MOVING.store(false, Ordering::SeqCst);
    }
}

/// Temporarily remove both overlays without changing live checking or hotkeys.
#[tauri::command]
pub fn scribe_hide_temporarily(app: AppHandle) -> Result<(), String> {
    *NIB_HIDDEN_UNTIL.lock().unwrap() = Some(Instant::now() + Duration::from_secs(15 * 60));
    super::hide_overlay(&app, "nib")?;
    super::hide_overlay(&app, "panel")
}

fn nib_hidden_at(now: Instant) -> bool {
    NIB_HIDDEN_UNTIL.lock().unwrap().is_some_and(|until| now < until)
}

fn current_nib_field(app: &AppHandle) -> Result<uia::FieldInfo, String> {
    if !network_config().enabled {
        return Err("Enable the live indicator in Settings before moving it.".into());
    }
    let field = NIB_FIELD.lock().unwrap().clone();
    field
        .filter(|field| !field.exe.is_empty() && (uia::foreground_window() == field.hwnd || own_overlay_focused(app)))
        .ok_or_else(|| "Focus a text field before moving its indicator.".into())
}

fn save_nib_offset(app: &AppHandle, exe: &str, offset: Option<NibOffset>) -> Result<(), String> {
    {
        let mut cfg = CONFIG.lock().unwrap();
        if let Some(offset) = offset {
            cfg.nib_offsets.insert(exe.to_lowercase(), offset);
        } else {
            cfg.nib_offsets.remove(&exe.to_lowercase());
        }
    }
    // The main webview owns settings and their disk mirror, like disabled apps.
    app.emit("scribe-nib-offset", serde_json::json!({ "exe": exe, "offset": offset }))
        .map_err(|e| e.to_string())
}

/// Alt-drag uses the native modal move loop; arrows use logical-pixel nudges.
#[tauri::command]
pub async fn scribe_move_nib(app: AppHandle, dx: Option<i32>, dy: Option<i32>) -> Result<(), String> {
    let nudge = match (dx, dy) {
        (None, None) => None,
        (Some(dx), Some(dy)) if dx.unsigned_abs() <= 1_000 && dy.unsigned_abs() <= 1_000 => Some((dx, dy)),
        _ => return Err("Move requires two offsets between -1000 and 1000.".into()),
    };
    let field = current_nib_field(&app)?;
    if NIB_MOVING.swap(true, Ordering::SeqCst) {
        return Err("The indicator is already moving.".into());
    }
    let _moving = NibMove;
    let win = super::overlay_window(&app, "nib", super::NIB_SIZE)?;
    let (fx, fy, fw, fh) = field.rect;
    let (monitor, scale) = monitor_at(&app, fx + fw - 1, fy);
    let cfg = network_config();
    let size = nib_size(&app);
    let start = nib_position(field.rect, size, monitor, cfg.nib_offsets.get(&field.exe).copied(), scale)
        .unwrap_or((monitor.0 + monitor.2 - size.0 - 6, monitor.1 + 6));
    let position = if let Some((dx, dy)) = nudge {
        (start.0 + (dx as f64 * scale).round() as i32, start.1 + (dy as f64 * scale).round() as i32)
    } else {
        // Native drop is authoritative: DOM mouseup may be outside the webview.
        super::hide_overlay(&app, "panel")?;
        super::scribe_show_nib(app.clone(), start.0, start.1)?;
        let hwnd = super::window_hwnd(&win)?;
        let source_hwnd = field.hwnd;
        let (tx, rx) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || {
            let result = uia::drag_window(hwnd);
            // Wry can focus its webview during native moves; restore only if
            // the nib took focus, preserving switches to another application.
            if uia::foreground_window() == hwnd { uia::set_foreground(source_hwnd); }
            let _ = tx.send(result);
        })
            .map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || rx.recv().map_err(|e| e.to_string())?)
            .await.map_err(|e| e.to_string())??
    };
    if nudge.is_none() && position == start {
        return Ok(()); // An unchanged or cancelled drag keeps automatic placement.
    }
    let requested = NibOffset {
        x: (position.0 - fx - fw) as f64 / scale,
        y: (position.1 - fy - fh) as f64 / scale,
    };
    let mut final_position = position;
    // A drag across displays can rescale the nib; clamp against its final size.
    for _ in 0..2 {
        let size = nib_size(&app);
        final_position = nib_position(field.rect, size, monitor, Some(requested), scale)
            .ok_or_else(|| "No room for the indicator on this display.".to_string())?;
        super::scribe_show_nib(app.clone(), final_position.0, final_position.1)?;
        if nib_size(&app) == size { break; }
    }
    let size = nib_size(&app);
    *NIB_POS.lock().unwrap() = (final_position.0, final_position.1, size.0, size.1);
    *NIB_HIDDEN_UNTIL.lock().unwrap() = None;
    save_nib_offset(&app, &field.exe, Some(NibOffset {
        x: (final_position.0 - fx - fw) as f64 / scale,
        y: (final_position.1 - fy - fh) as f64 / scale,
    }))?;
    if panel_visible(&app) { place_panel(&app); }
    if !network_config().enabled { super::hide_overlay(&app, "nib")?; }
    Ok(())
}

#[tauri::command]
pub fn scribe_reset_nib_position(app: AppHandle) -> Result<(), String> {
    let field = current_nib_field(&app)?;
    if NIB_MOVING.load(Ordering::SeqCst) {
        return Err("Finish moving the indicator before resetting its position.".into());
    }
    save_nib_offset(&app, &field.exe, None)
}

/// Push the live-nib settings into the watcher, starting it if this turned it
/// on. The only entry point: the loop never reads settings itself, and the
/// keyboard hook is installed here (inside `start`) rather than at app boot,
/// so a user who leaves `scribeNib` off never gets one.
#[tauri::command]
pub fn scribe_set_live(
    app: AppHandle,
    enabled: bool,
    endpoint: String,
    token: String,
    language: String,
    style: String,
    ignore_fullscreen: bool,
    disabled_apps: Vec<String>,
    nib_offsets: BTreeMap<String, NibOffset>,
    dictionary: Vec<String>,
    ignored_rules: Vec<String>,
    quiet_mode: bool,
    app_levels: BTreeMap<String, String>,
) {
    let mut cfg = LiveConfig {
        enabled,
        endpoint,
        token,
        language,
        style,
        ignore_fullscreen,
        disabled_apps,
        nib_offsets: nib_offsets.into_iter()
            .filter(|(exe, offset)| !exe.trim().is_empty() && offset.valid())
            .map(|(exe, offset)| (exe.trim().to_lowercase(), offset))
            .collect(),
        dictionary: dictionary.into_iter().take(2_000)
            .map(|word| word.trim().to_lowercase())
            .filter(|word| !word.is_empty() && word.chars().count() <= 100 && !word.chars().any(char::is_whitespace))
            .collect::<BTreeSet<_>>().into_iter().collect(),
        ignored_rules: ignored_rules.into_iter().take(2_000)
            .map(|rule| rule.trim().to_string())
            .filter(|rule| !rule.is_empty() && rule.len() <= 200 && rule.bytes().all(|c| c.is_ascii_alphanumeric() || b"_:/.-".contains(&c)))
            .collect::<BTreeSet<_>>().into_iter().collect(),
        quiet_mode,
        app_levels: app_levels.into_iter().take(2_000)
            .filter(|(exe, level)| !exe.trim().is_empty() && exe.len() <= 260 && matches!(level.as_str(), "spelling" | "grammar" | "all"))
            .map(|(exe, level)| (exe.trim().to_lowercase(), level)).collect(),
        revision: 0,
    };
    let refresh = {
        let mut current = CONFIG.lock().unwrap();
        let refresh = current.enabled != cfg.enabled || current.endpoint != cfg.endpoint || current.token != cfg.token
            || current.language != cfg.language || current.ignore_fullscreen != cfg.ignore_fullscreen
            || current.disabled_apps != cfg.disabled_apps || current.dictionary != cfg.dictionary
            || current.ignored_rules != cfg.ignored_rules || current.app_levels != cfg.app_levels;
        cfg.revision = current.revision + u64::from(refresh);
        *current = cfg;
        if refresh {
            // Invalidate pending results and remove newly ignored advice now.
            // Rechecking below also recovers advice when preferences are removed.
            if let Some(session) = super::SESSION.lock().unwrap().as_mut() {
                session.gen = super::next_gen();
                session.issues = filter_issues(&session.snapshot, &session.exe, std::mem::take(&mut session.issues), &current);
            }
        }
        refresh
    };
    if refresh {
        emit_after_action(&app);
        schedule_recheck_inner(&app, true);
    }
    if enabled {
        start(app);
    }
    // Turning it off needs nothing here: the loop re-reads `enabled` at the top
    // of its next tick, hides both overlays, and exits.
}

/// Start the watcher. Idempotent — a second call while one is running is a
/// no-op, so every settings change can call it unconditionally.
pub fn start(app: AppHandle) {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return; // already watching
    }
    if !HOOKED.swap(true, Ordering::SeqCst) {
        uia::install_keyboard_hook();
    }
    thread::spawn(move || {
        // Held for the rest of the closure so a panic anywhere below — inside
        // `watch`, or in the cleanup calls that follow it — still clears
        // RUNNING on unwind (see `RunFlag`'s doc comment).
        let run_flag = RunFlag;
        // Build both overlays up front: their webviews then have their
        // `nib_state`/`panel_data` listeners mounted long before the first
        // check emits one, and the docking math below reads the nib's real
        // size instead of falling back to the builder constant.
        let _ = super::overlay_window(&app, "nib", super::NIB_SIZE);
        let _ = super::overlay_window(&app, "panel", super::PANEL_SIZE);
        watch(&app);
        // Disabled: leave nothing floating.
        let _ = super::hide_overlay(&app, "nib");
        let _ = super::hide_overlay(&app, "panel");
        // Explicit, not just end-of-scope: RUNNING must be false BEFORE the
        // restart check below, or the nested `start()` call's swap sees it
        // still true (this guard hasn't dropped yet) and wrongly no-ops.
        drop(run_flag);
        // Closes the off-then-immediately-on race: a `start` that landed while
        // this thread was winding down saw RUNNING still true and did nothing,
        // which would leave the setting on with no watcher behind it.
        if CONFIG.lock().unwrap().enabled {
            start(app);
        }
    });
}

/// The tick loop. Returns when the setting goes off.
fn watch(app: &AppHandle) {
    let mut shown = false;
    let mut last = (i32::MIN, i32::MIN);
    // Which field we're tracking. Upstream kept this in the session; here the
    // session is only created when a check is dispatched (see `set_session`'s
    // two-step contract), so the loop owns "am I still on the same field".
    let mut current: Option<(isize, u64)> = None;

    loop {
        thread::sleep(Duration::from_millis(TICK_MS));
        let cfg = CONFIG.lock().unwrap().clone();
        if !cfg.enabled {
            return;
        }
        if NIB_MOVING.load(Ordering::SeqCst) {
            continue;
        }

        // A click that activated one of our overlays despite WS_EX_NOACTIVATE:
        // freeze the tick rather than tear the nib and panel down under the
        // user's cursor mid-click.
        if own_overlay_focused(app) {
            continue;
        }

        let paused = cfg.ignore_fullscreen && uia::fullscreen_foreground();
        let info = if paused { None } else { uia::focused_editable_info() };
        if NIB_MOVING.load(Ordering::SeqCst) {
            continue;
        }

        match info {
            Some(i) if i.pid != std::process::id() && !app_disabled(&cfg.disabled_apps, &i.exe) => {
                *NIB_FIELD.lock().unwrap() = Some(i.clone());
                let switched = current != Some((i.hwnd, i.field_id));
                if switched {
                    current = Some((i.hwnd, i.field_id));
                    // The previous field's suggestions must not outlive it —
                    // on screen or in the session (see `clear_session`).
                    super::clear_session();
                    emit_nib_state(app, "idle", 0);
                    let _ = super::hide_overlay(app, "panel");
                }

                // Terminal panes are read-only for us (the UIA buffer is the
                // rendered screen, chrome and all), so no live checking — the
                // nib just docks as a launcher for the selection-based popups.
                //
                // Otherwise: a fresh field, or unchecked keystrokes followed by
                // a pause.
                if !i.terminal {
                    let stamp = uia::last_type_stamp();
                    if switched || should_check(uia::ms_since_type(), super::checked_stamp(), stamp)
                    {
                        look_at_field(app, &cfg, &i, stamp);
                    }
                }

                // Dock beside the field, with a little
                // move hysteresis so a jittery rect doesn't thrash SetWindowPos.
                let (nw, nh) = nib_size(app);
                let (fx, fy, fw, _) = i.rect;
                let (monitor, scale) = monitor_at(app, fx + fw - 1, fy);
                let position = nib_position(i.rect, (nw, nh), monitor, cfg.nib_offsets.get(&i.exe).copied(), scale);
                if NIB_MOVING.load(Ordering::SeqCst) {
                    continue;
                }
                // Keep a manual panel on this monitor even when no nib can fit.
                let (x, y) = position.unwrap_or((monitor.0 + monitor.2 - nw - 6, monitor.1 + 6));
                let moved = x.abs_diff(last.0) > 4 || y.abs_diff(last.1) > 4;
                *NIB_POS.lock().unwrap() = (x, y, nw, nh);
                // Manual checks can open the panel while the nib is hidden.
                if moved && panel_visible(app) {
                    place_panel(app);
                }
                if position.is_none() || nib_hidden_at(Instant::now()) || !quiet_nib_visible(cfg.quiet_mode, &NIB_STATUS.lock().unwrap()) {
                    if shown {
                        let _ = super::hide_overlay(app, "nib");
                        shown = false;
                    }
                    last = (x, y);
                    continue;
                }
                if !shown || moved {
                    if super::scribe_show_nib(app.clone(), x, y).is_err() {
                        continue;
                    }
                    last = (x, y);
                    shown = true;
                }
            }
            _ => {
                // Returning from Settings must recheck even without new keys.
                current = None;
                *NIB_FIELD.lock().unwrap() = None;
                if shown {
                    let _ = super::hide_overlay(app, "nib");
                    shown = false;
                }
                // Unconditional, not gated on `shown`: today the panel can only
                // open from the nib, so this never fires with the panel up and
                // the nib not — but a global hotkey (Task 9) that opens the
                // panel directly would otherwise leave it floating over an
                // unrelated app after a focus change.
                let _ = super::hide_overlay(app, "panel");
            }
        }
    }
}

fn nib_position(
    field: (i32, i32, i32, i32),
    size: (i32, i32),
    monitor: (i32, i32, i32, i32),
    offset: Option<NibOffset>,
    scale: f64,
) -> Option<(i32, i32)> {
    let Some(offset) = offset.filter(|offset| offset.valid()) else {
        return dock_pos(field, size, monitor);
    };
    let (fx, fy, fw, fh) = field;
    let (nw, nh) = size;
    let (mx, my, mw, mh) = monitor;
    let (left, top, right, bottom) = (mx + 6, my + 6, mx + mw - nw - 6, my + mh - nh - 6);
    if fw <= 0 || fh <= 0 || nw <= 0 || nh <= 0 || right < left || bottom < top {
        return None;
    }
    // An explicit user position may overlap the field; keep it on-screen.
    Some((
        (fx + fw + (offset.x * scale).round() as i32).clamp(left, right),
        (fy + fh + (offset.y * scale).round() as i32).clamp(top, bottom),
    ))
}

/// Dispatch decision for one tick: only check once typing has actually paused,
/// and only once per pause. `checked_stamp` is the keyboard stamp a previous
/// dispatch already consumed (0 if none); `stamp` is the current one. Both are
/// tick counts from the keyboard hook, so `stamp > checked_stamp` means "keys
/// have landed since we last looked".
fn should_check(ms_since_type: u64, checked_stamp: u64, stamp: u64) -> bool {
    ms_since_type >= CHECK_DEBOUNCE_MS && stamp > checked_stamp
}

/// Read the field and either dispatch a check or consume the typing stamp.
/// The session always describes THIS field here — a focus switch clears it —
/// so its snapshot is what "have we already checked this text" compares to.
fn look_at_field(app: &AppHandle, cfg: &LiveConfig, i: &uia::FieldInfo, stamp: u64) {
    let Some(text) = uia::read_focused_text() else {
        return;
    };
    let snapshot = super::session_view().map(|(_, _, snapshot, _)| snapshot);
    if worth_checking(&text, snapshot.as_deref()) {
        dispatch_check(app, cfg, i, text);
        return;
    }
    // Nothing worth sending: consume the stamp so the next tick doesn't re-read
    // the same text. When the text IS new (too short, or past the size
    // ceiling), that also replaces the stale snapshot and clears its issues —
    // a visible state change, so the UI is pushed too.
    if snapshot.as_deref() == Some(text.as_str()) {
        super::mark_checked(stamp);
    } else if super::set_session(None, i.hwnd, i.field_id, i.exe.clone(), text, Vec::new()).is_some()
    {
        emit_nib_state(app, "idle", 0);
        emit_panel_data(app);
    }
}

/// Whether `text` is worth sending to LanguageTool: different from what we
/// already checked (`snapshot`, if any — `None` when no field is tracked yet),
/// with enough real content to be worth a round trip (`trim().len() >= 3`
/// filters empty/whitespace-only fields), and under the ~20 KB ceiling so a
/// huge document isn't shipped on every typing pause. **Preserve verbatim**
/// (per the plan) — `text.len()` is BYTES, not chars, matching upstream's
/// `start_check`; do not "fix" it into a char count.
fn worth_checking(text: &str, snapshot: Option<&str>) -> bool {
    snapshot != Some(text) && text.trim().len() >= 3 && text.len() <= MAX_CHECK_BYTES
}

/// The config currently known to the live loop. Kept fresh by
/// `scribe_set_live` regardless of whether the live loop itself is enabled —
/// `ScribeRunner`'s effect in App.tsx runs on every relevant settings change,
/// not only when `scribeNib` is on — so `mod.rs`'s hotkey_check/hotkey_rewrite
/// (Ctrl+Alt+G/R) can reuse it instead of plumbing a second settings mirror
/// into Rust just for them.
pub(crate) fn network_config() -> LiveConfig {
    CONFIG.lock().unwrap().clone()
}

/// Send `text` to LanguageTool off the tick thread and install the result.
///
/// Two-step session install (upstream's start_check / result split): this
/// dispatch is the ONLY call that writes `checked_stamp`, which is what stops
/// the debounce above from re-firing every 350 ms during one pause. The result
/// installs snapshot + issues under the gen captured here, or is discarded if
/// a newer check — or a different field — took the session over meanwhile.
///
/// The snapshot goes in empty on purpose: until the result lands there is no
/// text/issue pair the panel could act on, and the gen bump has already made
/// every rendered panel row stale.
///
/// `pub(crate)`, not private: `mod.rs`'s `hotkey_check` (Ctrl+Alt+G) calls this
/// directly for an on-demand check, bypassing the debounce entirely — it takes
/// the whole `LiveConfig` (now `pub(crate)`) rather than endpoint/token/
/// language as three positional `&str`, so a caller can't swap two of them
/// past each other and still compile clean.
pub(crate) fn dispatch_check(
    app: &AppHandle,
    cfg: &LiveConfig,
    i: &uia::FieldInfo,
    text: String,
) {
    dispatch_check_for(app, cfg, i, text, None);
}

fn dispatch_check_for(app: &AppHandle, cfg: &LiveConfig, i: &uia::FieldInfo, text: String, expect_gen: Option<u64>) {
    let full_text = if i.terminal { None } else { uia::read_focused_text() };
    if full_text.as_ref().is_some_and(|current| current != &text)
        || !check_field_matches(i.hwnd, i.field_id, uia::focused_editable_info().as_ref()) { return; }
    let full_field = full_text.is_some();
    let (gen, stamp) = {
        let current = CONFIG.lock().unwrap();
        if current.revision != cfg.revision { return; }
        let Some(gen) = super::set_session(
            expect_gen,
            i.hwnd,
            i.field_id,
            i.exe.clone(),
            String::new(),
            Vec::new(),
        ) else { return; };
        let stamp = uia::last_type_stamp();
        if expect_gen.is_some() { super::mark_checked(stamp); }
        (gen, stamp)
    };
    emit_nib_state(app, "checking", 0);
    emit_panel_data(app);
    let (app, hwnd, field_id, exe) = (app.clone(), i.hwnd, i.field_id, i.exe.clone());
    let cfg = cfg.clone();
    let terminal = i.terminal;
    thread::spawn(move || {
        // The frontend only ever sends the `{{secret:...}}` placeholder; the
        // real bearer token is resolved here, in the network path, exactly as
        // ai_proxy/tts_proxy do (secrets.rs).
        let token = crate::secrets::resolve_secrets(&cfg.token);
        // Text/identity were sampled separately; revalidate before transmission.
        let same_text = terminal || uia::read_focused_text().map_or(!full_field, |current| current == text);
        let safe_to_send = same_text && uia::last_type_stamp() == stamp
            && check_field_matches(hwnd, field_id, uia::focused_editable_info().as_ref())
            && network_config().revision == cfg.revision;
        let result = safe_to_send.then(|| net::check(&text, &cfg.endpoint, &token, &cfg.language));
        let focused = uia::focused_editable_info();
        let target_current = check_field_matches(hwnd, field_id, focused.as_ref())
            && uia::last_type_stamp() == stamp
            && (terminal || uia::read_focused_text().map_or(!full_field, |current| current == text));
        let current = CONFIG.lock().unwrap();
        if current.revision != cfg.revision { return; }
        if !target_current || result.is_none() {
            let mut session = super::SESSION.lock().unwrap();
            if session.as_ref().is_some_and(|session| session.gen == gen) {
                *session = None;
                drop(session);
                drop(current);
                emit_nib_state(&app, "idle", 0);
                emit_panel_data(&app);
            }
            return;
        }
        match result.unwrap() {
            Ok(issues) => {
                let issues = filter_issues(&text, &exe, issues, &cfg);
                let count = issues.len();
                if super::set_session(Some(gen), hwnd, field_id, exe, text, issues).is_some() {
                    drop(current);
                    emit_nib_state(&app, if count > 0 { "issues" } else { "clean" }, count);
                    emit_panel_data(&app);
                }
            }
            // A superseded failure stays quiet — a newer check is already in
            // flight and its "checking" state must not be replaced by a dead
            // one from the check it replaced.
            //
            // Route through `set_session`'s hwnd+field_id+gen check — same as
            // the success path gets for free — rather than comparing `gen`
            // alone. `gen` is drawn from a process-global counter (`NEXT_GEN`
            // in mod.rs) so a value really is unique across fields, but the
            // hwnd+field_id half is what keeps this in lockstep with
            // `set_session`'s contract rather than reimplementing half of it.
            // Writes back the same empty
            // snapshot/issues the optimistic install above already put there,
            // so a stale result from a field we've since left is discarded
            // exactly like the success path discards it.
            Err(_) => {
                if super::set_session(Some(gen), hwnd, field_id, exe, String::new(), Vec::new())
                    .is_some()
                {
                    drop(current);
                    emit_nib_state(&app, "error", 0);
                }
            }
        }
    });
}

/// Case-insensitive disabled-apps check (the list is hand-editable in Settings).
fn app_disabled(list: &[String], exe: &str) -> bool {
    list.iter().any(|e| e.eq_ignore_ascii_case(exe))
}

impl LiveConfig {
    fn check_level(&self, exe: &str) -> &str {
        self.app_levels.get(&exe.trim().to_lowercase()).map(String::as_str).unwrap_or("all")
    }
}

pub(crate) fn filter_issues(text: &str, exe: &str, issues: Vec<net::Issue>, cfg: &LiveConfig) -> Vec<net::Issue> {
    let total = super::text::utf16_len(text);
    let level = cfg.check_level(exe);
    issues.into_iter().filter(|issue| {
        let Some(end) = issue.offset.checked_add(issue.length).filter(|end| *end <= total) else { return false; };
        let Some(word) = super::text::slice_u16(text, issue.offset, issue.length) else { return false; };
        if (level == "spelling" && issue.kind != "spelling") || (level == "grammar" && issue.kind == "style")
            || (!issue.rule_id.is_empty() && cfg.ignored_rules.contains(&issue.rule_id)) { return false; }
        if issue.kind != "spelling" || !cfg.dictionary.contains(&word.to_lowercase()) { return true; }
        let (start, finish) = (super::text::u16_to_byte(text, issue.offset).unwrap(), super::text::u16_to_byte(text, end).unwrap());
        // ponytail: non-ASCII punctuation conservatively counts as word text;
        // use Unicode categories if dictionary words beside it need accepting.
        let word_char = |c: char| c.is_alphanumeric() || matches!(c, '_' | '-' | '\'' | '’')
            || (!c.is_ascii() && !c.is_whitespace());
        text[..start].chars().next_back().is_some_and(word_char) || text[finish..].chars().next().is_some_and(word_char)
    }).collect()
}

fn quiet_nib_visible(quiet: bool, status: &str) -> bool { !quiet || matches!(status, "issues" | "error") }

fn check_field_matches(hwnd: isize, field_id: u64, current: Option<&uia::FieldInfo>) -> bool {
    hwnd != 0 && field_id != 0 && current.is_some_and(|field| field.pid != std::process::id() && field.hwnd == hwnd && field.field_id == field_id)
}

fn recheck_matches(expected: (u64, isize, u64, u64), current: (u64, isize, u64, u64), expected_text: &str, current_text: &str) -> bool {
    expected == current && expected_text == current_text
}

/// Reconcile once after an edit, without simulating keys or changing focus.
pub fn schedule_recheck(app: &AppHandle) { schedule_recheck_inner(app, false); }

fn schedule_recheck_inner(app: &AppHandle, refresh: bool) {
    let Some(session) = super::SESSION.lock().unwrap().clone() else { return; };
    let stamp = uia::last_type_stamp();
    let (app, cfg) = (app.clone(), network_config());
    thread::spawn(move || {
        let mut expected_text = session.snapshot;
        if refresh && expected_text.is_empty() {
            let Some(field) = uia::focused_editable_info() else { return; };
            if field.hwnd != session.hwnd || field.field_id != session.field_id || field.terminal { return; }
            let Some(text) = uia::read_focused_text() else { return; };
            expected_text = text;
        }
        thread::sleep(Duration::from_millis(900));
        let Some(field) = uia::focused_editable_info() else { return; };
        if field.terminal || field.pid == std::process::id() || app_disabled(&cfg.disabled_apps, &field.exe)
            || (cfg.ignore_fullscreen && uia::fullscreen_foreground()) { return; }
        let Some(text) = uia::read_focused_text() else { return; };
        if text.trim().is_empty() || text.len() > MAX_CHECK_BYTES || !recheck_matches(
            (session.gen, session.hwnd, session.field_id, stamp),
            (super::session_gen(), field.hwnd, field.field_id, uia::last_type_stamp()), &expected_text, &text,
        ) { return; }
        dispatch_check_for(&app, &cfg, &field, text, Some(session.gen));
    });
}

// --- UI events -----------------------------------------------------------
//
// The contract Task 7's `src/lib/scribe.ts` renders against:
//   nib_state  { status, count }   status ∈ idle|checking|clean|issues|error
//   panel_data { gen, exe, text, issues }  — `text` is the checked snapshot,
//   and every issue offset is a UTF-16 offset into exactly that string.

// `pub(super)`: `mod.rs`'s `hotkey_rewrite` (Ctrl+Alt+R) surfaces a rewrite
// failure through the same "error" nib state a live-loop check failure gets.
pub(super) fn emit_nib_state(app: &AppHandle, status: &str, count: usize) {
    *NIB_STATUS.lock().unwrap() = status.to_string();
    let _ = app.emit("nib_state", serde_json::json!({ "status": status, "count": count }));
}

/// Push the live session to the panel. NEVER call while holding SESSION.
pub fn emit_panel_data(app: &AppHandle) {
    let (gen, exe, text, issues) = super::session_view().unwrap_or_default();
    let cfg = network_config();
    let _ = app.emit(
        "panel_data",
        serde_json::json!({ "gen": gen, "exe": exe, "text": text, "issues": issues, "checkLevel": cfg.check_level(&exe) }),
    );
    super::emit_action_state(app);
}

/// Re-push both events after a panel action (apply / apply-all / dismiss).
/// LOAD-BEARING: those actions bump the session's `gen`, so without this the
/// panel's cached gen is stale the instant one succeeds and every later click
/// is silently refused — see the contract note in src/lib/scribe.ts.
pub fn emit_after_action(app: &AppHandle) {
    match super::session_view() {
        Some((_, _, text, _)) if text.is_empty() => emit_nib_state(app, "idle", 0),
        Some((_, _, _, issues)) => {
            let count = issues.len();
            emit_nib_state(app, if count > 0 { "issues" } else { "clean" }, count);
        }
        // `do_apply` cleared the session outright (the line-ending-mismatch
        // path): the field still has unverified issues in it, we just can't
        // trust our offsets against it until the next check — "idle", not the
        // all-clear of "clean" (finding 5).
        None => emit_nib_state(app, "idle", 0),
    }
    emit_panel_data(app);
}

// --- Window geometry ------------------------------------------------------

/// Prefer the right/left side, then below. Never clamp onto the field or
/// move above it into caption buttons; hide when there's no room.
/// ponytail: field bounds cannot identify nearby buttons; temporary hide
/// handles crowded layouts until UIA sibling hit-testing is needed.
fn dock_pos(
    (fx, fy, fw, fh): (i32, i32, i32, i32),
    (nw, nh): (i32, i32),
    (mx, my, mw, mh): (i32, i32, i32, i32),
) -> Option<(i32, i32)> {
    let (left, top, right, bottom) = (mx + 6, my + 6, mx + mw - nw - 6, my + mh - nh - 6);
    if fw <= 0 || fh <= 0 || nw <= 0 || nh <= 0 || right < left || bottom < top {
        return None;
    }
    let y = (fy + fh - nh).clamp(top, bottom);
    let x = (fx + fw - nw - 8).clamp(left, right);
    [(fx + fw + 6, y), (fx - nw - 6, y), (x, fy + fh + 6)]
        .into_iter()
        .find(|&(x, y)| x >= left && x <= right && y >= top && y <= bottom)
}

/// Where the panel anchors: right-aligned under the nib, flipped above when
/// clipped by the monitor's bottom edge, clamped inside it either way.
fn panel_pos(
    (nx, ny, nw, nh): (i32, i32, i32, i32),
    (pw, ph): (i32, i32),
    (mx, my, mw, mh): (i32, i32, i32, i32),
) -> (i32, i32) {
    let mut y = ny + nh + 8;
    if y + ph > my + mh - 8 {
        y = ny - ph - 8;
    }
    (
        (nx + nw - pw).clamp(mx + 8, (mx + mw - pw - 8).max(mx + 8)),
        y.clamp(my + 8, (my + mh - ph - 8).max(my + 8)),
    )
}

/// The work area of the monitor containing (x, y), excluding its taskbar.
fn monitor_at(app: &AppHandle, x: i32, y: i32) -> ((i32, i32, i32, i32), f64) {
    app.monitor_from_point(x as f64, y as f64)
        .ok().flatten()
        .map(|m| {
            let area = m.work_area();
            ((area.position.x, area.position.y, area.size.width as i32, area.size.height as i32), m.scale_factor())
        })
        .unwrap_or(((0, 0, 1920, 1080), 1.0))
}

/// Position the panel against the nib. Runs the placement twice when a
/// cross-DPI move rescales the window (its physical size changes only after
/// the first set_position, so the first clamp used the wrong one).
pub fn place_panel(app: &AppHandle) {
    let Some(w) = app.get_webview_window("panel") else {
        return;
    };
    let nib = *NIB_POS.lock().unwrap();
    let (monitor, _) = monitor_at(app, nib.0 + nib.2 / 2, nib.1 + nib.3 / 2);
    for _ in 0..2 {
        let Ok(size) = w.outer_size() else { return };
        let (pw, ph) = (size.width as i32, size.height as i32);
        let (x, y) = panel_pos(nib, (pw, ph), monitor);
        let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
        let now = w.outer_size().map(|s| (s.width as i32, s.height as i32));
        if now.unwrap_or((pw, ph)) == (pw, ph) {
            return; // no rescale — the clamp used the right size
        }
    }
}

fn panel_visible(app: &AppHandle) -> bool {
    app.get_webview_window("panel")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

/// The nib's real outer size, or the size it was built with before its window
/// exists.
fn nib_size(app: &AppHandle) -> (i32, i32) {
    app.get_webview_window("nib")
        .and_then(|w| w.outer_size().ok())
        .map(|s| (s.width as i32, s.height as i32))
        .unwrap_or(super::NIB_SIZE)
}

/// True when one of our own overlays is the foreground window.
fn own_overlay_focused(app: &AppHandle) -> bool {
    let fg = uia::foreground_window();
    if fg == 0 {
        return false; // no foreground window (or not Windows) — nothing to freeze for
    }
    ["nib", "panel"].iter().any(|label| {
        app.get_webview_window(label)
            .and_then(|w| super::window_hwnd(&w).ok())
            .is_some_and(|h| h == fg)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check_cfg() -> LiveConfig {
        LiveConfig {
            enabled: false, endpoint: String::new(), token: String::new(), language: String::new(),
            style: String::new(), ignore_fullscreen: true, disabled_apps: Vec::new(), nib_offsets: BTreeMap::new(),
            dictionary: Vec::new(), ignored_rules: Vec::new(), quiet_mode: false, app_levels: BTreeMap::new(), revision: 0,
        }
    }

    fn advice(offset: usize, length: usize, kind: &str, rule: &str) -> net::Issue {
        net::Issue { offset, length, message: "Advice".into(), replacements: vec!["fix".into()], kind: kind.into(), rule_id: rule.into() }
    }

    #[test]
    fn preferences_filter_whole_dictionary_words_rules_and_app_levels() {
        let mut cfg = check_cfg();
        cfg.dictionary = vec!["cipherscribe".into(), "teh".into()];
        cfg.ignored_rules = vec!["STYLE_RULE".into()];
        let text = "😀 CipherScribe tehical teh";
        let issues = vec![advice(3, 12, "spelling", "SPELL"), advice(16, 3, "spelling", "SPELL"), advice(24, 3, "spelling", "SPELL"), advice(3, 12, "grammar", "GRAMMAR"), advice(3, 12, "style", "STYLE_RULE")];
        let out = filter_issues(text, "notepad.exe", issues.clone(), &cfg);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].offset, 16, "dictionary must not accept only the start of a larger word");
        assert_eq!(out[1].kind, "grammar", "dictionary suppresses spelling only");
        cfg.app_levels.insert("notepad.exe".into(), "spelling".into());
        assert_eq!(filter_issues(text, "NOTEPAD.EXE", issues.clone(), &cfg).len(), 1);
        cfg.app_levels.insert("notepad.exe".into(), "grammar".into());
        cfg.ignored_rules.clear();
        assert_eq!(filter_issues(text, "notepad.exe", issues.clone(), &cfg).len(), 2);
        assert_eq!(filter_issues(text, "other.exe", issues, &cfg).len(), 3, "unset apps keep all advice");
        let invalid = vec![advice(usize::MAX, 2, "spelling", "SPELL"), advice(1, 1, "spelling", "SPELL"), advice(26, 3, "spelling", "SPELL")];
        assert!(filter_issues(text, "other.exe", invalid, &cfg).is_empty(), "malformed spans cannot reach native edit actions");
        cfg.dictionary.push("cafe".into());
        assert_eq!(filter_issues("cafe\u{301}", "other.exe", vec![advice(0, 4, "spelling", "SPELL")], &cfg).len(), 1, "combining marks are part of the word");
    }

    #[test]
    fn quiet_mode_keeps_issues_and_errors_visible() {
        for status in ["idle", "checking", "clean"] { assert!(!quiet_nib_visible(true, status)); }
        for status in ["issues", "error"] { assert!(quiet_nib_visible(true, status)); }
        assert!(quiet_nib_visible(false, "clean"));
    }

    #[test]
    fn delayed_recheck_requires_unchanged_generation_field_text_and_typing() {
        let captured = (6, 100, 20, 50);
        assert!(recheck_matches(captured, captured, "after edit", "after edit"));
        for changed in [(7, 100, 20, 50), (6, 101, 20, 50), (6, 100, 21, 50), (6, 100, 20, 51)] {
            assert!(!recheck_matches(captured, changed, "after edit", "after edit"));
        }
        assert!(!recheck_matches(captured, captured, "after edit", "after edit typed"));
        let field = uia::FieldInfo { hwnd: 100, field_id: 20, pid: std::process::id() + 1, exe: "editor.exe".into(), rect: (0, 0, 100, 100), terminal: false };
        assert!(check_field_matches(100, 20, Some(&field)));
        assert!(!check_field_matches(100, 21, Some(&field)));
        assert!(!check_field_matches(100, 0, Some(&field)));
        assert!(!check_field_matches(100, 20, None));
    }

    /// Only check once typing has actually paused, and only once per pause.
    #[test]
    fn debounce_dispatches_once_per_pause() {
        assert!(!should_check(50, 0, 700)); // still typing
        assert!(should_check(800, 0, 700)); // paused, not yet checked
        assert!(!should_check(800, 800, 700)); // already checked this pause
    }

    /// A field nobody has ever typed into (`ms_since_type` = u64::MAX, no
    /// stamps) must not dispatch on the debounce — the focus switch is what
    /// checks it, exactly once.
    #[test]
    fn an_untouched_field_never_debounce_fires() {
        assert!(!should_check(u64::MAX, 0, 0));
    }

    /// The eligibility gate for a check dispatch: not identical to what we
    /// already checked, not near-empty, not over the size ceiling.
    #[test]
    fn worth_checking_skips_identical_text() {
        assert!(!worth_checking("hello world", Some("hello world")));
    }

    #[test]
    fn worth_checking_skips_near_empty_text() {
        assert!(!worth_checking("  ok  ", None)); // trims to "ok" — 2 chars
    }

    #[test]
    fn worth_checking_skips_text_over_the_ceiling() {
        let huge = "a".repeat(MAX_CHECK_BYTES + 1);
        assert!(!worth_checking(&huge, None));
    }

    #[test]
    fn worth_checking_flags_ordinary_new_text() {
        assert!(worth_checking("This sentance has a typo", None));
        assert!(worth_checking("new text", Some("old text")));
    }

    #[test]
    fn nib_falls_below_a_wide_field_but_never_onto_caption_buttons() {
        let monitor = (0, 0, 1920, 1080);
        let nib = (64, 30);
        assert_eq!(dock_pos((6, 300, 1908, 40), nib, monitor), Some((1842, 346)));
        assert_eq!(dock_pos((6, 0, 1908, 40), nib, monitor), Some((1842, 46)));
        assert_eq!(dock_pos((6, 1020, 1908, 40), nib, monitor), None);
    }

    #[test]
    fn nib_prefers_beside_the_field_to_avoid_bottom_right_controls() {
        let monitor = (0, 0, 1920, 1080);
        assert_eq!(dock_pos((400, 300, 500, 40), (64, 30), monitor), Some((906, 310)));
        assert_eq!(dock_pos((1800, 300, 100, 40), (64, 30), monitor), Some((1730, 310)));
    }

    /// A field hard against the right edge can't push the nib off the monitor,
    /// and a second monitor's rect (negative origin) clamps to ITS bounds, not
    /// the primary's.
    #[test]
    fn nib_stays_on_its_monitor() {
        assert_eq!(dock_pos((1800, 300, 200, 40), (64, 30), (0, 0, 1920, 1080)), Some((1730, 310)));
        assert_eq!(dock_pos((-1918, 10, 30, 40), (64, 30), (-1920, 0, 1920, 1080)), Some((-1882, 20)));
    }

    #[test]
    fn nib_hides_when_it_would_cover_the_field_or_taskbar() {
        assert_eq!(dock_pos((0, 0, 1920, 1080), (22, 22), (0, 0, 1920, 1080)), None);
        assert_eq!(dock_pos((0, 900, 1920, 100), (22, 22), (0, 0, 1920, 1040)), Some((1890, 1006)));
        assert_eq!(dock_pos((0, 900, 1920, 120), (22, 22), (0, 0, 1920, 1040)), None);
        assert_eq!(dock_pos((0, 0, 1920, 0), (22, 22), (0, 0, 1920, 1080)), None);
        assert_eq!(dock_pos((10, 10, 20, 20), (22, 22), (0, 0, 30, 30)), None);
    }

    #[test]
    fn temporary_hide_expires_without_changing_live_settings() {
        let now = Instant::now();
        *NIB_HIDDEN_UNTIL.lock().unwrap() = Some(now + Duration::from_secs(900));
        assert!(nib_hidden_at(now));
        assert!(nib_hidden_at(now + Duration::from_secs(899)));
        assert!(!nib_hidden_at(now + Duration::from_secs(900)));
        *NIB_HIDDEN_UNTIL.lock().unwrap() = None;
        assert!(!nib_hidden_at(now));
    }

    #[test]
    fn remembered_nib_offset_follows_the_field_at_its_display_scale() {
        let offset = Some(NibOffset { x: -80.0, y: 10.0 });
        let monitor = (0, 0, 1920, 1040);
        assert_eq!(nib_position((400, 300, 500, 40), (22, 22), monitor, offset, 1.0), Some((820, 350)));
        assert_eq!(nib_position((500, 500, 600, 50), (22, 22), monitor, offset, 1.0), Some((1020, 560)));
        assert_eq!(nib_position((400, 300, 500, 40), (44, 44), monitor, offset, 2.0), Some((740, 360)));
        assert_eq!(nib_position((400, 300, 500, 40), (22, 22), monitor, None, 1.0), Some((906, 318)));
    }

    #[test]
    fn remembered_nib_offset_stays_inside_the_work_area() {
        let offset = Some(NibOffset { x: 300.0, y: 400.0 });
        assert_eq!(nib_position((-1900, 900, 1800, 100), (22, 22), (-1920, 0, 1920, 1040), offset, 1.0), Some((-28, 1012)));
        assert_eq!(nib_position((0, 0, 1920, 1040), (22, 22), (0, 0, 1920, 1040), Some(NibOffset { x: -60.0, y: -60.0 }), 1.0), Some((1860, 980)));
    }

    /// The panel hangs under the nib, right-aligned with it, and flips above
    /// when the nib is near the bottom of the screen.
    #[test]
    fn panel_anchors_to_the_nib() {
        let monitor = (0, 0, 1920, 1080);
        assert_eq!(panel_pos((800, 200, 64, 30), (320, 220), monitor), (544, 238));
        let (_, y) = panel_pos((800, 1000, 64, 30), (320, 220), monitor);
        assert_eq!(y, 772, "no room below — flip above the nib");
    }

    /// Settings entries are hand-editable, so the exe match ignores case.
    #[test]
    fn disabled_apps_match_case_insensitively() {
        let list = vec!["Notepad.exe".to_string()];
        assert!(app_disabled(&list, "notepad.exe"));
        assert!(!app_disabled(&list, "code.exe"));
        assert!(!app_disabled(&[], "notepad.exe"));
    }
}
