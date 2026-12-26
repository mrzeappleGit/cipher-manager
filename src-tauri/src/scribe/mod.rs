//! CipherScribe: system-wide grammar checking and AI rewrite. Ported from the
//! standalone tray app at cipherScribe/desktop, which this replaces.
//! Windows-first (UI Automation); other platforms get inert stubs.

pub mod live;
pub mod net;
pub mod text;
pub mod uia;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::{thread, time::Duration};

use arboard::Clipboard;
use enigo::{Direction, Enigo, Key, Keyboard, Settings as EnigoSettings};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use net::Issue;

impl text::OffsetRange for Issue {
    fn offset(&self) -> usize {
        self.offset
    }
    fn length(&self) -> usize {
        self.length
    }
    fn set_offset(&mut self, off: usize) {
        self.offset = off;
    }
}

// --- Session state -----------------------------------------------------

/// What the auto-check engine knows about the focused field: the text we last
/// checked (`snapshot`) and the issues LT returned for it. `gen` invalidates
/// stale async results and stale panel actions.
///
/// Ported from cipherScribe's `Session` (lib.rs ~24-51).
#[derive(Clone)]
struct Session {
    /// Bumped on EVERY snapshot/issue mutation — stale panel actions and
    /// in-flight check results must fail their gen comparison.
    gen: u64,
    hwnd: isize,
    /// UIA runtime-id hash of the field element (multi-field windows).
    field_id: u64,
    /// Lowercased exe basename — the panel's "Turn off for <exe>" footer.
    exe: String,
    snapshot: String,
    issues: Vec<Issue>,
    /// Keyboard stamp already consumed by a check dispatch (debounce marker).
    checked_stamp: u64,
}

/// Process-wide, monotonically increasing across every field's session for
/// the life of the process (finding 4) — `Session::new` used to restart at 0
/// for every field, so a stale gen held from field A's session could collide
/// with a fresh gen field B's session was handing out at the same count.
/// Starts at 1: `gen == 0` stays the crate-wide "no session" sentinel
/// (`session_gen()`'s `unwrap_or(0)`, `checked_stamp()`'s fallback, and the
/// panel's `PANEL_EMPTY.gen = 0` in src/lib/scribe.ts all rely on it) — a
/// session that itself started at 0 would collide with that sentinel on its
/// very first render.
static NEXT_GEN: AtomicU64 = AtomicU64::new(1);

/// The next generation. EVERY site that invalidates a gen draws from here
/// rather than incrementing the session's own counter — a per-session `+= 1`
/// would let a heavily-edited field climb into the range a later field is
/// still walking up through, and a stale click carrying the old value would
/// then be accepted against the new field.
fn next_gen() -> u64 {
    NEXT_GEN.fetch_add(1, Ordering::SeqCst)
}

impl Session {
    fn new(hwnd: isize, field_id: u64, exe: String) -> Self {
        Session {
            gen: next_gen(),
            hwnd,
            field_id,
            exe,
            snapshot: String::new(),
            issues: Vec::new(),
            checked_stamp: 0,
        }
    }
}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);

#[derive(Clone)]
struct RewriteDraft {
    id: u64,
    field: uia::FieldInfo,
    original: String,
    rewritten: Option<String>,
    style: String,
}

#[derive(Clone)]
struct UndoEdit {
    id: u64,
    field: uia::FieldInfo,
    before: String,
    after: String,
}

#[derive(Default)]
struct Actions {
    preview: Option<RewriteDraft>,
    undo: Option<UndoEdit>,
    error: Option<String>,
}

// Only one previous edit, in memory; never save the user's text to settings.
static ACTIONS: Mutex<Actions> = Mutex::new(Actions { preview: None, undo: None, error: None });

fn complete_rewrite(actions: &mut Actions, id: u64, result: Result<String, String>) -> bool {
    let Some(draft) = actions.preview.as_mut().filter(|p| p.id == id) else { return false };
    match result {
        Ok(rewritten) if !rewritten.trim().is_empty() && rewritten.len() <= 100_000 => {
            draft.rewritten = Some(rewritten);
            actions.error = None;
        }
        result => {
            actions.error = Some(result.err().unwrap_or_else(|| "The rewrite was empty or too large. Try a shorter passage.".into()));
            actions.preview = None;
        }
    }
    true
}

/// Serialize every clipboard save→set→paste→restore sequence.
static CLIP_LOCK: Mutex<()> = Mutex::new(());

/// Serialize whole apply pipelines (select + paste + verify). Two concurrent
/// applies would paste over each other's selections.
static APPLY_LOCK: Mutex<()> = Mutex::new(());

/// Current session generation (0 when no field is being tracked yet).
pub fn session_gen() -> u64 {
    SESSION.lock().unwrap().as_ref().map(|s| s.gen).unwrap_or(0)
}

/// Bump the live generation, invalidating every gen a caller may be holding.
///
/// New API (not present upstream) — the tested seam for the staleness
/// mechanism `Session::gen` implements. The real mutation sites below
/// (`set_session`, `apply_issue`/`apply_all`, `dismiss_issue`) still bump
/// `gen` inline themselves exactly as upstream did; this is for a caller with
/// no session-shaped mutation to make, e.g. "the user started typing again,
/// invalidate whatever's in flight" for the field currently tracked. A no-op
/// (returns 0) when no session exists yet — there is nothing in flight to
/// invalidate for a field that isn't being tracked, and manufacturing a
/// placeholder session here would hand out a gen that collides with whatever
/// real session `set_session` creates for it next.
pub fn bump_session() -> u64 {
    let mut guard = SESSION.lock().unwrap();
    match guard.as_mut() {
        Some(s) => {
            s.gen = next_gen();
            s.gen
        }
        None => 0,
    }
}

/// Whether `g` is still the live generation — the check every stale panel
/// click or in-flight check result must pass before it's allowed to touch
/// text.
pub fn gen_is_current(g: u64) -> bool {
    g == session_gen()
}

/// The live session as the panel renders it: (gen, exe, snapshot, issues).
/// `None` when no field is being tracked. Clones rather than handing out a
/// guard on purpose — every caller emits a Tauri event with the result, and
/// emitting while holding SESSION is how this deadlocks.
pub fn session_view() -> Option<(u64, String, String, Vec<Issue>)> {
    let guard = SESSION.lock().unwrap();
    guard
        .as_ref()
        .map(|s| (s.gen, s.exe.clone(), s.snapshot.clone(), s.issues.clone()))
}

