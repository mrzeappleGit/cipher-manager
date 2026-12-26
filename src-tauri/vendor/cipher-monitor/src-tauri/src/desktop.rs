use crate::{
    providers::{installed_providers, Provider},
    settings::{Alerts, Settings},
    tray,
    usage::{Pricing, ProviderSnapshot},
};
use chrono::Utc;
use notify::{RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager,
};

pub fn app_name() -> String {
    serde_json::from_str::<serde_json::Value>(include_str!("../../app.config.json"))
        .expect("app config")["name"]
        .as_str()
        .expect("app name")
        .into()
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Snapshot {
    pub providers: Vec<ProviderSnapshot>,
    pub updated_at: chrono::DateTime<Utc>,
    pub message: Option<String>,
}
enum Work {
    Files(Vec<PathBuf>),
    Rescan,
    Refresh,
    Configure,
}
pub(crate) struct State {
    config_dir: PathBuf,
    snapshot: Arc<Mutex<Option<Snapshot>>>,
    tx: Vec<SyncSender<Work>>,
    settings: Arc<Mutex<Settings>>,
    alerts: Mutex<Alerts>,
    publication: Mutex<()>,
    settings_error: Mutex<Option<String>>,
}
pub(crate) fn get_settings(state: tauri::State<'_, State>) -> Settings {
    state
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}
pub(crate) fn save_settings(
    app: tauri::AppHandle,
    state: tauri::State<'_, State>,
    mut settings: Settings,
) -> Result<(), String> {
    settings.launch_at_login = false;
    settings.start_minimized = false;
    settings.validate()?;
    let mut current = state.settings.lock().unwrap_or_else(|e| e.into_inner());
    settings.validate_new_roots(&current)?;
    settings.save(&state.config_dir.join("settings.json"))?;
    *current = settings.clone();
    drop(current);
    *state
        .settings_error
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = None;
    for tx in &state.tx {
        let _ = tx.try_send(Work::Configure);
    }
    if let Some(window) = app.try_state::<crate::popover::Handle>() {
        window.update();
    }
    Ok(())
}
pub(crate) fn open_pricing(state: tauri::State<'_, State>) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("notepad.exe")
            .arg(state.config_dir.join("pricing.json"))
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|_| "Could not open pricing.json in Notepad.")?;
    }
    Ok(())
}
pub(crate) fn test_notification(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    app.notification().builder().title(app_name()).body("Limit alerts are ready. Windows notification settings control their visibility.").show().map_err(|_| "Windows could not display the notification. Check the Windows notification settings.".into())
}
pub(crate) fn export_history(
    state: tauri::State<'_, State>,
    start: String,
    end: String,
    provider: Option<String>,
) -> Result<String, String> {
    use std::io::Write;
    let start = start.parse().map_err(|_| "Invalid start date.")?;
    let end = end.parse().map_err(|_| "Invalid end date.")?;
    let snapshot = state
        .snapshot
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .ok_or("Usage is still loading.")?;
    let settings = state
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let selected: Vec<_> = snapshot
        .providers
        .iter()
        .filter(|p| settings.providers.contains(&p.id))
        .cloned()
        .collect();
    let csv = crate::usage::history_csv(&selected, start, end, provider.as_deref())?;
    let directory = dirs::download_dir().ok_or("Downloads folder not found.")?;
    let path = directory.join(format!(
        "usage-{start}-{end}-{}.csv",
        Utc::now().timestamp_micros()
    ));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|_| "Cannot create the export in Downloads.")?;
    file.write_all(csv.as_bytes())
        .and_then(|_| file.sync_all())
        .map_err(|_| "CSV export could not be completed.")?;
    Ok(path.to_string_lossy().into_owned())
}
pub(crate) fn get_cursor_settings(
    state: tauri::State<'_, State>,
) -> Result<crate::providers::cursor::SettingsInfo, String> {
    crate::providers::cursor::settings_info(&state.config_dir)
}
pub(crate) fn save_cursor_settings(
    state: tauri::State<'_, State>,
    enabled: bool,
    cookie: Option<String>,
    clear_cookie: bool,
) -> Result<(), String> {
    crate::providers::cursor::save_settings(&state.config_dir, enabled, cookie, clear_cookie)?;
    for tx in &state.tx {
        let _ = tx.try_send(Work::Refresh);
    }
    Ok(())
}
pub(crate) fn get_snapshot(state: tauri::State<'_, State>) -> Option<Snapshot> {
    state
        .snapshot
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}
pub(crate) fn refresh(state: tauri::State<'_, State>) {
    for tx in &state.tx {
        let _ = tx.try_send(Work::Refresh);
    }
}

