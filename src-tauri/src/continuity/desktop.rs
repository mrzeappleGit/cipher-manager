//! Main-webview boundary. Only the writer publishes a snapshot. A slow scan
//! never holds the writer lock or prevents an in-flight pause from committing.
use super::{
    checkpoint::Checkpoint,
    drafts, export, grants,
    knowledge::{Hit, Scope},
    rank::{rank_with_deck, Recommendation},
    schedule::Clock,
    sources::{self, Agenda, Collector, ContextInput, RevisionCache, SOURCES},
    store::{self, Store},
    summary, Batch, Change, Control, Error, Result,
};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::PathBuf, sync::Mutex};
use tauri::{Manager, WebviewWindow};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    can_inspect: Option<bool>,
    can_import: bool,
    needs_review: bool,
    review_linked_files: bool,
    status: String,
    last_at: Option<i64>,
}

#[derive(Serialize)]
struct Root {
    id: String,
    path: PathBuf,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    generation: u64,
    policy_revision: u64,
    paused: bool,
    local_summaries: bool,
    retention_days: u16,
    exclusions: Vec<String>,
    roots: Vec<Root>,
    project_links: std::collections::BTreeSet<[String; 2]>,
    dependencies: std::collections::BTreeSet<[String; 2]>,
    graph_tasks: Vec<super::graph::Task>,
    hidden_today: BTreeMap<String, i64>,
    dismissed_memories: std::collections::BTreeSet<String>,
    ai_links: bool,
    match_key: Option<String>,
    hidden_matches: std::collections::BTreeSet<[String; 2]>,
    grants: Vec<grants::Grant>,
    away: Vec<drafts::Receipt>,
    grant_sources: BTreeMap<String, std::collections::BTreeSet<String>>,
    meetings: Vec<grants::Meeting>,
    knowledge_projects: Vec<String>,
    has_global_knowledge: bool,
    links: Vec<DocumentLink>,
    domains: BTreeMap<String, String>,
    extension_path: Option<PathBuf>,
    note_review: Option<super::notes::Review>,
    sources: BTreeMap<&'static str, Source>,
    checkpoints: Vec<Checkpoint>,
    unassigned: Vec<Checkpoint>,
    recommendation: Recommendation,
    refreshed_for: Option<&'static str>,
}

#[derive(Deserialize)]
pub(crate) struct Refresh {
    generation: u64,
    input: ContextInput,
    remember: bool,
}

#[derive(Default)]
pub(crate) struct Desktop {
    writer: Mutex<Option<Writer>>,
    reader: Mutex<Option<Store>>,
    timer_started: Mutex<bool>,
}

struct Writer {
    export: export::Pending,
    note_review: Option<super::notes::Review>,
    store: Store,
    live: Live,
}

#[derive(Default)]
struct Live {
    // A foreground-only refresh cannot certify persisted statuses after restart.
    full_revision: Option<u64>,
    browser: super::browser::Bridge,
    watch: super::foreground::Watch,
    revision: Option<u64>,
    agenda: Agenda,
    cache: RevisionCache,
    idle: bool,
    // User messages use verified working directories. Foreground focus
    // arrives only after a separate uninterrupted observation interval.
    focus: Option<String>,
    last_user_at: i64,
    candidate: Option<(String, i64)>,
}

impl Live {
    fn sustained_switch(&mut self, now: i64, latest: Option<(String, i64)>) -> bool {
        if let Some((id, at)) = latest {
            if at > self.last_user_at {
                self.last_user_at = at;
                if self.focus.is_none() || self.focus.as_ref() == Some(&id) {
                    self.focus = Some(id);
                    self.candidate = None;
                } else if self
                    .candidate
                    .as_ref()
                    .is_none_or(|(pending, _)| pending != &id)
                {
                    self.candidate = Some((id.clone(), now));
                }
            }
        }
        if self
            .candidate
            .as_ref()
            .is_some_and(|(_, since)| now - since >= 30_000)
        {
            self.focus = self.candidate.take().map(|(id, _)| id);
            return true;
        }
        false
    }
}

struct Pending {
    browser: super::browser::Bridge,
    watch: super::foreground::Watch,
    foreground_only: bool,
    generation: u64,
    batch: Batch,
    agenda: Agenda,
    cache: RevisionCache,
}

impl Writer {
    fn snapshot(&mut self, now: i64, refreshed_for: Option<&'static str>) -> Result<Snapshot> {
        let p = self.store.policy(now)?;
        self.export.expire(p.revision, now);
        if self
            .note_review
            .as_ref()
            .is_some_and(|r| r.revision != p.revision || !p.enabled(&r.source))
        {
            self.note_review = None;
        }
        let current = self.live.revision == Some(p.revision);
        if !current {
            self.live = Live::default();
        }
        let mut statuses = self.store.db.prepare(
            "SELECT (SELECT status FROM statuses WHERE source=?1),
                    (SELECT cursor FROM cursors WHERE source=?1)",
        )?;
        let mut sources = BTreeMap::new();
        for name in SOURCES {
            let state = p.sources.get(name);
            let enabled = state.is_some_and(|s| s.enabled());
            let (status, last_at): (Option<String>, Option<i64>) =
                statuses.query_row([name], |r| Ok((r.get(0)?, r.get(1)?)))?;
            let status = if !enabled {
                "off"
            } else if p.paused {
                "paused"
            } else if !current
                || !p.enabled(name)
                || (!matches!(name, "foreground" | "browser")
                    && self.live.full_revision != Some(p.revision))
                || (status.as_deref() == Some("fresh")
                    && last_at.is_none_or(|at| !(0..=600_000).contains(&now.saturating_sub(at))))
            {
                "stale"
            } else {
                status.as_deref().unwrap_or("stale")
            };
            sources.insert(
                name,
                Source {
                    enabled,
                    can_inspect: super::vision::app(name)
                        .map(|app| !p.paused && p.visual_link(app)),
                    status: status.into(),
                    last_at,
                    needs_review: state.is_some_and(|s| s.needs_review),
                    review_linked_files: p.requires_note_review(name),
                    can_import: state.is_none() && !p.paused && p.can_backfill(name),
                },
            );
        }
        self.live.agenda.items.retain(|item| {
            sources
                .get(item.source.as_str())
                .is_some_and(|s| s.status == "fresh")
                && (0..=600_000).contains(&now.saturating_sub(item.fetched_at))
        });
        let (checkpoints, unassigned): (Vec<_>, _) = self
            .store
            .checkpoints()?
            .into_iter()
            .partition(|c| c.project_id.is_some());
        let recommendation =
            rank_with_deck(&checkpoints, &self.live.agenda, now, &p.deck_deferrals);
        let mut grant_sources = BTreeMap::<_, std::collections::BTreeSet<_>>::new();
        if self.store.device.is_some() {
            for c in &checkpoints {
                if let Some(id) = &c.project_id {
                    grant_sources.entry(id.clone()).or_default().extend(
                        c.grant_sources()
                            .into_iter()
                            .filter(|s| s != "calendar" && p.enabled(s)),
                    );
                }
            }
        }
        let match_key = super::matching::input(&p, &checkpoints, now)?.map(|i| i.key);
        Ok(Snapshot {
            dependencies: p.dependencies.clone(),
            graph_tasks: super::graph::tasks(&p, &self.live.agenda, now),
            hidden_today: p.hidden_today,
            dismissed_memories: p.dismissed_memories,
            ai_links: p.ai_links,
            match_key,
            hidden_matches: p.hidden_matches.clone(),
            grants: self.store.grants()?,
            away: self.store.away()?,
            grant_sources,
            meetings: grants::meetings(&self.live.agenda, now),
            generation: p.generation,
            knowledge_projects: self.store.knowledge_projects()?,
            has_global_knowledge: self
                .store
                .db
                .prepare("SELECT 1 FROM knowledge WHERE project IS NULL AND superseded=0")?
                .exists([])?,
            policy_revision: p.revision,
            note_review: self.note_review.clone(),
            paused: p.paused,
            local_summaries: p.local_summaries,
            project_links: p.project_links,
            retention_days: p.retention_days,
            exclusions: p.exclusions.into_iter().collect(),
            domains: p.domains,
            extension_path: super::browser::extension_path(),
            links: p
                .links
                .into_iter()
                .map(|l| DocumentLink {
                    id: l.id,
                    path: l.path,
                    source: l.source,
                    project: l.project,
                })
                .collect(),
            roots: p
                .roots
                .into_iter()
                .map(|path| Root {
                    id: sources::project(&path),
                    path,
                })
                .collect(),
            sources,
            checkpoints,
            unassigned,
            recommendation,
            refreshed_for,
        })
    }
}