/// Forget the tracked field. Upstream reset the session whenever focus moved
/// to a different field (lib.rs ~1141); it has to go somewhere, because the
/// panel renders straight out of the session and `do_apply` restores the
/// session's window before editing — a stale one would show the previous app's
/// suggestions and yank focus back to it to apply them. The next check
/// dispatch installs a fresh session for the new field.
pub fn clear_session() {
    *SESSION.lock().unwrap() = None;
    let mut actions = ACTIONS.lock().unwrap();
    if actions.preview.is_none() { actions.error = None; }
}

/// The keyboard stamp a check dispatch has already consumed (0 when no session
/// exists — nothing has been checked, so any keystroke counts as new).
pub fn checked_stamp() -> u64 {
    SESSION.lock().unwrap().as_ref().map(|s| s.checked_stamp).unwrap_or(0)
}

/// Consume a typing stamp without checking: "I read the field for this pause
/// and there was nothing new to send." Keeps the live loop from re-reading the
/// same text on every tick of one pause. Deliberately does NOT bump `gen` —
/// nothing the panel rendered has changed.
pub fn mark_checked(stamp: u64) {
    if let Some(s) = SESSION.lock().unwrap().as_mut() {
        s.checked_stamp = stamp;
    }
}

/// Install (or refresh) the live session for a field, after a LanguageTool
/// check has completed for it. Reuses the session if it's for the same field
/// (bumping gen); otherwise starts a fresh one. Returns the new gen, or
/// `None` if the result was superseded and must be discarded.
///
/// Mirrors the session get-or-create + gen-bump half of cipherScribe's
/// `start_check` (lib.rs ~698-711) — the network-dispatch half (calling
/// `net::check` and emitting nib/panel UI events) belongs to Task 8's polling
/// loop, which has the `AppHandle` this module deliberately doesn't take.
///
/// `expect_gen` guards against exactly the race upstream's split dispatch/
/// install steps prevent: an in-flight check result landing after a NEWER
/// check (or a different field) already took over the session. Pass the gen
/// captured when this check was dispatched; if the live session has since
/// moved on (a newer install bumped `gen`, or `hwnd` changed), the live
/// state's comparison and this write happen under one lock acquisition so
/// the check-then-write can't race a concurrent caller, and the stale result
/// is discarded (`None`) instead of overwriting newer data. `None` for
/// `expect_gen` keeps the unconditional install used for a field's first
/// snapshot / a fresh dispatch.
pub fn set_session(
    expect_gen: Option<u64>,
    hwnd: isize,
    field_id: u64,
    exe: String,
    snapshot: String,
    issues: Vec<Issue>,
) -> Option<u64> {
    let mut guard = SESSION.lock().unwrap();
    if let Some(g) = expect_gen {
        let still_current =
            matches!(guard.as_ref(), Some(s) if s.gen == g && s.hwnd == hwnd && s.field_id == field_id);
        if !still_current {
            return None; // superseded by a newer dispatch/result — discard
        }
    }
    let sess = match guard.as_mut() {
        Some(s) if s.hwnd == hwnd && s.field_id == field_id => s,
        _ => {
            *guard = Some(Session::new(hwnd, field_id, exe));
            guard.as_mut().unwrap()
        }
    };
    sess.snapshot = snapshot;
    sess.issues = issues;
    sess.gen = next_gen();
    if expect_gen.is_none() {
        sess.checked_stamp = uia::last_type_stamp();
    }
    Some(sess.gen)
}

// --- Input simulation -------------------------------------------------------

fn clipboard_text() -> Option<String> {
    Clipboard::new().ok().and_then(|mut c| c.get_text().ok())
}

/// Release the modifier keys the user is still physically holding from the
/// hotkey, so our synthetic Ctrl+C/Ctrl+V isn't interpreted as Ctrl+Alt+key.
fn release_modifiers(enigo: &mut Enigo) {
    for k in [Key::Alt, Key::Control, Key::Shift, Key::Meta] {
        let _ = enigo.key(k, Direction::Release);
    }
}

fn paste(target: &uia::FieldInfo, expected: &str, stamp: u64, range: Option<(usize, usize)>) -> bool {
    if let Ok(mut enigo) = Enigo::new(&EnigoSettings::default()) {
        release_modifiers(&mut enigo);
        thread::sleep(Duration::from_millis(40));
        if uia::last_type_stamp() != stamp || !field_unchanged(target, expected) { return false; }
        // Prepare modifiers and clipboard first; select immediately before
        // Ctrl+V so intervening mouse/arrow movement cannot redirect the edit.
        if let Some((offset, length)) = range {
            let Some(span) = text::slice_u16(expected, offset, length) else { return false; };
            let context = (expected.matches(span).count() > 1).then(|| text::context_slice(expected, offset, length, 12));
            if !uia::select_focused_range(target, &text::unit_candidates(expected, offset, length, 12), &text::normalize_newlines(span), context.as_deref()) { return false; }
        } else {
            let _ = enigo.key(Key::Control, Direction::Press);
            let _ = enigo.key(Key::Unicode('a'), Direction::Click);
            let _ = enigo.key(Key::Control, Direction::Release);
        }
        let _ = enigo.key(Key::Control, Direction::Press);
        let _ = enigo.key(Key::Unicode('v'), Direction::Click);
        let _ = enigo.key(Key::Control, Direction::Release);
        return true;
    }
    false
}

/// Paste over the verified selection and restore prior clipboard text only
/// while it still holds our temporary value. The caller owns both input locks.
fn paste_over_selection(target: &uia::FieldInfo, snapshot: &str, replacement: &str, expected_field: &str, stamp: u64, range: Option<(usize, usize)>) -> bool {
    // The caller holds APPLY_LOCK then CLIP_LOCK, including range selection.
    // Leave non-text clipboard data untouched; ValuePattern can still apply.
    let Some(prior) = clipboard_text() else { return false; };
    let Ok(mut cb) = Clipboard::new() else { return false; };
    if cb.set_text(replacement).is_err() { return false; }
    thread::sleep(Duration::from_millis(30));
    let sent = paste(target, snapshot, stamp, range);
    let mut applied = false;
    if sent {
        for _ in 0..12 {
            thread::sleep(Duration::from_millis(50));
            if read_confirmed_edit(target, expected_field).is_some() { applied = true; break; }
        }
    }
    if clipboard_text().as_deref() == Some(replacement) { let _ = cb.set_text(prior); }
    applied
}

/// Marks a just-set clipboard so `copy_selection` can tell whether the target
/// app actually copied something, rather than trusting a clipboard that may
/// simply be stale from before the hotkey was pressed.
const SELECTION_SENTINEL: &str = "\u{0}__cipherscribe__\u{0}";