fn publish(app: &tauri::AppHandle, shared: &Mutex<Option<Snapshot>>, incoming: Snapshot) {
    let state = app.state::<State>();
    let _publication = state.publication.lock().unwrap_or_else(|e| e.into_inner());
    let settings = state
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let mut guard = shared.lock().unwrap_or_else(|e| e.into_inner());
    let snapshot = guard.get_or_insert_with(|| Snapshot {
        providers: vec![],
        updated_at: incoming.updated_at,
        message: None,
    });
    for provider in incoming.providers {
        if let Some(old) = snapshot.providers.iter_mut().find(|p| p.id == provider.id) {
            *old = provider;
        } else {
            snapshot.providers.push(provider);
        }
    }
    snapshot.providers.sort_by_key(|p| match p.id.as_str() {
        "claude" => 0,
        "chatgpt" => 1,
        _ => 2,
    });
    snapshot.updated_at = snapshot.updated_at.max(incoming.updated_at);
    let mut snapshot = snapshot.clone();
    drop(guard); // Tray calls wait for the main thread, whose commands may read the snapshot.
    let selected: Vec<_> = snapshot
        .providers
        .iter()
        .filter(|p| settings.providers.contains(&p.id))
        .collect();
    snapshot.message = state
        .settings_error
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let total = selected.iter().map(|p| p.total).sum();
    let complete = selected.iter().all(|p| p.tokens_complete);
    let suffix = if complete { "" } else { "+" };
    let worst = selected
        .iter()
        .filter_map(|p| p.limits.as_ref())
        .flat_map(|l| l.current_windows(snapshot.updated_at))
        .map(|w| w.percent)
        .reduce(f64::max);
    if let Some(tray) = app.tray_by_id("meter") {
        let _ = tray.set_icon(Some(crate::tray::styled_icon(
            total,
            worst,
            64,
            complete,
            &settings.tray_style,
            settings.warning,
            settings.critical,
        )));
        let (n, unit) = crate::tray::compact(total);
        let _ = tray.set_tooltip(Some(format!(
            "{} \u{b7} {n}{unit}{suffix} recorded tokens today",
            app_name()
        )));
    }
    let stamp = snapshot.updated_at;
    let warning = selected
        .iter()
        .flat_map(|p| {
            p.limits
                .as_ref()
                .into_iter()
                .flat_map(move |limits| limits.current_windows(stamp).map(move |w| (*p, w)))
        })
        .max_by(|(_, a), (_, b)| a.percent.total_cmp(&b.percent))
        .map(|(p, w)| {
            format!(
                "{} / {}: {:.0}% used. Reset: {}",
                p.name,
                w.label,
                w.percent,
                w.resets_at
                    .map(|at| at
                        .with_timezone(&chrono::Local)
                        .format("%b %d %H:%M")
                        .to_string())
                    .unwrap_or_else(|| "unavailable".into())
            )
        })
        .unwrap_or_else(|| "Fresh official limits unavailable.".into());
    #[cfg(windows)]
    if let Some(avatar) = app.try_state::<crate::avatar::Handle>() {
        avatar.configure(
            settings.avatar_size,
            format!("{} recorded tokens today. {}", total, warning),
        );
        avatar.update(crate::avatar::Reading {
            total,
            complete,
            worst,
            active: selected.iter().any(|p| p.forecast.tokens_per_minute > 0.),
            warning: settings.warning,
            critical: settings.critical,
        });
    }
    let mut alerts = state.alerts.lock().unwrap_or_else(|e| e.into_inner());
    for provider in &selected {
        if let Some(limits) = &provider.limits {
            if let Err(error) = alerts.check(&provider.id, limits, &settings, snapshot.updated_at, |message| {
                use tauri_plugin_notification::NotificationExt;
                app.notification().builder().title(format!("{} / {}", app_name(), provider.name)).body(message).show()
                    .map_err(|_| "Windows could not show a limit alert. Check notification settings and use the installed app.".into())
            }) { snapshot.message = Some(error); }
        }
    }
    if let Err(error) = alerts.persist(&state.config_dir.join("alerts.json"), snapshot.updated_at) {
        snapshot.message = Some(error);
    }
    drop(alerts);
    // Only the message changes here; never replace providers with a stale copied snapshot.
    if let Some(shared) = shared.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        shared.message = snapshot.message.clone();
    }
    let mut web_snapshot = snapshot.clone();
    web_snapshot.providers.retain(|p| settings.providers.contains(&p.id));
    if let Err(error) = crate::settings::write_json(&state.config_dir.join("snapshot.json"), &web_snapshot) {
        if let Some(shared) = shared.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            shared.message = Some(format!("Web Monitor cache: {error}"));
        }
    }
    if let Some(window) = app.try_state::<crate::popover::Handle>() { window.update(); }
    if let Some(directory) = std::env::var_os("CIPHERMETER_TEST_OUTPUT") {
        let path = PathBuf::from(directory).join("snapshot.json");
        let _ = fs::write(path, serde_json::to_vec_pretty(&snapshot).unwrap_or_default());
    }
}

