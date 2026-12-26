//! Bounded, disposable graph evidence for the main desktop window only.
//! No raw observations, filesystem origins or provider identifiers cross IPC.
use super::{
    checkpoint, knowledge,
    policy::Policy,
    sources::{digest, Agenda},
    store::Store,
    Change, Error, Event, Result,
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

impl Change {
    pub(super) fn is_view_edit(&self) -> bool {
        matches!(
            self,
            Self::ProjectLink { .. }
                | Self::DismissMemory { .. }
                | Self::RestoreMemories
                | Self::HideToday { .. }
                | Self::RestoreToday
                | Self::AiLinks { .. }
                | Self::HideMatch { .. }
                | Self::ProjectDependency { .. }
        )
    }
}

#[derive(Serialize)]
pub(super) struct Task {
    id: String,
    title: String,
    due: i64,
    #[serde(rename = "fetchedAt")]
    fetched_at: i64,
}

pub(super) fn tasks(p: &Policy, agenda: &Agenda, now: i64) -> Vec<Task> {
    if !p.enabled("tasks") {
        return Vec::new();
    }
    agenda
        .items
        .iter()
        .filter(|a| {
            a.source == "tasks" && (0..=600_000).contains(&now.saturating_sub(a.fetched_at))
        })
        .filter_map(|a| {
            let id = digest(&format!("tasks:{}", a.id));
            if p.deck_deferrals
                .get(&id)
                .is_some_and(|t| t.is_none_or(|until| until > now))
            {
                return None;
            }
            Some(Task {
                id,
                title: a.title.clone(),
                due: a.at,
                fetched_at: a.fetched_at,
            })
        })
        .take(250)
        .collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Point {
    checkpoint: String,
    source: String,
    kind: String,
    at: i64,
    text: String,
    file_key: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct History {
    points: Vec<Point>,
    decisions: Vec<knowledge::Hit>,
    limited: bool,
}

pub(super) fn history(store: &Store, revision: u64, now: i64) -> Result<History> {
    let p = store.policy(now)?;
    if p.paused || p.revision != revision {
        return Err(Error::Conflict);
    }
    let work = store.checkpoints()?;
    let mut by_project = BTreeMap::<&str, Vec<_>>::new();
    for c in &work {
        if !c.dismissed && !c.relinked {
            if let Some(id) = &c.project_id {
                by_project.entry(id).or_default().push(c);
            }
        }
    }
    let mut decisions = store.lookup(
        "",
        knowledge::Scope {
            cross_project: true,
            ..Default::default()
        },
        now,
    )?;
    decisions.retain(|d| {
        matches!(d.kind, knowledge::Kind::Decision)
            && d.project_id.is_some()
            && d.sources.iter().all(|s| {
                p.enabled(&s.source)
                    && work
                        .iter()
                        .any(|c| c.id == s.id && !c.dismissed && c.project_id == d.project_id)
            })
    });
    let mut limited = decisions.len() > 256;
    decisions.truncate(256);
    let mut points = vec![];
    let mut seen = BTreeSet::new();
    let start = now.saturating_sub(i64::from(p.retention_days.min(30)) * 86_400_000);
    // Keep the last observation of each kind per objective per four hours.
    // File saves also distinguish canonical identities, never just basenames.
    let mut stmt = store.db.prepare(
        "SELECT payload FROM events WHERE at BETWEEN ? AND ? AND source IN
         ('codex','claude','antigravity','missions','files','foreground','git')
         ORDER BY at DESC,event_key LIMIT 4097",
    )?;
    let rows = stmt.query_map([start, now], |r| r.get::<_, String>(0))?;
    for (n, row) in rows.enumerate() {
        if n == 4096 || points.len() == 1200 {
            limited = true;
            break;
        }
        let event: Event = serde_json::from_str(&row?)?;
        let [project] = event.project_hints.as_slice() else {
            continue;
        };
        if !p.enabled(&event.source)
            || event.origins.iter().any(|path| p.excludes(path))
            || !matches!(
                event.kind.as_str(),
                "user"
                    | "answer"
                    | "save"
                    | "focus"
                    | "head"
                    | "goal"
                    | "plan"
                    | "review"
                    | "accepted"
                    | "failed"
            )
        {
            continue;
        }
        let Some(candidates) = by_project.get(project.as_str()) else {
            continue;
        };
        let stream = checkpoint::stream(&event);
        let Some(c) = candidates.iter().find(|c| c.covers(&stream, event.at)) else {
            continue;
        };
        let file_key = matches!(event.source.as_str(), "files" | "foreground")
            .then(|| digest(&event.native_id));
        if !seen.insert((
            &c.id,
            event.kind.clone(),
            file_key.clone(),
            event.at / 14_400_000,
        )) {
            continue;
        }
        points.push(Point {
            checkpoint: c.id.clone(),
            source: event.source,
            kind: event.kind,
            at: event.at,
            text: event.evidence.chars().take(160).collect(),
            file_key,
        });
    }
    Ok(History {
        points,
        decisions,
        limited,
    })
}