/// Copy the current selection and return it, restoring the prior clipboard
/// either way. Returns "" if nothing was actually copied (no selection, or the
/// app ate the keystroke) — callers must treat that as "nothing to act on",
/// never as an empty-but-real selection.
///
/// Ported from cipherScribe's `copy_selection` (upstream lib.rs 390-420); the
/// fallback both hotkey flows (Task 9) use when a field doesn't expose its
/// full value to UI Automation (e.g. a terminal), mirroring upstream's own
/// `trigger()`.
fn copy_selection() -> String {
    let _guard = CLIP_LOCK.lock().unwrap();
    let prior = clipboard_text();
    if prior.is_none() { return String::new(); } // Do not overwrite data we cannot restore.
    let Ok(mut cb) = Clipboard::new() else { return String::new(); };
    if cb.set_text(SELECTION_SENTINEL).is_err() { return String::new(); }
    if let Ok(mut enigo) = Enigo::new(&EnigoSettings::default()) {
        release_modifiers(&mut enigo);
        thread::sleep(Duration::from_millis(60));
        // Ctrl+Insert, not Ctrl+C: same copy everywhere, but in a terminal
        // with no selection it's a no-op instead of a SIGINT.
        let _ = enigo.key(Key::Control, Direction::Press);
        let _ = enigo.key(Key::Insert, Direction::Click);
        let _ = enigo.key(Key::Control, Direction::Release);
    }
    // Poll until the clipboard changes from the sentinel (copy latency varies).
    let mut copied = String::new();
    for _ in 0..24 {
        thread::sleep(Duration::from_millis(25));
        if let Some(t) = clipboard_text() {
            if t != SELECTION_SENTINEL && !t.trim().is_empty() {
                copied = t;
                break;
            }
        }
    }
    // Nothing was copied (no selection / copy blocked): restore + bail.
    if let (Ok(mut cb), Some(p)) = (Clipboard::new(), prior) {
        let current = clipboard_text();
        if current.as_deref() == Some(SELECTION_SENTINEL) || current.as_deref() == Some(copied.as_str()) {
            let _ = cb.set_text(p);
        }
    }
    copied
}

/// One in-place replacement in the focused field, whose current text must be
/// exactly `snapshot`. Ladder:
/// 1. TextPattern: select a VERIFIED range and paste over it (preserves the
///    app's undo stack, formatting, and caret locality).
/// 2. ValuePattern: swap the whole text for the spliced version.
/// 3. Select-all + paste the spliced text (last resort).
fn replace_in_field(target: &uia::FieldInfo, snapshot: &str, offset: usize, length: usize, replacement: &str) -> bool {
    let _clipboard = CLIP_LOCK.lock().unwrap();
    let stamp = uia::last_type_stamp();
    if !field_unchanged(target, snapshot) { return false; }
    let Some(spliced) = text::splice_u16(snapshot, offset, length, replacement) else {
        return false;
    };
    if paste_over_selection(target, snapshot, replacement, &spliced, stamp, Some((offset, length))) { return true; }
    // Rungs 2/3 rewrite the WHOLE field from `snapshot` — only valid while the
    // field still holds exactly that text (rung 1 failing can also mean the
    // user typed mid-flight; blindly swapping would wipe their keystrokes).
    if uia::last_type_stamp() != stamp || !field_unchanged(target, snapshot) {
        return false;
    }
    if uia::set_focused_text(target, snapshot, &spliced) {
        return true;
    }
    paste_over_selection(target, snapshot, &spliced, &spliced, stamp, None)
}

fn target_matches(target: &uia::FieldInfo, current: Option<&uia::FieldInfo>, value: Option<&str>, expected: &str) -> bool {
    target.hwnd != 0 && target.field_id != 0 && !target.terminal
        && current.is_some_and(|field| !field.terminal && field.hwnd == target.hwnd && field.field_id == target.field_id && field.pid == target.pid)
        && value == Some(expected)
}

fn field_unchanged(target: &uia::FieldInfo, expected: &str) -> bool {
    let field = uia::focused_editable_info();
    let value = uia::read_focused_text();
    target_matches(target, field.as_ref(), value.as_deref(), expected)
}

fn confirmed_edit(target: &uia::FieldInfo, current: Option<&uia::FieldInfo>, value: Option<&str>, expected: &str) -> Option<String> {
    let value = value?;
    target_matches(target, current, Some(&text::normalize_newlines(value)), &text::normalize_newlines(expected)).then(|| value.to_string())
}

fn read_confirmed_edit(target: &uia::FieldInfo, expected: &str) -> Option<String> {
    let field = uia::focused_editable_info();
    let value = uia::read_focused_text();
    confirmed_edit(target, field.as_ref(), value.as_deref(), expected)
}

// --- Apply engine ------------------------------------------------------