/// Files publish() itself writes into the watched config dir. Reacting to them
/// republishes, which rewrites them: an endless loop of full snapshot rewrites.
fn own_output(path: &std::path::Path, config_dir: Option<&std::path::Path>) -> bool {
    path.parent() == config_dir
        && matches!(path.file_stem().and_then(|s| s.to_str()), Some("snapshot" | "alerts"))
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    #[test]
    fn own_output_matches_only_published_files() {
        let dir = Path::new("cfg/monitor");
        assert!(super::own_output(&dir.join("snapshot.tmp"), Some(dir)));
        assert!(super::own_output(&dir.join("alerts.json"), Some(dir)));
        assert!(!super::own_output(&dir.join("pricing.json"), Some(dir)));
        assert!(!super::own_output(&dir.join("cursor-settings.bin"), Some(dir)));
        assert!(!super::own_output(Path::new("projects/snapshot.json"), Some(dir)));
    }
}

fn run_worker(
    app: tauri::AppHandle,
    shared: Arc<Mutex<Option<Snapshot>>>,
    channel: (SyncSender<Work>, Receiver<Work>),
    pricing_path: PathBuf,
    mut provider: Box<dyn Provider>,
    index: usize,
    settings: Arc<Mutex<Settings>>,
) {
    let (tx, rx) = channel;
    let id = ["claude", "chatgpt", "cursor"][index];
    let mut current = settings.lock().unwrap_or_else(|e| e.into_inner()).clone();
    provider.set_extra_roots(current.extra_roots.get(id).cloned().unwrap_or_default());
    let overflow = Arc::new(AtomicBool::new(false));
    let missed = overflow.clone();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        let work = match event {
            Ok(event) if event.need_rescan() => Some(Work::Rescan),
            Ok(event) if !matches!(event.kind, notify::EventKind::Access(_)) => {
                Some(Work::Files(event.paths))
            }
            Err(_) => Some(Work::Rescan),
            _ => None,
        };
        if let Some(work) = work {
            if tx.try_send(work).is_err() {
                missed.store(true, Ordering::Relaxed);
            }
        }
    })
    .ok();
    let mut watched = HashSet::new();
    let mut watcher_error = None;
    let mut watch_roots = provider.roots().to_vec();
    if let Some(parent) = pricing_path.parent() {
        watch_roots.push(parent.to_path_buf());
    }
    let attach = |watcher: &mut Option<notify::RecommendedWatcher>,
                  watched: &mut HashSet<PathBuf>,
                  watch_roots: &[PathBuf]|
     -> Option<String> {
        let Some(watcher) = watcher else {
            return Some("File watching unavailable. Use Refresh to rescan local usage.".into());
        };
        for root in watch_roots {
            let mut existing = root.clone();
            while !existing.exists() {
                if !existing.pop() {
                    break;
                }
            }
            if !watched.contains(&existing) {
                let mode = if existing == *root {
                    RecursiveMode::Recursive
                } else {
                    RecursiveMode::NonRecursive
                };
                if watcher.watch(&existing, mode).is_err() {
                    return Some("Cannot watch a usage folder. Use Refresh to rescan.".into());
                }
                watched.insert(existing);
            }
        }
        None
    };
    watcher_error = attach(&mut watcher, &mut watched, &watch_roots).or(watcher_error);
    // Watch before initial scan so appends during cold start are queued.
    provider.update_files(None, Utc::now());
    let bundled = Pricing::parse(include_str!("../../pricing.json")).expect("bundled pricing");
    let mut pricing = bundled.clone();
    let mut pricing_error = None;
    let mut pricing_dirty = true;
    let mut limits_due = Instant::now();
    let mut minute_due = Instant::now();
    let mut dirty = true;
    loop {
        let next = settings.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if next != current {
            if next.extra_roots.get(id) != current.extra_roots.get(id) {
                if let Some(watcher) = watcher.as_mut() {
                    for path in watched.drain() {
                        let _ = watcher.unwatch(&path);
                    }
                }
                provider = installed_providers(dirs::home_dir().unwrap_or_default()).remove(index);
                provider.set_extra_roots(next.extra_roots.get(id).cloned().unwrap_or_default());
                watch_roots = provider.roots().to_vec();
                if let Some(parent) = pricing_path.parent() {
                    watch_roots.push(parent.to_path_buf());
                }
                watcher_error = attach(&mut watcher, &mut watched, &watch_roots);
                provider.update_files(None, Utc::now());
            }
            current = next;
            limits_due = Instant::now();
            dirty = true;
        }
        if pricing_dirty {
            match fs::read_to_string(&pricing_path)
                .map_err(|_| "Cannot read pricing.json; bundled rates are in use.".into())
                .and_then(|s| Pricing::parse(&s))
            {
                Ok(value) => {
                    pricing = bundled.with_overrides(value);
                    pricing_error = None;
                }
                Err(error) => {
                    pricing = bundled.clone();
                    pricing_error = Some(error);
                }
            }
            pricing_dirty = false;
        }
        if dirty || Instant::now() >= minute_due {
            let mut snapshot = provider.scan_today(Utc::now(), &pricing);
            snapshot.messages.extend(watcher_error.clone());
            snapshot.messages.extend(pricing_error.clone());
            publish(
                &app,
                &shared,
                Snapshot {
                    providers: vec![snapshot],
                    updated_at: Utc::now(),
                    message: None,
                },
            );
            minute_due = Instant::now() + Duration::from_secs(60);
            dirty = false;
        }
        if Instant::now() >= limits_due {
            provider.refresh_limits();
            limits_due =
                Instant::now() + Duration::from_secs(u64::from(current.refresh_minutes) * 60);
            dirty = true;
            continue;
        }
        let timeout = minute_due
            .min(limits_due)
            .saturating_duration_since(Instant::now());
        if let Ok(work) = rx.recv_timeout(timeout) {
            let mut paths = HashSet::new();
            let mut rescan = overflow.swap(false, Ordering::Relaxed);
            let mut manual = false;
            let collect = |work,
                           paths: &mut HashSet<PathBuf>,
                           rescan: &mut bool,
                           manual: &mut bool| match work {
                Work::Files(list) => paths.extend(list),
                Work::Rescan => *rescan = true,
                Work::Refresh => *manual = true,
                Work::Configure => {}
            };
            collect(work, &mut paths, &mut rescan, &mut manual);
            // Coalesce a burst once; never poll transcript trees on the refresh timer.
            let debounce_end = Instant::now() + Duration::from_millis(200);
            while let Ok(work) =
                rx.recv_timeout(debounce_end.saturating_duration_since(Instant::now()))
            {
                collect(work, &mut paths, &mut rescan, &mut manual);
                if paths.len() > 2048 {
                    rescan = true;
                    break;
                }
                if Instant::now() >= debounce_end {
                    break;
                }
            }
            watcher_error = attach(&mut watcher, &mut watched, &watch_roots);
            paths.retain(|p| !own_output(p, pricing_path.parent()));
            pricing_dirty = manual || paths.contains(&pricing_path);
            let mut changed = rescan || manual || pricing_dirty;
            if rescan || manual {
                provider.update_files(None, Utc::now());
            } else {
                let relevant: Vec<_> = paths
                    .into_iter()
                    .filter(|p| {
                        provider
                            .roots()
                            .iter()
                            .any(|root| p.starts_with(root) || root.starts_with(p))
                    })
                    .collect();
                if !relevant.is_empty() {
                    provider.update_files(Some(&relevant), Utc::now());
                    changed = true;
                }
            }
            if manual {
                limits_due = Instant::now();
            }
            dirty = changed;
        }
    }
}