#[derive(Serialize)]
struct DocumentLink {
    id: String,
    source: String,
    path: PathBuf,
    project: String,
}

impl Desktop {
    fn with_writer<T>(&self, op: impl FnOnce(&mut Writer) -> Result<T>) -> Result<T> {
        let mut guard = self.writer.lock().map_err(|_| Error::Unavailable)?;
        if guard.is_none() {
            let mut store = Store::open(&store::private_root()?)?;
            store.reconcile_claims()?;
            *guard = Some(Writer {
                export: export::Pending::default(),
                note_review: None,
                store,
                live: Live::default(),
            });
        }
        op(guard.as_mut().ok_or(Error::Unavailable)?)
    }

    // Release the desktop lock during composition. Controls can cancel the
    // persistent claim while the in-memory result is being prepared.
    pub(super) fn prepare(
        &self,
        request: grants::DraftRequest,
        at: i64,
    ) -> Result<drafts::Receipt> {
        let claim = self.with_writer(|w| {
            w.store
                .claim(request, w.live.full_revision, &w.live.agenda, at)
        })?;
        match claim {
            drafts::Claim::Existing(receipt) => Ok(receipt),
            drafts::Claim::New(work) => {
                let composed = work.compose();
                self.with_writer(|w| {
                    w.store
                        .finish(composed, w.live.full_revision, &w.live.agenda, at)
                })
            }
        }
    }

    fn tick(&self, clock: &mut Clock, at: i64) -> Result<()> {
        let requests = self.with_writer(|w| clock.tick(&mut w.store, at))?;
        if requests.is_empty() {
            return Ok(());
        }
        for request in requests {
            if let Err(error) = self.prepare(request.clone(), at) {
                let reason = match error {
                    Error::InvalidControl => "permission",
                    Error::Conflict => "inputs",
                    Error::Unavailable => "unavailable",
                };
                self.with_writer(|w| clock.failed(&mut w.store, request, at, reason))?;
            }
        }
        self.with_writer(|w| clock.advance(&w.store, at))
    }

    // First main-window read follows settings hydration. The worker owns
    // only the app handle, so hiding or remounting the window has no effect.
    fn start_timer(&self, app: tauri::AppHandle) -> Result<()> {
        let mut started = self.timer_started.lock().map_err(|_| Error::Unavailable)?;
        if !*started {
            let mut clock = Clock::default();
            self.tick(&mut clock, now())?; // opens writer and reconciles first
            std::thread::Builder::new()
                .name("continuity".into())
                .spawn(move || loop {
                    std::thread::sleep(std::time::Duration::from_secs(30));
                    let _ = app.state::<Desktop>().tick(&mut clock, now());
                })
                .map_err(|_| Error::Unavailable)?;
            *started = true;
        }
        Ok(())
    }

    fn read(&self, now: i64) -> Result<Snapshot> {
        self.with_writer(|w| {
            // Enforce retention even on startup with all sources disabled.
            let tx = w.store.db.transaction()?;
            super::policy::Policy::read(&tx, now)?.expire(&tx)?;
            tx.commit()?;
            w.snapshot(now, None)
        })
    }

    fn control(&self, mut control: Control, now: i64) -> Result<Snapshot> {
        if let Change::DismissReceipt { id } = &control.change {
            return self.with_writer(|w| {
                w.store.dismiss_receipt(id)?;
                w.snapshot(now, None)
            });
        }
        if let Change::RevokeGrant { id } = &control.change {
            return self.with_writer(|w| {
                w.store.revoke(id)?;
                w.snapshot(now, None)
            });
        }
        if let Change::PreviewNotes { source } = &control.change {
            let policy = self.with_writer(|w| w.store.policy(now))?;
            if policy.generation != control.generation {
                return Err(Error::Conflict);
            }
            let review = super::notes::review(&policy, source)?;
            return self.with_writer(|w| {
                if w.store.policy(now)?.revision != review.revision {
                    return Err(Error::Conflict);
                }
                w.note_review = Some(review);
                w.snapshot(now, None)
            });
        }
        if let Change::Source { source, .. } = &control.change {
            if !SOURCES.contains(&source.as_str()) {
                return Err(Error::InvalidControl);
            }
        }
        self.with_writer(|w| {
            match &control.change {
                // Stopping is independent of intervening writes. Resume still
                // requires the exact generation shown to the user.
                Change::Pause { paused: true } => {
                    let policy = w.store.policy(now)?;
                    if policy.paused {
                        return w.snapshot(now, None);
                    }
                    control.generation = policy.generation;
                }
                Change::BrowserHost {
                    install,
                    acting_mode,
                } => {
                    let policy = w.store.policy(now)?;
                    if policy.generation != control.generation {
                        return Err(Error::Conflict);
                    }
                    if !acting_mode || policy.sources.get("browser").is_some_and(|s| s.enabled()) {
                        return Err(Error::InvalidControl);
                    }
                    crate::commands::require_acting_mode().map_err(|_| Error::InvalidControl)?;
                    super::browser::register(*install)?;
                    return w.snapshot(now, None);
                }
                Change::CancelNotes => {
                    w.note_review = None;
                    return w.snapshot(now, None);
                }
                Change::ConfirmNotes { source, token } => {
                    let revision = w.store.policy(now)?.revision;
                    control.change = w
                        .note_review
                        .take()
                        .ok_or(Error::Conflict)?
                        .confirm(source, token, revision)?;
                }
                _ => {}
            }
            let view_edit = control.change.is_view_edit();
            w.store.apply_control(control, now)?;
            if !view_edit {
                w.live = Live::default();
            }
            w.snapshot(now, None)
        })
    }