/// Apply one or more issues in place. `jobs` are (issue index, replacement)
/// pairs against the session's CURRENT issue list; the batch is applied
/// highest-offset-first so earlier offsets never shift underneath it.
///
/// Ported from cipherScribe's `do_apply` (lib.rs ~786-894). Upstream also
/// took an `AppHandle` to emit nib/panel UI events and to kick a ~900ms
/// reconciliation re-check after a successful batch (fixes can cascade, e.g.
/// agreement rules) — that wiring belongs to Task 6 (commands/events) and
/// Task 8 (the polling loop that owns re-checking); this leaves the session
/// in the state those callers need (cleared on a line-ending mismatch,
/// updated with the post-apply snapshot/issues otherwise) without emitting
/// anything itself.
fn do_apply(gen: u64, jobs: Vec<(usize, String)>) -> bool {
    // One apply at a time — a concurrent sibling would paste over the range
    // this one just selected. Re-validate gen AFTER acquiring, then bump it so
    // any queued duplicate click (same gen) becomes a stale no-op.
    let _apply = APPLY_LOCK.lock().unwrap();
    let Some(field) = uia::focused_editable_info() else { return false; };
    let (my_gen, mut snapshot, mut issues) = {
        let mut guard = SESSION.lock().unwrap();
        match guard.as_mut() {
            Some(s) if s.gen == gen && s.hwnd == field.hwnd && s.field_id == field.field_id => {
                // Whoever calls this MUST re-emit panel_data afterwards — this
                // bump makes the panel's cached gen stale, so without a fresh
                // emit every later click is a silent no-op and the panel looks
                // frozen. Contract is spelled out in src/lib/scribe.ts.
                s.gen = next_gen();
                (s.gen, s.snapshot.clone(), s.issues.clone())
            }
            _ => return false, // stale panel action or another field
        }
    };

    // The field must still hold exactly what we checked — otherwise offsets
    // are meaningless and we'd be guessing instead of re-checking.
    if !field_unchanged(&field, &snapshot) { return false; }
    let before = snapshot.clone();
    let mut changed = false;

    // Materialize the jobs (with the text each one expects at its offset) and
    // order them by descending offset.
    let mut ordered: Vec<(Issue, String, String)> = jobs
        .into_iter()
        .filter_map(|(idx, repl)| {
            let it = issues.get(idx).cloned()?;
            let word = text::slice_u16(&snapshot, it.offset, it.length)?.to_string();
            Some((it, repl, word))
        })
        .collect();
    ordered.sort_by(|a, b| b.0.offset.cmp(&a.0.offset));

    for (it, repl, word) in ordered {
        if !gen_is_current(my_gen) || !field_unchanged(&field, &snapshot) { break; }
        // A previous step in this batch may have rewritten this issue's span
        // (overlapping suggestions): the recorded offsets are then stale and
        // splicing there would corrupt text — skip.
        if text::slice_u16(&snapshot, it.offset, it.length) != Some(word.as_str()) {
            continue;
        }
        let Some(expect) = text::splice_u16(&snapshot, it.offset, it.length, &repl) else {
            continue;
        };
        if !replace_in_field(&field, &snapshot, it.offset, it.length, &repl) {
            break;
        }
        thread::sleep(Duration::from_millis(60));
        let Some(actual) = read_confirmed_edit(&field, &expect) else {
            // Never clear a newer session after an unconfirmed native edit.
            let mut session = SESSION.lock().unwrap();
            if session.as_ref().is_some_and(|s| s.gen == my_gen) { *session = None; }
            return changed;
        };
        let line_endings_changed = actual != expect;
        snapshot = actual;
        changed = true;
        // Undo covers every confirmed step, even if a later batch step fails.
        ACTIONS.lock().unwrap().undo = Some(UndoEdit { id: my_gen, field: field.clone(), before: before.clone(), after: snapshot.clone() });
        // Drop the applied issue + anything overlapping; shift the rest.
        let delta = text::utf16_len(&repl) as isize - it.length as isize;
        if let Some(pos) = issues
            .iter()
            .position(|x| x.offset == it.offset && x.length == it.length && x.message == it.message)
        {
            issues.remove(pos);
        }
        text::shift_offsets(&mut issues, it.offset, it.length, delta);
        if line_endings_changed { issues.clear(); }

        // Persist progress so a mid-batch failure doesn't lose applied fixes.
        let mut guard = SESSION.lock().unwrap();
        match guard.as_mut() {
            Some(s) if s.gen == my_gen && s.hwnd == field.hwnd && s.field_id == field.field_id => {
                s.snapshot = snapshot.clone();
                s.issues = issues.clone();
            }
            _ => return changed, // superseded mid-batch — its result wins
        }
        if line_endings_changed { break; } // Recheck before trusting offsets again.
    }
    changed
}

/// Apply a single suggestion. Ported from cipherScribe's `apply_issue`
/// (lib.rs ~896-899), minus the `thread::spawn` — this is now a plain
/// blocking call; the caller (a Task 6 tauri command) is responsible for
/// running it off the async runtime (e.g. `spawn_blocking`, matching how the
/// rest of this codebase offloads blocking work).
pub fn apply_issue(gen: u64, index: usize, replacement: String) -> bool {
    do_apply(gen, vec![(index, replacement)])
}

/// Apply every unambiguous correction (Grammarly's "Fix all"). Ported from
/// cipherScribe's `apply_all` (lib.rs ~902-920), same threading note as
/// `apply_issue`.
pub fn apply_all(gen: u64) -> bool {
    let jobs = {
        let guard = SESSION.lock().unwrap();
        match &*guard {
            Some(s) if s.gen == gen => s
                .issues
                .iter()
                .enumerate()
                .filter(|(_, it)| it.unambiguous())
                .map(|(i, it)| (i, it.replacements[0].clone()))
                .collect::<Vec<_>>(),
            _ => return false,
        }
    };
    do_apply(gen, jobs)
}

/// Drop one issue from the session without editing any text. Ported from
/// cipherScribe's `dismiss_issue` (lib.rs ~922-939), minus the UI event emit.
pub fn dismiss_issue(gen: u64, index: usize) {
    let mut guard = SESSION.lock().unwrap();
    if let Some(s) = guard.as_mut() {
        if s.gen == gen && index < s.issues.len() {
            s.issues.remove(index);
            // Same contract as do_apply: re-emit panel_data after this, or the
            // panel's cached gen is stale and every later click no-ops.
            s.gen = next_gen(); // a queued second click must not hit shifted indices
        }
    }
}

fn replace_verified(field: &uia::FieldInfo, before: &str, after: &str) -> Result<String, String> {
    if !field_unchanged(field, before) {
        return Err("The field changed. Focus the original unchanged text, or copy the rewrite instead.".into());
    }
    if before != after {
        let (offset, length, replacement) = text::changed_span(before, after);
        if !replace_in_field(field, before, offset, length, replacement) {
            return Err("Couldn't confirm the edit. Check the field before trying again.".into());
        }
    }
    let confirmed = read_confirmed_edit(field, after).ok_or_else(|| "Couldn't confirm the edit. Check the field before trying again.".to_string())?;
    let mut session = SESSION.lock().unwrap();
    if session.as_ref().is_none_or(|s| s.hwnd == field.hwnd && s.field_id == field.field_id) {
        let s = session.get_or_insert_with(|| Session::new(field.hwnd, field.field_id, field.exe.clone()));
        s.snapshot = confirmed.clone();
        s.issues.clear();
        s.gen = next_gen();
        s.checked_stamp = uia::last_type_stamp();
    }
    Ok(confirmed)
}

#[tauri::command]
pub fn scribe_action_state() -> serde_json::Value {
    let actions = ACTIONS.lock().unwrap();
    serde_json::json!({
        "preview": actions.preview.as_ref().map(|p| serde_json::json!({
            "id": p.id, "exe": p.field.exe, "original": p.original, "rewritten": p.rewritten, "style": p.style
        })),
        "canUndo": actions.undo.is_some(),
        "error": actions.error
    })
}

pub fn emit_action_state(app: &AppHandle) {
    use tauri::Emitter;
    let _ = app.emit("scribe_action_state", scribe_action_state());
}

#[tauri::command]
pub async fn scribe_cancel_rewrite(app: AppHandle, id: u64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _apply = APPLY_LOCK.lock().unwrap();
        let mut actions = ACTIONS.lock().unwrap();
        if !actions.preview.as_ref().is_some_and(|p| p.id == id) { return Err("This preview was replaced.".into()); }
        actions.preview = None;
        actions.error = None;
        Ok::<_, String>(())
    }).await.map_err(|e| e.to_string())??;
    emit_action_state(&app);
    Ok(())
}