/// Host-owned lifecycle: no second Tauri app or startup registry entry.
pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let name = app_name();
    let config_dir = config_dir()?;
    fs::create_dir_all(&config_dir)?;
    let pricing_path = config_dir.join("pricing.json");
    if !pricing_path.exists() {
        fs::write(&pricing_path, include_str!("../../pricing.json"))?;
    }
    let open = MenuItem::with_id(app, "monitor-open", format!("Open {name}"), true, None::<&str>)?;
    let refresh_item =
        MenuItem::with_id(app, "monitor-refresh", "Refresh usage", true, None::<&str>)?;
    let avatar_item =
        MenuItem::with_id(app, "monitor-avatar", "Show / hide avatar", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &refresh_item, &avatar_item])?;
    TrayIconBuilder::with_id("meter")
        .icon(tray::icon(0, None, 64, true))
        .tooltip(&name)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "monitor-open" => tray::show(app),
            "monitor-refresh" => {
                for tx in &app.state::<State>().tx {
                    let _ = tx.try_send(Work::Refresh);
                }
            }
            "monitor-avatar" =>
            {
                #[cfg(windows)]
                if let Some(avatar) = app.try_state::<crate::avatar::Handle>() {
                    avatar.toggle();
                }
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(window) = app.try_state::<crate::popover::Handle>() { window.toggle(); }
            }
        })
        .build(app)?;
    #[cfg(windows)]
    if let Err(error) = crate::avatar::start(app.handle(), config_dir.join("avatar.json")) {
        eprintln!("Desktop avatar unavailable: {error}");
    }
    let shared = Arc::new(Mutex::new(None));
    let loaded = Settings::load(&config_dir.join("settings.json"));
    let settings_error = loaded.as_ref().err().cloned();
    let initial = loaded.unwrap_or_default();
    let settings = Arc::new(Mutex::new(initial));
    let channels: Vec<_> = (0..3).map(|_| mpsc::sync_channel(256)).collect();
    let senders = channels.iter().map(|(tx, _)| tx.clone()).collect();
    let alerts = fs::read(config_dir.join("alerts.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    app.manage(State {
        config_dir,
        snapshot: shared.clone(),
        tx: senders,
        settings: settings.clone(),
        alerts: Mutex::new(alerts),
        publication: Mutex::new(()),
        settings_error: Mutex::new(settings_error),
    });
    let popover = crate::popover::start(app.handle().clone()).map_err(std::io::Error::other)?;
    app.manage(popover);
    for (index, (provider, (tx, rx))) in
        installed_providers(dirs::home_dir().unwrap_or_default())
            .into_iter()
            .zip(channels)
            .enumerate()
    {
        let handle = app.handle().clone();
        let shared = shared.clone();
        let pricing_path = pricing_path.clone();
        let settings = settings.clone();
        std::thread::Builder::new()
            .name("usage-watch".into())
            .spawn(move || {
                run_worker(
                    handle,
                    shared,
                    (tx, rx),
                    pricing_path,
                    provider,
                    index,
                    settings,
                )
            })?;
    }

    Ok(())
}