    fn collect(&self, generation: u64, input: ContextInput, now: i64) -> Result<Pending> {
        let mut reader = self.reader.lock().map_err(|_| Error::Unavailable)?;
        let foreground_only = input.foreground_only;
        let (roots, revision, mut cache, watch, browser) = self.with_writer(|w| {
            let policy = w.store.policy(now)?;
            if policy.generation != generation || !SOURCES.iter().any(|s| policy.enabled(s)) {
                return Err(Error::Conflict);
            }
            Ok((
                policy.roots,
                policy.revision,
                std::mem::take(&mut w.live.cache),
                std::mem::take(&mut w.live.watch),
                std::mem::take(&mut w.live.browser),
            ))
        })?;
        if reader.is_none() {
            *reader = Some(Store::open(&store::private_root()?)?);
        }
        let store = reader.as_ref().ok_or(Error::Unavailable)?;
        let mut collector = Collector::new(store, &roots, &mut cache);
        collector.watch = watch;
        collector.browser = browser;
        let batch = collector.collect(input, now)?;
        if batch.expected_policy_revision != revision {
            return Err(Error::Conflict);
        }
        let agenda = collector.agenda;
        Ok(Pending {
            browser: collector.browser,
            watch: collector.watch,
            foreground_only,
            generation,
            batch,
            agenda,
            cache,
        })
    }

    fn commit(
        &self,
        pending: Pending,
        remember: bool,
        inactive_ms: Option<i64>,
    ) -> Result<Snapshot> {
        self.with_writer(|w| {
            let Pending {
                browser,
                watch,
                foreground_only,
                generation,
                batch,
                agenda,
                cache,
            } = pending;
            let now = batch.collected_at;
            if w.store.policy(now)?.generation != generation {
                return Err(Error::Conflict);
            }
            let latest = batch
                .events
                .iter()
                .filter(|e| e.kind == "user")
                .filter_map(|e| Some((e.project_hints.first()?.clone(), e.at)))
                .max_by_key(|(_, at)| *at);
            let revision = batch.expected_policy_revision;
            let focus = batch
                .events
                .iter()
                .find(|e| e.kind == "focus")
                .and_then(|e| e.project_hints.first().cloned());
            let changed = !batch.events.is_empty();
            // Browser and visual hints have no file cache or replayable backlog.
            let complete = batch.statuses.iter().all(|(source, s)| {
                source == "browser" || super::vision::app(source).is_some() || s == "fresh"
            });
            w.store.commit_batch(batch)?;
            w.live.revision = Some(revision);
            w.live.cache = if complete {
                cache
            } else {
                RevisionCache::default()
            };
            w.live.watch = watch;
            w.live.browser = browser;
            if !foreground_only {
                w.live.full_revision = Some(revision);
                w.live.agenda = agenda;
            }
            let idle = inactive_ms.is_some_and(|elapsed| elapsed >= 300_000);
            let became_idle = idle && !w.live.idle;
            w.live.idle = idle;
            let switched = if let Some(id) = focus {
                // The foreground adapter has already required 30 continuous seconds.
                w.live.focus = Some(id);
                w.live.last_user_at = now;
                w.live.candidate = None;
                true
            } else {
                w.live.sustained_switch(now, latest)
            };
            // Each poll already reduces new evidence and re-ranks. Coalesce a
            // coincident checkpoint boundary without duplicating revisions.
            let reason = if remember {
                Some("remember")
            } else if became_idle {
                Some("idle")
            } else if switched {
                Some("switch")
            } else if changed {
                Some("change")
            } else {
                None
            };
            w.snapshot(now, reason)
        })
    }

    fn refresh(
        &self,
        generation: u64,
        input: ContextInput,
        remember: bool,
        now: i64,
        inactivity: impl FnOnce() -> Option<i64>,
    ) -> Result<Snapshot> {
        let result = self
            .collect(generation, input, now)
            .and_then(|pending| self.commit(pending, remember, inactivity()));
        if matches!(result, Err(Error::Unavailable)) {
            self.with_writer(|w| {
                w.live = Live::default();
                Ok(())
            })?;
        }
        result
    }
}

#[cfg(windows)]
fn inactivity() -> Option<i64> {
    use windows::Win32::{
        System::SystemInformation::GetTickCount,
        UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
    };
    let mut info = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    // SAFETY: Win32 writes a single initialized LASTINPUTINFO. Both clocks
    // are DWORD uptime counters and wrap together. No input data is read.
    unsafe {
        GetLastInputInfo(&mut info)
            .as_bool()
            .then(|| i64::from(GetTickCount().wrapping_sub(info.dwTime)))
    }
}
#[cfg(not(windows))]
fn inactivity() -> Option<i64> {
    None
}

fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

async fn main_only<T: Send + 'static>(
    window: WebviewWindow,
    op: impl FnOnce(&Desktop) -> Result<T> + Send + 'static,
) -> Result<T> {
    if window.label() != "main" {
        return Err(Error::Unavailable);
    }
    tauri::async_runtime::spawn_blocking(move || op(&window.state::<Desktop>()))
        .await
        .map_err(|_| Error::Unavailable)?
}

#[tauri::command]
pub(crate) async fn continuity_preview_export(
    window: WebviewWindow,
    selection: export::Selection,
    target: export::Target,
) -> Result<export::Preview> {
    main_only(window, move |desktop| {
        desktop.with_writer(|w| w.export.preview_export(&w.store, selection, target, now()))
    })
    .await
}