#[tauri::command]
pub async fn scribe_copy_rewrite(id: u64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _clipboard = CLIP_LOCK.lock().unwrap();
        let text = ACTIONS.lock().unwrap().preview.as_ref().filter(|p| p.id == id).and_then(|p| p.rewritten.clone())
            .ok_or_else(|| "This preview is no longer ready. Generate another rewrite.".to_string())?;
        Clipboard::new().and_then(|mut cb| cb.set_text(text)).map_err(|e| e.to_string())
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn scribe_accept_rewrite(app: AppHandle, id: u64) -> Result<(), String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _apply = APPLY_LOCK.lock().unwrap();
        let draft = ACTIONS.lock().unwrap().preview.clone().filter(|p| p.id == id)
            .ok_or_else(|| "This preview was replaced. Review the current rewrite.".to_string())?;
        let after = draft.rewritten.as_ref().ok_or_else(|| "The rewrite is still loading.".to_string())?;
        let confirmed = replace_verified(&draft.field, &draft.original, after)?;
        let mut actions = ACTIONS.lock().unwrap();
        if after != &draft.original {
            actions.undo = Some(UndoEdit { id, field: draft.field, before: draft.original, after: confirmed });
        }
        if actions.preview.as_ref().is_some_and(|p| p.id == id) { actions.preview = None; }
        actions.error = None;
        Ok::<_, String>(())
    }).await.map_err(|e| e.to_string())?;
    emit_action_state(&app);
    live::emit_nib_state(&app, "idle", 0);
    live::emit_panel_data(&app);
    if result.is_ok() { live::schedule_recheck(&app); }
    result
}

#[tauri::command]
pub async fn scribe_undo(app: AppHandle) -> Result<(), String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _apply = APPLY_LOCK.lock().unwrap();
        let undo = ACTIONS.lock().unwrap().undo.clone().ok_or_else(|| "There is no Scribe edit to undo.".to_string())?;
        if !field_unchanged(&undo.field, &undo.after) {
            let mut actions = ACTIONS.lock().unwrap();
            if actions.undo.as_ref().is_some_and(|u| u.id == undo.id) { actions.undo = None; }
            return Err("Undo is unavailable because the field changed. Your later typing was kept.".into());
        }
        replace_verified(&undo.field, &undo.after, &undo.before)?;
        let mut actions = ACTIONS.lock().unwrap();
        if actions.undo.as_ref().is_some_and(|u| u.id == undo.id) { actions.undo = None; }
        actions.error = None;
        Ok::<_, String>(())
    }).await.map_err(|e| e.to_string())?;
    emit_action_state(&app);
    live::emit_nib_state(&app, "idle", 0);
    live::emit_panel_data(&app);
    if result.is_ok() { live::schedule_recheck(&app); }
    result
}

// --- Panel command surface -----------------------------------------------
//
// Thin `#[tauri::command]` wrappers over the three apply-engine fns above.
// `apply_issue`/`apply_all` run the full UI Automation + clipboard + synthetic
// keyboard sequence on the calling thread (seconds for a multi-issue
// `apply_all`), so they're dispatched via `spawn_blocking` rather than run
// inline on an async command body — the same pattern `commands.rs` uses for
// every blocking fn it exposes (e.g. `list_vault`, `vault_doctor`). All three
// return `Result<(), String>`: the panel doesn't distinguish "applied" from
// "refused as stale" from "session cleared" (nothing in this task's UI reads
// that distinction), only "the call itself failed" — a real command panic or
// join error, surfaced instead of silently swallowed.
//
// All three end in `live::emit_after_action`, because all three bump `gen` on
// success: without a fresh `panel_data` the panel's cached gen is stale and
// every later click is silently refused (see src/lib/scribe.ts).

#[tauri::command]
pub async fn scribe_apply_issue(
    app: AppHandle,
    gen: u64,
    index: usize,
    replacement: String,
) -> Result<(), String> {
    let changed = tauri::async_runtime::spawn_blocking(move || apply_issue(gen, index, replacement))
        .await
        .map_err(|e| e.to_string())?;
    live::emit_after_action(&app);
    emit_action_state(&app);
    if changed { live::schedule_recheck(&app); }
    Ok(())
}

#[tauri::command]
pub async fn scribe_apply_all(app: AppHandle, gen: u64) -> Result<(), String> {
    let changed = tauri::async_runtime::spawn_blocking(move || apply_all(gen))
        .await
        .map_err(|e| e.to_string())?;
    live::emit_after_action(&app);
    emit_action_state(&app);
    if changed { live::schedule_recheck(&app); }
    Ok(())
}

#[tauri::command]
pub async fn scribe_dismiss_issue(app: AppHandle, gen: u64, index: usize) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || dismiss_issue(gen, index))
        .await
        .map_err(|e| e.to_string())?;
    live::emit_after_action(&app);
    Ok(())
}

// --- Nib and suggestions-panel windows ----------------------------------

/// One glyph plus its border — `ScribeNib.tsx`'s button fills this whole
/// window, and it renders exactly one glyph in every state (the issue count
/// replaces the pen rather than sitting beside it) so this stays constant.
/// Keep it tight: the window is transparent but not click-through, so every
/// pixel of it eats clicks on the app underneath. The watcher docks beside
/// the field and hides it when no safe position fits.
const NIB_SIZE: (i32, i32) = (22, 22);
const PANEL_SIZE: (i32, i32) = (320, 220);

/// Get-or-create one of the two floating overlay windows (the status nib /
/// the suggestions panel). Both are built the same way cipherScribe's
/// `tauri.conf.json` declared them (decorations off, always-on-top,
/// non-resizable, transparent, no shadow, hidden and unfocused at creation),
/// ported here as builder calls instead — same get-or-create shape as
/// `search_window()` in lib.rs. `index.html` for both: Task 7 routes on the
/// window label.
///
/// Immediately after `build()`, the window is made non-activating
/// (WS_EX_NOACTIVATE) via `uia::set_noactivate`. This is the single most
/// important behaviour of these windows: without it, clicking the nib or
/// panel would steal focus from the text field being edited, and the apply
/// engine's "read the focused field" calls would read the wrong window.
fn overlay_window(app: &AppHandle, label: &str, (width, height): (i32, i32)) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window(label) {
        // A hidden overlay misses WM_DPICHANGED when display scaling changes and
        // keeps its old scale (3x after a 300% -> 100% switch). Rebuild it.
        let stale = matches!(
            (existing.scale_factor(), existing.current_monitor()),
            (Ok(s), Ok(Some(m))) if (s - m.scale_factor()).abs() > 0.01
        );
        if !stale {
            return Ok(existing);
        }
        let _ = existing.destroy();
        if app.get_webview_window(label).is_some() {
            return Err("Scribe overlay is rebuilding after a display scale change; try again".into());
        }
    }
    let win = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .inner_size(width as f64, height as f64)
        // Without an explicit minimum, Windows clamps to SM_CXMINTRACK (136x39),
        // turning the 22px nib into a click-eating box.
        .min_inner_size(width as f64, height as f64)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .transparent(true)
        .shadow(false)
        .visible(false)
        .focused(false)
        .build()
        .map_err(|e| e.to_string())?;
    // Close on failure: a window that got built but never received
    // WS_EX_NOACTIVATE would be handed straight back by the get-or-create
    // above on the next call, permanently activating and silently so.
    let hwnd = match window_hwnd(&win) {
        Ok(h) => h,
        Err(e) => {
            let _ = win.close();
            return Err(e);
        }
    };
    uia::set_noactivate(hwnd);
    // Creation already clamped the size before the minimum above applied.
    let _ = win.set_size(tauri::LogicalSize::new(width as f64, height as f64));
    Ok(win)
}

