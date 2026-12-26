//! CipherDeck — calendar + tasks, folded into cipherManager. Fetches published
//! ICS calendar feeds and Asana tasks, falling back to sample data whenever a
//! feed is missing or unreachable. The pure dashboard logic (up-next, buckets,
//! stats) lives on the frontend so the countdown stays live.

pub mod model;

mod asana;
mod ics;
mod recur;
mod sample;

use model::Dashboard;

/// What to fetch — supplied by the frontend (stored in local settings).
#[derive(Default)]
pub struct DeckConfig {
    pub ics_urls: Vec<String>,
    pub asana_token: String,
    pub asana_project: String,
    pub asana_workspace: String,
}

impl DeckConfig {
    /// True when nothing is configured — the caller should show sample data.
    pub fn is_empty(&self) -> bool {
        self.asana_token.trim().is_empty()
            && self.ics_urls.iter().all(|u| u.trim().is_empty())
    }
}

/// A ready-to-show sample dashboard.
pub fn sample_dashboard() -> Dashboard {
    sample::dashboard()
}

/// Full detail for one task (description, comments, subtasks, attachments).
pub fn task_detail(token: &str, gid: &str) -> Result<model::TaskDetail, String> {
    asana::fetch_task_detail(&crate::secrets::resolve_secrets(token), gid)
}

/// The latest `per` comments for each of the given task gids.
pub fn task_comments(token: &str, gids: &[String], per: usize) -> Vec<model::TaskComments> {
    asana::fetch_task_comments(&crate::secrets::resolve_secrets(token), gids, per)
}

/// Fetch everything the config points at. Always returns a usable dashboard,
/// falling back to sample data per-feed.
pub fn fetch(cfg: &DeckConfig) -> Dashboard {
    let mut notes = Vec::new();

    // ---- Calendar (ICS) ----
    let mut events = Vec::new();
    let mut events_live = false;
    for url in cfg.ics_urls.iter().filter(|u| !u.trim().is_empty()) {
        match ics::fetch_events(url.trim()) {
            Ok(mut evs) => {
                events.append(&mut evs);
                events_live = true;
            }
            Err(e) => notes.push(format!("Calendar feed failed: {e}")),
        }
    }

    // ---- Tasks (Asana) ----
    let mut tasks = Vec::new();
    let mut tasks_live = false;
    if !cfg.asana_token.trim().is_empty() {
        match asana::fetch_tasks(cfg.asana_token.trim(), &cfg.asana_project, &cfg.asana_workspace) {
            Ok(mut ts) => {
                tasks.append(&mut ts);
                tasks_live = true;
            }
            Err(e) => notes.push(format!("Asana fetch failed: {e}")),
        }
    }

    // ---- Demo data: only for a side that was never configured. A configured
    // feed that failed stays empty — fake meetings passed for the real calendar
    // (reminders, auto-record, the phone, the cloud snapshot) when it didn't.
    let calendar_configured = cfg.ics_urls.iter().any(|u| !u.trim().is_empty());
    let tasks_configured = !cfg.asana_token.trim().is_empty();
    if !calendar_configured {
        events = sample::events();
    }
    if !tasks_configured {
        tasks = sample::tasks();
    }

    events.sort_by_key(|e| e.start);
    tasks.sort_by_key(|t| t.due);

    let live = events_live || tasks_live;
    let state = |live: bool, configured: bool| match (live, configured) {
        (true, _) => "live",
        (false, true) => "unavailable",
        (false, false) => "sample",
    };
    let source = format!(
        "Calendar {} · {} tasks",
        state(events_live, calendar_configured),
        state(tasks_live, tasks_configured)
    );

    Dashboard { events, tasks, source, live, events_live, tasks_live, notes }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_calendar_never_shows_sample_events() {
        // Nothing listens on port 1, so the fetch fails like a dead feed.
        let d = fetch(&DeckConfig {
            ics_urls: vec!["http://127.0.0.1:1/calendar.ics".into()],
            ..Default::default()
        });
        assert!(d.events.is_empty(), "fake meetings shown for a failed feed: {:?}", d.events.iter().map(|e| &e.title).collect::<Vec<_>>());
        assert!(!d.events_live);
        assert!(d.notes.iter().any(|n| n.starts_with("Calendar feed failed")));
        // Asana was never configured, so its demo tasks still show.
        assert!(!d.tasks.is_empty());
        assert!(!d.live);
        assert_eq!(d.source, "Calendar unavailable · sample tasks");
    }

    #[test]
    fn nothing_configured_is_still_the_demo() {
        let d = fetch(&DeckConfig::default());
        assert!(!d.events.is_empty() && !d.tasks.is_empty());
        assert!(!d.live && !d.events_live && !d.tasks_live);
        assert!(d.notes.is_empty());
    }
}