#[tauri::command]
pub(crate) async fn continuity_cancel_export(window: WebviewWindow, token: String) -> Result<()> {
    main_only(window, move |desktop| {
        desktop.with_writer(|w| {
            w.export.cancel(&token);
            Ok(())
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn continuity_confirm_export(
    window: WebviewWindow,
    token: String,
    target: export::Target,
) -> Result<serde_json::Value> {
    main_only(window, move |desktop| {
        desktop.with_writer(|w| w.export.confirm_export(&w.store, &token, &target, now()))
    })
    .await
}

#[tauri::command]
pub(crate) async fn continuity_graph(
    window: WebviewWindow,
    policy_revision: u64,
) -> Result<super::graph::History> {
    main_only(window, move |desktop| {
        desktop.with_writer(|w| super::graph::history(&w.store, policy_revision, now()))
    }).await
}

#[tauri::command]
pub(crate) async fn continuity_matches(
    window: WebviewWindow,
    key: String,
) -> Result<Vec<super::matching::Match>> {
    main_only(window, move |desktop| {
        super::matching::run(&key, || desktop.with_writer(|w| {
            let at = now();
            super::matching::input(&w.store.policy(at)?, &w.store.checkpoints()?, at)
        }), summary::local_client(std::time::Duration::from_secs(30)))
    }).await
}

#[tauri::command]
pub(crate) async fn continuity_ask(
    window: WebviewWindow,
    question: String,
    scope: summary::Scope,
) -> Result<summary::Answer> {
    main_only(window, move |desktop| {
        // No network wait holds the writer, so a pause or deletion can revoke a pending review.
        summary::ask(
            &question,
            &scope,
            |q, s| desktop.with_writer(|w| w.store.answer(q, s, now())),
            summary::ollama(),
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn continuity_memory_goals(
    window: WebviewWindow,
    project_id: Option<String>,
    policy_revision: u64,
) -> Result<Vec<super::checkpoint::MemoryGoal>> {
    main_only(window, move |desktop| {
        desktop.with_writer(|w| super::checkpoint::memory_goals(&w.store, project_id.as_deref(), policy_revision, now()))
    }).await
}

#[tauri::command]
pub(crate) async fn continuity_lookup(
    window: WebviewWindow,
    query: String,
    scope: Scope,
    policy_revision: u64,
) -> Result<Vec<Hit>> {
    main_only(window, move |desktop| {
        desktop.with_writer(|w| {
            let now = now();
            if w.store.policy(now)?.revision != policy_revision {
                return Err(Error::Conflict);
            }
            w.store.lookup(&query, scope, now)
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn continuity_read(window: WebviewWindow) -> Result<Snapshot> {
    let app = window.app_handle().clone();
    main_only(window, move |desktop| {
        desktop.start_timer(app)?;
        desktop.read(now())
    })
    .await
}

#[tauri::command]
pub(crate) async fn continuity_control(
    window: WebviewWindow,
    mut control: Control,
) -> Result<Snapshot> {
    main_only(window, move |desktop| {
        if let Change::EnableGrant { scope } = control.change {
            let prompt = desktop.with_writer(|w| {
                scope.confirmation(&w.store.db, &w.live.agenda, control.generation, now())
            })?;
            if rfd::MessageDialog::new()
                .set_title("Cipher private drafts")
                .set_description(prompt)
                .set_buttons(rfd::MessageButtons::OkCancel)
                .show() != rfd::MessageDialogResult::Ok
            {
                return Err(Error::InvalidControl);
            }
            return desktop.with_writer(|w| {
                let now = now();
                w.store.enable_grant(scope, control.generation, &w.live.agenda, now)?;
                w.snapshot(now, None)
            });
        }
        if let Change::BrowserHost { install, acting_mode: true } = &control.change {
            let action = if *install { "Install" } else { "Remove" };
            if rfd::MessageDialog::new()
                .set_title("Cipher continuity")
                .set_description(format!("{action} the Chrome native messaging host for this Windows user? This changes your Chrome registry settings."))
                .set_buttons(rfd::MessageButtons::OkCancel)
                .show() != rfd::MessageDialogResult::Ok
            {
                return Err(Error::InvalidControl);
            }
        }
        if let Change::ChooseLink { source, project } = control.change {
            let dialog = rfd::FileDialog::new();
            let picked = match source.as_str() {
                "foreground" => dialog
                    .set_title("Choose a creative document")
                    .add_filter("Creative projects", &["blend", "prproj", "aep"])
                    .pick_file(),
                "notes" | "meetings" => dialog.set_title("Choose a Markdown folder").pick_folder(),
                _ => return Err(Error::InvalidControl),
            };
            let Some(path) = picked else {
                return desktop.read(now());
            };
            control.change = Change::SelectedLink {
                source,
                project,
                path,
            };
        } else if let Change::ChooseRoot { revision } = control.change {
            let Some(path) = rfd::FileDialog::new()
                .set_title("Select a local project folder")
                .pick_folder()
            else {
                return desktop.read(now());
            };
            control.change = Change::SelectedRoot { revision, path };
        }
        desktop.control(control, now())
    })
    .await
}

#[tauri::command]
pub(crate) async fn continuity_refresh(
    window: WebviewWindow,
    request: Refresh,
) -> Result<Snapshot> {
    main_only(window, move |desktop| {
        desktop.refresh(
            request.generation,
            request.input,
            request.remember,
            now(),
            inactivity,
        )
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const T: i64 = 1_800_000_000_000;

    fn synthetic_desktop(mut store: Store) -> Desktop {
        store.reconcile_claims().unwrap();
        let revision = Some(store.policy(T).unwrap().revision);
        let desktop = Desktop::default();
        *desktop.writer.lock().unwrap() = Some(Writer {
            export: export::Pending::default(),
            note_review: None,
            store,
            live: Live {
                revision,
                full_revision: revision,
                ..Live::default()
            },
        });
        desktop
    }

    #[test]
    fn browser_registration_rechecks_persisted_switch() {
        use crate::commands::{state_env_lock, TestProfile};
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _before = TestProfile::new("synthetic-before-registration", true);
        let root = tempfile::tempdir().unwrap();
        let desktop = synthetic_desktop(Store::open(root.path()).unwrap());
        let _after = TestProfile::new("synthetic-after-registration", false);
        for install in [true, false] {
            let request = Control {
                generation: 0,
                change: Change::BrowserHost {
                    install,
                    acting_mode: true,
                },
            };
            // The test host returns Unavailable if registration is reached.
            assert!(matches!(
                desktop.control(request, T),
                Err(Error::InvalidControl)
            ));
        }
    }

    #[test]
    fn failed_commit_is_visible_without_restart() {
        use crate::commands::{state_env_lock, TestProfile};
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _profile = TestProfile::new("synthetic-insert", true);
        for retry in [false, true] {
            let (_root, store, request) = drafts::tests::fixture(&Agenda::default());
            let desktop = synthetic_desktop(store);
            let mut clock = Clock::default();
            desktop.tick(&mut clock, T - 30_000).unwrap();
            desktop.with_writer(|w| {
                w.store.db.execute_batch(
                    "CREATE TRIGGER reject_draft BEFORE INSERT ON drafts BEGIN SELECT RAISE(ABORT,'fixture'); END;
                     INSERT INTO receipts(id,grant_id,at,outcome,reason) VALUES('other','other',0,'pending','claimed');"
                )?;
                if retry {
                    w.store.db.execute_batch(
                        "CREATE TRIGGER reject_recovery BEFORE UPDATE OF outcome ON receipts
                         WHEN NEW.outcome='uncertain' BEGIN SELECT RAISE(ABORT,'fixture'); END;"
                    )?;
                }
                Ok(())
            }).unwrap();
            let first = desktop.tick(&mut clock, T);
            if retry {
                assert!(first.is_err());
                desktop
                    .with_writer(|w| {
                        w.store.db.execute_batch(
                            "DROP TRIGGER reject_draft; DROP TRIGGER reject_recovery;",
                        )?;
                        Ok(())
                    })
                    .unwrap();
                desktop.tick(&mut clock, T + 30_000).unwrap();
            } else {
                first.unwrap();
            }
            let snapshot = desktop.read(T + 30_000).unwrap();
            assert_eq!(snapshot.grants[0].remaining, 0);
            assert_eq!(snapshot.away.len(), 1);
            assert_eq!(snapshot.away[0].id, drafts::request_id(&request).unwrap());
            assert_eq!(snapshot.away[0].outcome, "uncertain");
            desktop
                .with_writer(|w| {
                    assert!(!w.store.db.prepare("SELECT 1 FROM drafts")?.exists([])?);
                    assert!(w
                        .store
                        .db
                        .prepare("SELECT 1 FROM receipts WHERE id='other' AND outcome='pending'")?
                        .exists([])?);
                    w.store.record_skip(&request, T, "failed", "unavailable")?;
                    assert_eq!(w.store.away()?[0].outcome, "uncertain");
                    Ok(())
                })
                .unwrap();
        }
    }

    #[test]
    fn tray_release_and_review() {
        use crate::commands::{state_env_lock, TestProfile};
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let profile = TestProfile::new("synthetic-tray", true);
        let settings = std::fs::read(profile.join("state/settings.json")).unwrap();
        let (root, mut store, mut scope) = grants::tests::setup();
        scope.run_limit = 2; // A second run is available if de-duplication fails.
        let grant = store
            .enable_grant(
                scope,
                store.policy(T).unwrap().generation,
                &Agenda::default(),
                T - 60_000,
            )
            .unwrap();
        let desktop = synthetic_desktop(store);
        let mut clock = Clock::default();
        desktop.tick(&mut clock, T - 30_000).unwrap();
        // Simulate a hidden window. Only the native worker runs, without a
        // poll, remount, notification, job or destination callback.
        let request = super::super::schedule::due(T, T - 30_000, &[grant])
            .pop()
            .unwrap();
        desktop.tick(&mut clock, T).unwrap();
        desktop.tick(&mut clock, T).unwrap();
        desktop.tick(&mut clock, T - 30_000).unwrap();
        desktop.tick(&mut clock, T).unwrap();
        drop(desktop);
        let desktop = synthetic_desktop(Store::open(root.path()).unwrap());
        desktop.tick(&mut Clock::default(), T + 10_000).unwrap();
        let snapshot = desktop.read(T + 10_000).unwrap();
        assert_eq!(snapshot.away.len(), 1);
        let id = drafts::request_id(&request).unwrap();
        assert_eq!(snapshot.away[0].id, id);
        assert_eq!(snapshot.away[0].outcome, "saved");
        assert_eq!(snapshot.grants[0].remaining, 1);
        assert!(serde_json::to_value(&snapshot).unwrap()["away"][0]
            .get("body")
            .is_none());
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 1);
        assert_eq!(std::fs::read_dir(profile.join("state")).unwrap().count(), 1);
        assert_eq!(
            std::fs::read(profile.join("state/settings.json")).unwrap(),
            settings
        );
        let preview = |target| {
            desktop.with_writer(|w| {
                let selection = export::Selection::Draft {
                    id: id.clone(),
                    policy_revision: snapshot.policy_revision,
                };
                Ok(serde_json::to_value(w.export.preview_export(
                    &w.store,
                    selection,
                    target,
                    T + 10_000,
                )?)?)
            })
        };
        assert!(preview(export::Target::Brief {
            private_project_id: "studio".into(),
            project_id: "other".into(),
            version: 0,
            before: String::new()
        })
        .is_err());
        let private = preview(export::Target::Private).unwrap();
        assert!(private["payload"]["text"]
            .as_str()
            .unwrap()
            .contains("Check the timeline"));
        let review = preview(export::Target::Chat).unwrap();
        let token = review["token"].as_str().unwrap();
        let confirm = || {
            desktop.with_writer(|w| {
                w.export
                    .confirm_export(&w.store, token, &export::Target::Chat, T + 11_000)
            })
        };
        assert_eq!(confirm().unwrap(), review["payload"]);
        assert!(confirm().is_err());
        let review = preview(export::Target::Chat).unwrap();
        let dismissed = desktop
            .control(
                Control {
                    generation: snapshot.generation,
                    change: Change::DismissReceipt { id: id.clone() },
                },
                T + 12_000,
            )
            .unwrap();
        assert!(dismissed.away.is_empty());
        assert!(desktop
            .with_writer(|w| w.export.confirm_export(
                &w.store,
                review["token"].as_str().unwrap(),
                &export::Target::Chat,
                T + 13_000
            ))
            .is_err());
        assert!(preview(export::Target::Private).is_err());
        assert_eq!(desktop.prepare(request, T + 13_000).unwrap().id, id);
        assert_eq!(desktop.read(T + 13_000).unwrap().grants[0].remaining, 1);
    }

    #[test]
    fn tray_blocked_and_restarted() {
        use crate::commands::{state_env_lock, TestProfile};
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _profile = TestProfile::new("synthetic-tray-denied", true);
        for why in [
            "off",
            "paused",
            "stale",
            "disconnected",
            "revoked",
            "expired",
            "restart",
        ] {
            let (root, store, req) = drafts::tests::fixture(&Agenda::default());
            let desktop = synthetic_desktop(store);
            let mut clock = Clock::default();
            desktop.tick(&mut clock, T - 30_000).unwrap();
            let _disabled = (why == "off").then(|| TestProfile::new("synthetic-off", false));
            desktop
                .with_writer(|w| {
                    match why {
                        "revoked" => {
                            w.store.revoke(&req.grant.id)?;
                        }
                        "paused" => {
                            w.store.apply_control(
                                Control {
                                    generation: w.store.policy(T)?.generation,
                                    change: Change::Pause { paused: true },
                                },
                                T - 1,
                            )?;
                        }
                        "disconnected" => {
                            w.store
                                .db
                                .execute("UPDATE statuses SET status='disconnected'", [])?;
                        }
                        "stale" => {
                            w.store
                                .db
                                .execute("UPDATE cursors SET cursor=?", [T - 600_001])?;
                        }
                        "restart" => clock = Clock::default(),
                        _ => {}
                    }
                    Ok(())
                })
                .unwrap();
            let at = if why == "expired" {
                req.grant.scope.expires_at
            } else {
                T
            };
            desktop.tick(&mut clock, at).unwrap();
            desktop.tick(&mut clock, at).unwrap();
            drop(desktop);
            let store = Store::open(root.path()).unwrap();
            assert!(
                !store
                    .db
                    .prepare("SELECT 1 FROM drafts")
                    .unwrap()
                    .exists([])
                    .unwrap(),
                "{why}"
            );
            if why != "revoked" {
                assert_eq!(store.grants().unwrap()[0].remaining, 1);
                let away = store.away().unwrap();
                assert_eq!(away.len(), 1);
                assert_eq!(
                    away[0].outcome,
                    if matches!(why, "expired" | "restart") {
                        "missed"
                    } else {
                        "failed"
                    },
                    "{why}"
                );
            }
        }
    }

    #[test]
    fn unauthorized_executor_has_no_destination_effects() {
        use crate::commands::{state_env_lock, TestProfile};
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _profile = TestProfile::new("synthetic-executor", true);
        let (root, store, request) = drafts::tests::fixture(&Agenda::default());
        let desktop = Desktop::default();
        let revision = store.policy(T).unwrap().revision;
        *desktop.writer.lock().unwrap() = Some(Writer {
            export: export::Pending::default(),
            note_review: None,
            store,
            live: Live {
                revision: Some(revision),
                ..Live::default()
            },
        });
        let outside = tempfile::tempdir().unwrap();
        let mut forged = request.clone();
        forged.grant.scope.folder_id = outside.path().to_str().unwrap().into();
        assert!(desktop.prepare(request.clone(), T).is_err()); // No full refresh yet.
        desktop
            .with_writer(|w| {
                w.live.full_revision = Some(revision);
                Ok(())
            })
            .unwrap();
        assert!(desktop.prepare(forged, T).is_err());
        {
            let _off = TestProfile::new("synthetic-disabled", false);
            assert!(desktop.prepare(request.clone(), T).is_err());
        }
        let persisted = || -> (i64, i64, i64) {
            desktop
                .with_writer(|w| {
                    Ok(w.store.db.query_row(
                        "SELECT (SELECT count(*) FROM drafts),
                            (SELECT count(*) FROM receipts), remaining FROM grants",
                        [],
                        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                    )?)
                })
                .unwrap()
        };
        assert_eq!(persisted(), (0, 0, 1));
        let saved = desktop.prepare(request.clone(), T).unwrap();
        assert_eq!(saved.outcome, "saved");
        assert_eq!(desktop.prepare(request, T).unwrap().id, saved.id);
        assert_eq!(persisted(), (1, 1, 0));
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 1);
        assert_eq!(std::fs::read_dir(outside.path()).unwrap().count(), 0);
    }

    #[test]
    fn private_canary_creative_desktop_switch_lock_and_forget() {
        use crate::continuity::{foreground::WindowIdentity, Scope};
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("LOCAL_ONLY_492.blend");
        std::fs::write(&path, "synthetic").unwrap();
        let desktop = Desktop::default();
        let change = |change, now| {
            let generation = desktop.read(now).unwrap().generation;
            desktop
                .control(Control { generation, change }, now)
                .unwrap()
        };
        let root = change(
            Change::SelectedRoot {
                revision: 0,
                path: temp.path().into(),
            },
            T,
        );
        let id = root.roots[0].id.clone();
        change(
            Change::SelectedLink {
                source: "foreground".into(),
                project: id.clone(),
                path: path.clone(),
            },
            T,
        );
        let source = |enabled| Change::Source {
            source: "foreground".into(),
            enabled,
            import_days: None,
        };
        change(source(true), T);
        let sample = |app: &str, second: i64| {
            let now = T + second * 1000;
            let generation = desktop
                .with_writer(|w| {
                    // No identity is the same input boundary used when the desktop locks.
                    w.live.watch.fixture = (!app.is_empty()).then(|| {
                        (
                            WindowIdentity {
                                hwnd: 1,
                                pid: 2,
                                app: app.into(),
                            },
                            format!("Blender [{}]", path.display()),
                        )
                    });
                    Ok(w.store.policy(now)?.generation)
                })
                .unwrap();
            desktop
                .collect(generation, ContextInput::default(), now)
                .unwrap()
        };
        let tick = |app, second| desktop.commit(sample(app, second), false, None).unwrap();
        let editor = "blender.exe";
        for second in (0..=30).step_by(5) {
            tick(editor, second);
        }
        let tab = tick("chrome.exe", 33);
        assert_eq!(tab.checkpoints.len(), 1);
        assert_eq!(tab.checkpoints[0].project_id.as_ref(), Some(&id));
        assert!(tab.checkpoints[0].latest.text.contains("LOCAL_ONLY_492"));
        assert_eq!(tab.checkpoints[0].last_user_at, Some(T + 30_000));
        // Exercise both real serializers and the two outgoing transport calls.
        let mut sent = BTreeMap::new();
        crate::snapshot::publish_snapshot(
            json!({"generatedAt":T,"projects":[]}),
            json!({"docs":[{"content":"PUBLIC_NOTE"}],"continuity":tab}),
            "/fixture/index.html",
            |path, bytes| {
                sent.insert(path.to_owned(), String::from_utf8(bytes.to_vec()).unwrap());
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(sent.len(), 2);
        for name in ["/fixture/index.html", "/fixture/snapshot.json"] {
            assert!(sent[name].contains("PUBLIC_NOTE"));
            assert!(!sent[name].contains("LOCAL_ONLY_492"));
        }
        for second in (36..=61).step_by(5) {
            tick(editor, second);
        }
        tick("", 63);
        for second in (66..=91).step_by(5) {
            assert_eq!(
                tick(editor, second).checkpoints[0].last_user_at,
                Some(T + 30_000)
            );
        }
        let pending = sample(editor, 96);
        assert_eq!(pending.batch.events.len(), 1);
        change(Change::Pause { paused: true }, T + 97_000);
        change(
            Change::Forget {
                scope: Scope::Project { id },
            },
            T + 98_000,
        );
        change(Change::Pause { paused: false }, T + 99_000);
        change(source(false), T + 100_000);
        change(source(true), T + 101_000);
        assert!(matches!(
            desktop.commit(pending, true, None),
            Err(Error::Conflict)
        ));
        assert!(tick(editor, 102).checkpoints.is_empty());
        for second in (107..=132).step_by(5) {
            tick(editor, second);
        }
        let events = || desktop.with_writer(|w| w.store.events()).unwrap();
        assert_eq!(events().len(), 1);
        assert_eq!(events()[0].at, T + 132_000);
        let later = T + 86_400_000 + 133_000;
        change(Change::Retention { days: 1 }, later);
        assert!(events().is_empty());
        let clean = change(
            Change::Exclusion {
                origin: editor.into(),
                excluded: true,
            },
            later + 1,
        );
        assert!(clean.checkpoints.is_empty());
        drop(desktop);
        assert!(Desktop::default()
            .read(later + 2)
            .unwrap()
            .checkpoints
            .is_empty());
        assert!(path.is_file());
        std::fs::remove_file(path).unwrap();
        let restarted = Desktop::default();
        let s = restarted.read(later + 3).unwrap();
        let missing = restarted
            .refresh(
                s.generation,
                ContextInput::default(),
                false,
                later + 4,
                || None,
            )
            .unwrap();
        assert_eq!(missing.sources["foreground"].status, "disconnected");
    }

    #[test]
    fn resume_without_mission_across_restart() {
        use std::{
            fs,
            io::Write,
            time::{Duration, Instant, UNIX_EPOCH},
        };
        let root = tempfile::tempdir().unwrap();
        let stamp = |n| {
            chrono::DateTime::from_timestamp_millis(T + n)
                .unwrap()
                .to_rfc3339()
        };
        for (name, messages) in [
            ("Left", vec![("user", 1, "Next: trim reel")]),
            (
                "Right",
                vec![
                    ("user", 2, "Finish reel"),
                    ("assistant", 3, "Export failed"),
                    ("user", 4, "Fix the export"),
                    (
                        "assistant",
                        5,
                        "Fixed the failed export.\nNext: verify playback",
                    ),
                ],
            ),
        ] {
            let cwd = root.path().join(name).join("Highlights");
            let dir = root.path().join("projects").join(name);
            fs::create_dir_all(&cwd).unwrap();
            fs::create_dir_all(&dir).unwrap();
            let mut file = fs::File::create(dir.join("s.jsonl")).unwrap();
            for (role, at, text) in messages {
                let row = json!({"type":role, "cwd":cwd, "timestamp":stamp(at),
                    "message":{"stop_reason":"end_turn","content":[{"type":"text","text":text}]}});
                writeln!(file, "{row}").unwrap();
            }
            file.set_modified(UNIX_EPOCH + Duration::from_millis(T as u64 + 6))
                .unwrap();
        }
        let desktop = Desktop::default();
        desktop
            .control(
                control(json!({"type":"source","source":"claude","enabled":true,"generation":0})),
                T,
            )
            .unwrap();
        desktop
            .with_writer(|w| {
                let provider = |_: &str| Some(root.path().to_owned());
                let mut cache = RevisionCache::default();
                let batch = Collector::new(&w.store, &[], &mut cache)
                    .with_provider(&provider)
                    .collect(ContextInput::default(), T + 7)?;
                assert!(batch.events.iter().any(|e| e.evidence == "Export failed"));
                w.store.commit_batch(batch)?;
                Ok(())
            })
            .unwrap();
        drop(desktop);
        let start = Instant::now();
        let desktop = Desktop::default();
        let snapshot = serde_json::to_value(desktop.read(T + 8).unwrap()).unwrap();
        assert_eq!(snapshot["sources"]["missions"]["enabled"], false);
        let checkpoints = snapshot["checkpoints"].as_array().unwrap();
        assert_eq!(checkpoints.len(), 2);
        assert_ne!(checkpoints[0]["projectId"], checkpoints[1]["projectId"]);
        let next = &snapshot["recommendation"]["suggested"];
        let work = checkpoints.iter().find(|c| c["id"] == next["id"]).unwrap();
        assert_eq!(work["projectLabel"], "Right / Highlights");
        assert_eq!(
            work["outcome"]["text"],
            "Fixed the failed export.\nNext: verify playback"
        );
        assert_eq!(next["localRef"], "/projects/Right/sessions/s");
        assert_eq!(next["label"], "verify playback");
        assert!(start.elapsed() < Duration::from_secs(30));
        desktop
            .control(
                control(
                    json!({"type":"correct","generation":snapshot["generation"],"id":next["id"],
            "edit":{"type":"replace","text":"Verify export"}}),
                ),
                T + 9,
            )
            .unwrap();
        drop(desktop);
        let saved = serde_json::to_value(Desktop::default().read(T + 10).unwrap()).unwrap();
        assert_eq!(
            saved["recommendation"]["suggested"]["label"],
            "Verify export"
        );
    }

    #[test]
    fn stale_refresh_and_idle() {
        let desktop = Desktop::default();
        let generation = desktop
            .control(
                control(json!({"type":"source","source":"missions","enabled":true,"generation":0})),
                T,
            )
            .unwrap()
            .generation;
        let mut idle_times = vec![];
        let mut g = generation;
        for elapsed in (0..=360_000).step_by(30_000) {
            let next = desktop
                .refresh(g, ContextInput::default(), false, T + elapsed, || {
                    Some(elapsed)
                })
                .unwrap();
            g = next.generation;
            if next.refreshed_for == Some("idle") {
                idle_times.push(elapsed);
            }
        }
        assert_eq!(idle_times, [300_000]);
        let input = serde_json::from_value(json!({"missions":{"live":true,"fetchedAt":T+370_000,"items":[{"id":"m1","projectId":"p","at":T+370_000,"kind":"goal","text":"example"}]}})).unwrap();
        let pending = desktop.collect(g, input, T + 370_000).unwrap();
        assert_eq!(pending.batch.events.len(), 1);
        desktop
            .control(
                control(json!({"type":"pause","paused":true,"generation":g})),
                T + 380_000,
            )
            .unwrap();
        assert!(matches!(
            desktop.commit(pending, false, None),
            Err(Error::Conflict)
        ));
        assert!(Store::open(&store::private_root().unwrap())
            .unwrap()
            .events()
            .unwrap()
            .is_empty());
    }

    #[test]
    fn pause_after_concurrent_change() {
        let desktop = Desktop::default();
        let before = desktop.read(T).unwrap().generation;
        desktop
            .control(
                control(json!({"type":"retention","days":3,"generation":before})),
                T,
            )
            .unwrap();
        let paused = desktop
            .control(
                control(json!({"type":"pause","paused":true,"generation":before})),
                T + 1,
            )
            .unwrap();
        assert!(paused.paused);
        assert_eq!(paused.retention_days, 3);
        assert!(matches!(
            desktop.control(
                control(json!({"type":"pause","paused":false,"generation":before})),
                T + 2
            ),
            Err(Error::Conflict)
        ));
    }

    fn control(value: serde_json::Value) -> Control {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn only_sustained_changes_switch() {
        let mut live = Live::default();
        assert!(!live.sustained_switch(T, Some(("first".into(), T))));
        assert!(!live.sustained_switch(T + 1, Some(("brief".into(), T + 1))));
        assert!(!live.sustained_switch(T + 2, Some(("first".into(), T + 2))));
        assert!(!live.sustained_switch(T + 30_002, None));
        assert!(!live.sustained_switch(T + 40_000, Some(("second".into(), T + 40_000))));
        assert!(!live.sustained_switch(T + 69_999, Some(("old".into(), T - 1))));
        assert!(live.sustained_switch(T + 70_000, None));
        assert!(!live.sustained_switch(T + 100_000, None));
    }

    #[test]
    fn deck_controls_survive_restart_without_recording_tasks() {
        let desktop = Desktop::default();
        let mut generation = 0;
        for source in ["tasks", "calendar"] {
            generation = desktop.control(control(json!({"type":"source","source":source,"enabled":true,"generation":generation})),T).unwrap().generation;
        }
        let input = |now| {
            serde_json::from_value(json!({
            "tasks":{"live":true,"fetchedAt":now,"items":[{"id":"task-secret","title":"Overdue","at":T-1}]},
            "calendar":{"live":true,"fetchedAt":now,"items":[{"id":"event-secret","title":"Review","at":T+600_000}]}
        })).unwrap()
        };
        for (expected, until) in [("calendar", Some(T + 30_000)), ("tasks", None)] {
            let s = desktop
                .refresh(generation, input(T), false, T, || None)
                .unwrap();
            let r = serde_json::to_value(s.recommendation).unwrap();
            assert_eq!(r["suggested"]["source"], expected);
            let id = &r["suggested"]["id"];
            assert!(!id.to_string().contains("secret"));
            generation = desktop
                .control(
                    control(
                        json!({"type":"deferDeck","generation":s.generation,"id":id,"until":until}),
                    ),
                    T,
                )
                .unwrap()
                .generation;
        }
        drop(desktop);
        let desktop = Desktop::default();
        let s = desktop
            .refresh(generation, input(T + 1), false, T + 1, || None)
            .unwrap();
        assert!(serde_json::to_value(s.recommendation).unwrap()["suggested"].is_null());
        assert_eq!(s.meetings.len(), 1); // Local snooze does not erase the event.
        let s = desktop
            .refresh(s.generation, input(T + 30_000), false, T + 30_000, || None)
            .unwrap();
        let r = serde_json::to_value(s.recommendation).unwrap();
        assert_eq!(r["suggested"]["source"], "calendar");
        assert_eq!(r["alternatives"], json!([]));
        desktop
            .with_writer(|w| {
                assert!(w.store.events()?.is_empty());
                let policy = serde_json::to_string(&w.store.policy(T + 30_000)?)?;
                assert!(!policy.contains("secret") && !policy.contains("Overdue"));
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn agenda_is_ephemeral_and_fails_closed() {
        let desktop = Desktop::default();
        let s = desktop
            .control(
                control(json!({"type":"source","source":"tasks","enabled":true,"generation":0})),
                T,
            )
            .unwrap();
        let tasks = || {
            serde_json::from_value(json!({"tasks": {
            "live":true, "fetchedAt":T, "items":[{"id":"test","title":"Private task","at":T-1000}]
        }})).unwrap()
        };
        let first = desktop
            .refresh(s.generation, tasks(), true, T, || None)
            .unwrap();
        assert_eq!(first.refreshed_for, Some("remember"));
        assert!(serde_json::to_string(&first)
            .unwrap()
            .contains("Private task"));
        let expired = desktop.read(T + 600_001).unwrap();
        assert_eq!(expired.sources["tasks"].status, "stale");
        assert!(serde_json::to_value(expired.recommendation).unwrap()["suggested"].is_null());
        let lost = desktop
            .refresh(
                first.generation,
                ContextInput::default(),
                false,
                T + 10,
                || None,
            )
            .unwrap();
        assert_eq!(lost.sources["tasks"].status, "disconnected");
        assert_eq!(lost.sources["tasks"].last_at, Some(T));
        assert!(!serde_json::to_string(&lost)
            .unwrap()
            .contains("Private task"));
        let stale = desktop
            .refresh(lost.generation, tasks(), false, T + 600_001, || None)
            .unwrap();
        assert_eq!(stale.sources["tasks"].status, "stale");
        assert!(!serde_json::to_string(&stale)
            .unwrap()
            .contains("Private task"));
        let paused = desktop
            .control(
                control(json!({"type":"pause","paused":true,"generation":stale.generation})),
                T + 610_000,
            )
            .unwrap();
        assert!(desktop
            .refresh(paused.generation, tasks(), true, T + 620_000, || panic!(
                "disabled"
            ))
            .is_err());
    }

    #[test]
    fn reselected_root_respects_gap_across_restart() {
        use std::{
            fs,
            time::{Duration, UNIX_EPOCH},
        };
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("project");
        fs::create_dir(&path).unwrap();
        let save = |name: &str, at: i64| {
            fs::File::create(path.join(name))
                .unwrap()
                .set_modified(UNIX_EPOCH + Duration::from_millis(at as u64))
                .unwrap();
        };
        let select = |s: &Snapshot| Control {
            generation: s.generation,
            change: Change::SelectedRoot {
                path: path.clone(),
                revision: s.policy_revision,
            },
        };
        let desktop = Desktop::default();
        save("import.txt", T - 1_000);
        let root = desktop
            .control(select(&desktop.read(T).unwrap()), T)
            .unwrap();
        let enabled = desktop
            .control(
                control(json!({"type":"source","source":"files","enabled":true,
            "importDays":1, "generation":root.generation})),
                T + 1,
            )
            .unwrap();
        let first = desktop
            .refresh(
                enabled.generation,
                ContextInput::default(),
                false,
                T + 2,
                || None,
            )
            .unwrap();
        assert!(first.checkpoints[0]
            .latest
            .local_ref
            .ends_with("import.txt"));
        let removed = desktop
            .control(
                control(json!({"type":"removeRoot","id":first.roots[0].id,
            "generation":first.generation,"revision":first.policy_revision})),
                T + 3,
            )
            .unwrap();
        assert!(removed.sources["files"].enabled && removed.roots.is_empty());
        drop(desktop);
        save("gap.txt", T + 4);
        let desktop = Desktop::default();
        let reselected = desktop
            .control(select(&desktop.read(T + 5).unwrap()), T + 5)
            .unwrap();
        drop(desktop);
        save("new.txt", T + 6);
        let desktop = Desktop::default();
        let pending = desktop
            .collect(reselected.generation, ContextInput::default(), T + 7)
            .unwrap();
        assert_eq!(pending.batch.events.len(), 1);
        assert!(pending.batch.events[0].local_ref.ends_with("new.txt"));
        desktop.commit(pending, false, None).unwrap();
        let events = Store::open(&store::private_root().unwrap())
            .unwrap()
            .events()
            .unwrap();
        assert_eq!(events.len(), 2);
        assert!(!events.iter().any(|e| e.local_ref.ends_with("gap.txt")));
    }

    #[test]
    fn native_roots_are_checked_and_persisted() {
        let desktop = Desktop::default();
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("selected");
        let select = |generation| Control {
            generation,
            change: Change::SelectedRoot {
                path: path.clone(),
                revision: 0,
            },
        };
        assert!(desktop.control(select(0), T).is_err());
        std::fs::create_dir(&path).unwrap();
        let chosen = desktop.control(select(0), T).unwrap();
        assert_eq!(chosen.roots[0].path, path.canonicalize().unwrap());
        assert!(matches!(
            desktop.control(select(0), T),
            Err(Error::Conflict)
        ));
        assert!(matches!(
            desktop.control(select(1), T),
            Err(Error::Conflict)
        ));
        assert_eq!(
            Desktop::default().read(T).unwrap().roots[0].path,
            chosen.roots[0].path
        );
        assert!(serde_json::from_value::<Control>(
            json!({"type":"selectedRoot","generation":1,"revision":1,"path":"untrusted"})
        )
        .is_err());
    }
}