#[cfg(windows)]
fn window_hwnd(w: &WebviewWindow) -> Result<isize, String> {
    w.hwnd().map(|h| h.0 as isize).map_err(|e| e.to_string())
}

// ponytail: uia's own calls are already no-ops off Windows, but
// `WebviewWindow::hwnd()` itself is `#[cfg(windows)]` in Tauri — this stub is
// what lets `overlay_window` compile at all on non-Windows targets. The fake
// handle is inert everywhere it's passed, since every `uia::` fn ignores it
// off Windows.
#[cfg(not(windows))]
fn window_hwnd(_: &WebviewWindow) -> Result<isize, String> {
    Ok(0)
}

/// Show the nib at `(x, y)` (physical pixels), without activating it. The
/// caller (Task 8's field watcher) owns deciding where that is — this just
/// moves and shows.
///
/// Plain fn, not a `#[tauri::command]` (finding 6) — its only caller is
/// `live.rs`'s `watch()`, which calls it directly; there is no JS caller.
pub fn scribe_show_nib(app: AppHandle, x: i32, y: i32) -> Result<(), String> {
    let win = overlay_window(&app, "nib", NIB_SIZE)?;
    let hwnd = window_hwnd(&win)?;
    // `NIB_SIZE` went into `inner_size()` as LOGICAL pixels; `SetWindowPos`
    // wants PHYSICAL ones. `outer_size()` reports the window's actual
    // physical footprint, so reuse that instead of re-deriving it from
    // `NIB_SIZE` and a scale factor.
    let size = win.outer_size().map_err(|e| e.to_string())?;
    uia::move_no_activate(hwnd, x, y, size.width as i32, size.height as i32);
    uia::show_no_activate(hwnd);
    Ok(())
}

/// Place and show the panel, anchored to wherever the watcher last docked the
/// nib (or its default position, if the live watcher has never run), and push
/// the current session — `panel_data` is otherwise only emitted when a check
/// completes, so a panel opened between checks would render empty.
///
/// Shared by `scribe_toggle_panel`'s "currently hidden" branch and
/// `hotkey_check` (Ctrl+Alt+G), which must always show the panel rather than
/// toggle it closed on a second press.
fn show_panel(app: &AppHandle) -> Result<(), String> {
    let w = overlay_window(app, "panel", PANEL_SIZE)?;
    let hwnd = window_hwnd(&w)?;
    live::place_panel(app);
    // Data before show: the webview re-renders while still hidden, so a panel
    // reopened on a new field can't flash the previous one's rows.
    live::emit_panel_data(app);
    uia::show_no_activate(hwnd);
    Ok(())
}

/// Flip the suggestions panel between shown and hidden, without activating it
/// (so the field being corrected keeps focus and the apply flow can land).
#[tauri::command]
pub fn scribe_toggle_panel(app: AppHandle) -> Result<(), String> {
    let w = overlay_window(&app, "panel", PANEL_SIZE)?;
    let hwnd = window_hwnd(&w)?;
    if w.is_visible().unwrap_or(false) {
        uia::hide_window(hwnd);
        Ok(())
    } else {
        show_panel(&app)
    }
}

/// Hide the suggestions panel without destroying it.
#[tauri::command]
pub fn scribe_hide_panel(app: AppHandle) -> Result<(), String> {
    hide_overlay(&app, "panel")
}

/// Shared body of `scribe_hide_nib`/`scribe_hide_panel`: hide a window by
/// label if it's been created, without destroying it. A no-op if the window
/// was never shown yet.
fn hide_overlay(app: &AppHandle, label: &str) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(label) {
        uia::hide_window(window_hwnd(&w)?);
    }
    Ok(())
}

// --- Global hotkeys -------------------------------------------------------
//
// Ctrl+Alt+G (check) and Ctrl+Alt+R (rewrite) — the two shortcuts this fold-in
// adds to the five-shortcut namespace lib.rs now dispatches explicitly (see
// its `with_handler` closure). Both follow one settings toggle
// (`scribeHotkeys`), registered/unregistered together by `set_scribe_hotkeys`.

pub const CHECK_SHORTCUT: &str = "ctrl+alt+g";
pub const REWRITE_SHORTCUT: &str = "ctrl+alt+r";

/// Does this global-shortcut event belong to Ctrl+Alt+G (check)? Mirrors
/// `shot::is_shot_shortcut`.
pub fn is_check_shortcut(s: &tauri_plugin_global_shortcut::Shortcut) -> bool {
    CHECK_SHORTCUT
        .parse::<tauri_plugin_global_shortcut::Shortcut>()
        .map(|k| &k == s)
        .unwrap_or(false)
}

/// Does this global-shortcut event belong to Ctrl+Alt+R (rewrite)?
pub fn is_rewrite_shortcut(s: &tauri_plugin_global_shortcut::Shortcut) -> bool {
    REWRITE_SHORTCUT
        .parse::<tauri_plugin_global_shortcut::Shortcut>()
        .map(|k| &k == s)
        .unwrap_or(false)
}

/// Follow the settings toggle: (un)register both Ctrl+Alt+G and Ctrl+Alt+R.
/// Mirrors `shot::set_shot_hotkey` exactly, just over two keys instead of one
/// — each checks `is_registered` first, so a repeated call (or a call after
/// one of the two already failed to register elsewhere) stays idempotent.
///
/// Attempts BOTH keys unconditionally rather than bailing via `?` on the
/// first failure — otherwise a failed R leaves G claimed with no way for the
/// caller to know, since the returned `Err` only ever named the first
/// failure and the toggle would read as fully off/on either way.
#[tauri::command]
pub fn set_scribe_hotkeys(app: AppHandle, enabled: bool) -> Result<(), String> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    let gs = app.global_shortcut();
    let mut errors = Vec::new();
    for key in [CHECK_SHORTCUT, REWRITE_SHORTCUT] {
        let registered = gs.is_registered(key);
        let result = if enabled && !registered {
            gs.register(key)
        } else if !enabled && registered {
            gs.unregister(key)
        } else {
            Ok(())
        };
        if let Err(e) = result {
            errors.push(format!("{key}: {e}"));
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("; "))
    }
}