pub fn shutdown(app: &tauri::AppHandle) {
    #[cfg(windows)]
    {
        if let Some(window) = app.try_state::<crate::popover::Handle>() { window.close(); }
        if let Some(avatar) = app.try_state::<crate::avatar::Handle>() { avatar.close(); }
    }
}

pub fn config_dir() -> Result<PathBuf, String> {
    dirs::config_dir().map(|p| p.join("cipherManager/monitor")).ok_or("Monitor configuration directory unavailable.".into())
}

pub fn snapshot(app: &tauri::AppHandle) -> Result<Option<Snapshot>, String> {
    let state = app.try_state::<State>().ok_or("Monitor did not start. Restart CipherManager.")?;
    let selected = get_settings(state.clone()).providers;
    let mut snapshot = get_snapshot(state);
    if let Some(snapshot) = snapshot.as_mut() {
        snapshot.providers.retain(|p| selected.contains(&p.id));
    }
    Ok(snapshot)
}

pub fn control(app: &tauri::AppHandle, action: &str) -> Result<(), String> {
    let state = app.try_state::<State>().ok_or("Monitor did not start. Restart CipherManager.")?;
    match action {
        "refresh" => refresh(state),
        "open" => tray::show(app),
        "avatar" => {
            #[cfg(windows)]
            app.try_state::<crate::avatar::Handle>().ok_or("Desktop avatar unavailable.")?.toggle();
            #[cfg(not(windows))]
            return Err("The desktop avatar requires Windows.".into());
        }
        _ => return Err("Unknown Monitor action.".into()),
    }
    Ok(())
}

/// The local server reads only this fixed aggregate cache, without credentials.
pub fn cached_snapshot() -> Result<Option<Snapshot>, String> {
    let path = config_dir()?.join("snapshot.json");
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(|_| "Monitor snapshot is unreadable. Refresh it in the desktop app.".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("Cannot read the Monitor snapshot.".into()),
    }
}