/// Field this hotkey should act on right now: the focused field's full text
/// (preferred, since it's what both `do_apply` and a rewrite need to splice
/// or replace) — except in a terminal, where UI Automation's "full text" IS
/// the rendered screen buffer, chrome and all (`FieldInfo::terminal`), so we
/// use the current selection there instead, same as the live watcher
/// (`live.rs`'s `watch`). `None` when there's nothing to act on — no focused
/// field, our own overlay somehow has focus, or the selection is also empty —
/// mirroring upstream's `trigger()`, which bails the same way.
fn hotkey_target() -> Option<(uia::FieldInfo, String)> {
    let _input = APPLY_LOCK.lock().unwrap();
    let stamp = uia::last_type_stamp();
    let i = uia::focused_editable_info()?;
    if i.pid == std::process::id() {
        return None; // our own nib/panel somehow has focus — nothing to act on
    }
    let text = if i.terminal {
        copy_selection()
    } else {
        uia::read_focused_text().filter(|t| !t.trim().is_empty()).unwrap_or_else(copy_selection)
    };
    if text.trim().is_empty() {
        return None;
    }
    let current = uia::focused_editable_info()?;
    if current.hwnd != i.hwnd || current.field_id != i.field_id || current.pid != i.pid
        || uia::last_type_stamp() != stamp { return None; }
    Some((i, text))
}

/// Ctrl+Alt+G: force an on-demand check of the focused field right now,
/// bypassing the live loop's debounce, and show the panel with the result.
/// Works whether or not the live nib (`scribeNib`) is even on — endpoint/
/// token/language come from `live::network_config()`, which `ScribeRunner` in
/// App.tsx keeps current regardless of that toggle.
///
/// The whole body runs off the main thread: `tauri-plugin-global-shortcut`
/// invokes this handler synchronously from the message-only window's wndproc
/// on Windows, while holding the plugin's shortcut mutex — `hotkey_target()`'s
/// clipboard/UIA round trip (worst case: 60ms select-all wait plus 24×25ms of
/// clipboard polling) would otherwise freeze the whole app and every other
/// hotkey/`set_*_hotkey` call for that long. Mirrors upstream's `trigger()`
/// (cipherScribe desktop/src-tauri/src/lib.rs ~630), which makes
/// `thread::spawn` its first statement for the same reason.
pub fn hotkey_check(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        let Some((i, text)) = hotkey_target() else { return };
        // Explicit user intent skips the live loop's 3-char floor and debounce,
        // but not its size ceiling — a multi-megabyte buffer still shouldn't
        // go over the wire whole.
        if text.len() > live::MAX_CHECK_BYTES {
            eprintln!(
                "scribe: field is {} bytes, over the {} byte check ceiling",
                text.len(),
                live::MAX_CHECK_BYTES
            );
            live::emit_nib_state(&app, "error", 0);
            return;
        }
        let cfg = live::network_config();
        live::dispatch_check(&app, &cfg, &i, text);
        // Best-effort: a placement/window failure here shouldn't be a panic, and
        // there's nothing more actionable to do with it than log it.
        if let Err(e) = show_panel(&app) {
            eprintln!("scribe: couldn't show the panel for Ctrl+Alt+G: {e}");
        }
    });
}

/// The rewrite styles the endpoint accepts, as wire values. The UI labels
/// ("L33t", "Improve prompt") are the frontend's business — these lowercase
/// codes are the contract, mirrored in `REWRITE_STYLES` in src/lib/scribe.ts
/// and keyed by the proxy's `STYLES` map. That map falls back to
/// `formal` for anything it doesn't know, so a value accepted here but missing
/// there produces a wrong rewrite with no error — hence the guard in
/// `scribe_rewrite`.
pub const REWRITE_STYLES: [&str; 6] =
    ["formal", "casual", "concise", "expand", "leet", "prompt"];

/// Capture the field, then generate a preview. Only explicit Apply mutates it.
///
/// `style` of `None` uses the user's configured default (`scribeRewriteStyle`
/// in Settings, plumbed through `LiveConfig.style` — see
/// `live::network_config()`); `Some` is the panel's per-invocation picker.
/// Shared by Ctrl+Alt+R, the tray entry, and the panel so the three cannot
/// drift apart.
///
/// The whole body runs off the main thread — same reasoning as `hotkey_check`
/// above: `hotkey_target()`'s blocking capture must not run inline in the
/// global-shortcut callback (and, from the panel, must not block a Tauri
/// runtime worker).
fn rewrite_with(app: &AppHandle, style: Option<String>) {
    let app = app.clone();
    thread::spawn(move || {
        let Some((i, text)) = hotkey_target() else { return };
        if text.len() > live::MAX_CHECK_BYTES {
            {
                let mut actions = ACTIONS.lock().unwrap();
                actions.preview = None;
                actions.error = Some("This field is too long to rewrite. Use a smaller field or passage.".into());
            }
            let _ = show_panel(&app);
            emit_action_state(&app);
            return;
        }
        let cfg = live::network_config();
        let token = crate::secrets::resolve_secrets(&cfg.token);
        // `LiveConfig`'s const-initialized default is `style: String::new()`
        // while the settings default is "formal", so an empty value here means
        // "nothing pushed yet", not "the user chose blank".
        let style = style
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| cfg.style.clone());
        let style = if REWRITE_STYLES.contains(&style.as_str()) { style } else { "formal".into() };
        let id = next_gen();
        {
            let mut actions = ACTIONS.lock().unwrap();
            actions.preview = Some(RewriteDraft { id, field: i, original: text.clone(), rewritten: None, style: style.clone() });
            actions.error = None;
        }
        if let Err(e) = show_panel(&app) { eprintln!("scribe: couldn't show rewrite preview: {e}"); }
        emit_action_state(&app);
        let result = net::rewrite(&text, &style, &cfg.endpoint, &token);
        let current_field = uia::focused_editable_info();
        let changed = {
            let mut actions = ACTIONS.lock().unwrap();
            let same_field = actions.preview.as_ref().is_some_and(|p| current_field.as_ref().is_some_and(|f|
                f.hwnd == p.field.hwnd && f.field_id == p.field.field_id && f.pid == p.field.pid));
            let changed = complete_rewrite(&mut actions, id, result);
            if changed && !same_field { actions.error = None; }
            changed
        };
        if changed { emit_action_state(&app); }
    });
}

/// Ctrl+Alt+R and the tray's "Rewrite text": rewrite in the configured style.
pub fn hotkey_rewrite(app: &AppHandle) {
    rewrite_with(app, None);
}

/// The panel's style picker. Returns as soon as the work is handed to a
/// thread — progress and failure reach the panel through `nib_state` /
/// `panel_data` exactly as they do for the hotkey, which is what keeps this
/// visible with `scribeNib` off.
#[tauri::command]
pub fn scribe_rewrite(app: AppHandle, style: String) -> Result<(), String> {
    // Trust boundary: this string goes straight onto the wire. The UI only
    // ever sends one of these, so anything else is a bug worth failing loudly
    // rather than forwarding to the endpoint.
    if !REWRITE_STYLES.contains(&style.as_str()) {
        return Err(format!("unknown rewrite style {style:?}"));
    }
    rewrite_with(&app, Some(style));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Both tests mutate the process-global `SESSION`; serialize them so one
    /// running under cargo's parallel harness can't stomp the other's state.
    static TEST_LOCK: Mutex<()> = Mutex::new(());

    /// `scribe_rewrite` rejects anything outside this set, and `rewrite_with`
    /// falls back to "formal" — so a list that drifted from the endpoint's
    /// contract would reject the UI's own values, or send a UI label as one.
    #[test]
    fn rewrite_styles_are_wire_values_not_labels() {
        assert!(
            REWRITE_STYLES.iter().all(|s| s.chars().all(|c| c.is_ascii_lowercase())),
            "labels like \"L33t\" must never reach the wire: {REWRITE_STYLES:?}"
        );
        assert!(
            REWRITE_STYLES.contains(&"formal"),
            "rewrite_with's fallback must itself be an accepted style"
        );
    }

    fn issue(offset: usize) -> Issue {
        Issue {
            offset,
            length: 3,
            message: "test".into(),
            replacements: vec!["fix".into()],
            kind: "grammar".into(),
            rule_id: "TEST_RULE".into(),
        }
    }

    fn field(hwnd: isize, field_id: u64) -> uia::FieldInfo {
        uia::FieldInfo { rect: (0, 0, 100, 30), hwnd, field_id, pid: 1, exe: "test.exe".into(), terminal: false }
    }

    #[test]
    fn old_rewrite_responses_cannot_replace_a_newer_preview() {
        let mut actions = Actions {
            preview: Some(RewriteDraft { id: 2, field: field(10, 20), original: "original".into(), rewritten: None, style: "concise".into() }),
            ..Default::default()
        };
        assert!(!complete_rewrite(&mut actions, 1, Ok("old result".into())));
        assert!(actions.preview.as_ref().unwrap().rewritten.is_none());
        assert!(complete_rewrite(&mut actions, 2, Ok("new result".into())));
        assert_eq!(actions.preview.as_ref().unwrap().rewritten.as_deref(), Some("new result"));
        actions.preview = None;
        assert!(!complete_rewrite(&mut actions, 2, Err("cancelled request".into())));
        assert!(actions.error.is_none());
    }

    #[test]
    fn edits_require_the_same_known_field_and_unchanged_text() {
        let target = field(10, 20);
        assert!(target_matches(&target, Some(&target), Some("draft"), "draft"));
        assert!(!target_matches(&target, Some(&field(10, 21)), Some("draft"), "draft"));
        assert!(!target_matches(&target, Some(&field(11, 20)), Some("draft"), "draft"));
        assert!(!target_matches(&target, Some(&target), Some("draft typed later"), "draft"));
        assert!(!target_matches(&field(10, 0), Some(&field(10, 0)), Some("draft"), "draft"));
        let mut terminal = target.clone();
        terminal.terminal = true;
        assert!(!target_matches(&terminal, Some(&terminal), Some("draft"), "draft"));
        assert!(!target_matches(&target, None, Some("draft"), "draft"));
    }

    #[test]
    fn confirmed_edits_keep_native_line_endings_for_safe_undo() {
        let target = field(10, 20);
        assert_eq!(confirmed_edit(&target, Some(&target), Some("one\r\ntwo"), "one\ntwo").as_deref(), Some("one\r\ntwo"));
        assert!(confirmed_edit(&target, Some(&target), Some("one\r\ntwo typed later"), "one\ntwo").is_none());
        assert!(confirmed_edit(&target, Some(&field(10, 21)), Some("one\r\ntwo"), "one\ntwo").is_none());
    }

    /// The whole point of the generation counter: a click on a panel row that
    /// was rendered before the user kept typing must not edit the new text.
    #[test]
    fn stale_generations_are_refused() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        // bump_session is a no-op with no session installed (finding 4) — a
        // real one has to exist first for this to prove anything.
        set_session(None, 1, 1, "notepad.exe".into(), "hello".into(), vec![]);
        let g0 = session_gen();
        bump_session();
        assert_ne!(session_gen(), g0, "mutating the session must bump gen");
        assert!(!gen_is_current(g0), "the old generation must go stale");
        assert!(gen_is_current(session_gen()));
    }

    /// The guard the gen counter exists for: a stale gen passed to
    /// `dismiss_issue` must be refused outright, only the current gen may
    /// mutate the session.
    #[test]
    fn dismiss_issue_rejects_stale_gen() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let gen = set_session(
            None,
            2,
            2,
            "notepad.exe".into(),
            "hello world".into(),
            vec![issue(0), issue(6)],
        )
        .expect("unconditional install always succeeds");
        let stale = gen - 1;

        dismiss_issue(stale, 0);
        // Bind before asserting: a guard held inside assert_eq!'s scrutinee
        // outlives the panic and poisons SESSION for the sibling test.
        let stale_len = SESSION.lock().unwrap().as_ref().unwrap().issues.len();
        assert_eq!(stale_len, 2, "a stale gen must not touch the session");

        dismiss_issue(gen, 0);
        let (issues_len, new_gen) = {
            let guard = SESSION.lock().unwrap();
            let s = guard.as_ref().unwrap();
            (s.issues.len(), s.gen)
        };
        assert_eq!(issues_len, 1, "the current gen must remove the issue");
        // Not gen + 1: gens are drawn from a process-global counter, so the
        // guarantee is that it moved forward, not by how much.
        assert!(new_gen > gen, "a successful dismiss bumps gen");
    }
    // check_and_rewrite_shortcuts_are_parseable removed: subsumed by
    // `lib.rs`'s `hotkey_predicates_are_mutually_exclusive`, which parses both
    // constants and asserts single-predicate matching across all five
    // shortcuts (including these two).
}
