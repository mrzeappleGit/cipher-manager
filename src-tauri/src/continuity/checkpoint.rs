//! A revision holds bounded facts with deletion keys, never a transcript.
//! Corrections are a separate layer so automated results cannot overwrite them.
use super::{
    knowledge::Citation,
    policy::{matches_origin, origin_keys, Key, Policy},
    sources::digest,
    store::Store,
    Error, Event, Result, Scope,
};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Fact {
    pub(super) text: String,
    pub(super) source: String,
    pub(super) kind: String,
    pub(super) local_ref: String,
    pub(super) at: i64,
    pub(super) provenance: String,
    pub(super) confidence: String,
}

impl Fact {
    fn inferred(&self, text: &str) -> Self {
        Self {
            text: text.to_owned(),
            provenance: "inferred".into(),
            confidence: "low".into(),
            ..self.clone()
        }
    }

    fn manual(text: &str, at: i64) -> Self {
        Self {
            text: text.into(),
            source: "user".into(),
            kind: "correction".into(),
            local_ref: String::new(),
            at,
            provenance: "userConfirmed".into(),
            confidence: "high".into(),
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Checkpoint {
    pub(super) id: String,
    pub(super) revision: u64,
    pub(super) project_id: Option<String>,
    pub(super) project_label: Option<String>,
    pub(super) relinked: bool,
    pub(super) goal: Option<Fact>,
    pub(super) outcome: Option<Fact>,
    pub(super) unfinished: Option<Fact>,
    pub(super) blocker: Option<Fact>,
    pub(super) action: Fact,
    pub(super) latest: Fact,
    pub(super) last_user_at: Option<i64>,
    pub(super) pinned: bool,
    pub(super) dismissed: bool,
    pub(super) done: bool,
    pub(super) completed_at: Option<i64>,
    pub(super) waiting: bool,
    pub(super) later_until: Option<i64>,
    pub(super) conflict: bool,
    #[serde(skip)]
    state: State,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum Correction {
    Pin { pinned: bool },
    Done { done: bool },
    Dismiss { dismissed: bool },
    Later { until: Option<i64> },
    Waiting { text: String },
    Replace { text: String },
    Relink { project_id: String },
    Split { at: i64 },
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
struct Signal {
    fact: Fact,
    projects: Vec<String>,
    #[serde(default)]
    project_label: Option<String>,
    origins: BTreeSet<Key>,
    key: Key,
    indivisible: bool,
}

// Use only the verified cwd already checked by Scan::stage. Never scan
// additional providers to resolve an opaque ID or infer a match by name.
fn project_label(event: &Event) -> Option<String> {
    let [id] = event.project_hints.as_slice() else {
        return None;
    };
    let path = event
        .origins
        .iter()
        .map(std::path::Path::new)
        .find(|p| p.is_absolute() && &super::sources::project(p) == id)?;
    let name = path.file_name()?.to_str()?;
    Some(
        match path
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|s| s.to_str())
        {
            Some(parent) => format!("{parent} / {name}"),
            None => name.to_owned(),
        },
    )
}

impl Signal {
    // Providers can date several changes to the same millisecond. Failure
    // wins over acceptance on a tie, then the opaque event key breaks ties.
    fn order(&self) -> (i64, bool, Key) {
        (self.fact.at, self.fact.kind == "failed", self.key)
    }
}

#[derive(Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
struct State {
    stream: String,
    start: i64,
    end: Option<i64>,
    signals: BTreeMap<String, Signal>,
    mapping: Option<(i64, String)>,
    pinned: Option<i64>,
    dismissed: Option<i64>,
    done: Option<(i64, bool)>,
    later: Option<(i64, i64)>,
    waiting: Option<Fact>,
    replacement: Option<Fact>,
}

// Do not merge unrelated sessions even within one verified root. Workspace
// changes summarize the project, never an arbitrary mission in that project.
pub(super) fn stream(event: &Event) -> String {
    match event.source.as_str() {
        "git" | "files" if event.project_hints.len() == 1 => {
            digest(&format!("workspace:{}", event.project_hints[0]))
        }
        "tasks" | "calendar" => digest(&format!("{}:{}", event.source, event.native_id)),
        _ => digest(&format!("{}:{}", event.source, event.local_ref)),
    }
}

pub(super) fn explicit_step(text: &str) -> Option<&str> {
    for line in text.lines().rev() {
        let Some((label, text)) = line.split_once(':') else {
            continue;
        };
        if matches!(
            label.trim().to_ascii_lowercase().as_str(),
            "next" | "next step" | "follow-up"
        ) && !text.trim().is_empty()
        {
            return Some(text.trim());
        }
    }
    None
}

fn next_step(fact: &Fact) -> Option<Fact> {
    Some(Fact {
        text: explicit_step(&fact.text)?.into(),
        ..fact.clone()
    })
}

impl State {
    fn contains(&self, at: i64) -> bool {
        self.start <= at && self.end.is_none_or(|end| at < end)
    }
    fn id(&self) -> String {
        digest(&format!("{}:{}", self.stream, self.start))
    }
    fn retain_latest(&mut self, slot: String, signal: Signal) {
        if self
            .signals
            .get(&slot)
            .is_none_or(|old| signal.order() > old.order())
        {
            self.signals.insert(slot, signal);
        }
    }

    fn ingest(&mut self, event: &Event) {
        let slot = match event.kind.as_str() {
            "focus" => "focus",
            "user" | "goal" => "goal",
            "plan" | "review" => "pending",
            "failed" | "accepted" => "result",
            _ => "observation",
        };
        if self.signals.get(slot).is_some_and(|s| s.fact.at > event.at) {
            return;
        }
        // Preserve the final explicit action even on a long answer.
        let mut fact = Fact {
            text: event.evidence.clone(),
            source: event.source.clone(),
            kind: event.kind.clone(),
            local_ref: event.local_ref.clone(),
            at: event.at,
            provenance: "observed".into(),
            confidence: "high".into(),
        };
        if event.kind == "suggestion" {
            fact = fact.inferred(&event.evidence);
        }
        if fact.text.chars().count() > 192 {
            let next = next_step(&fact);
            fact.text = fact.text.chars().take(160).collect();
            fact.text.push('…');
            if let Some(next) = next {
                fact.text.push_str("\nNext: ");
                fact.text.extend(next.text.chars().take(128));
            }
        }
        let signal = Signal {
            fact,
            projects: event.project_hints.clone(),
            project_label: project_label(event),
            origins: origin_keys(event),
            key: event.key().expect("string tuple"),
            indivisible: event.indivisible,
        };
        self.retain_latest(slot.into(), signal);
    }

    fn view(self, revision: u64) -> Checkpoint {
        let get = |slot: &str| self.signals.get(slot).map(|s| s.fact.clone());
        let latest = self
            .signals
            .values()
            .max_by_key(|s| s.order())
            .unwrap()
            .fact
            .clone();
        let projects: BTreeSet<_> = self.signals.values().flat_map(|s| &s.projects).collect();
        let project_id = self
            .mapping
            .as_ref()
            .map(|(_, p)| p.clone())
            .or_else(|| (projects.len() == 1).then(|| (*projects.first().unwrap()).clone()));
        let goal = get("goal");
        let last_user_at = goal
            .as_ref()
            .filter(|f| f.kind == "user")
            .map(|f| f.at)
            .max(get("focus").map(|f| f.at));
        let pending = get("pending");
        let result = get("result");
        let outcome = [get("observation"), result.clone()]
            .into_iter()
            .flatten()
            .max_by_key(|f| f.at);
        let accepted = result
            .as_ref()
            .filter(|f| f.kind == "accepted")
            .map_or(0, |f| f.at);
        let failed = result.filter(|f| f.kind == "failed");
        let step = pending.filter(|f| f.at > accepted);
        let mut done = accepted > 0
            && step.is_none()
            && goal.as_ref().is_none_or(|g| g.at <= accepted)
            && self.replacement.is_none()
            && self.waiting.is_none();
        let follow_up = [goal.as_ref(), outcome.as_ref()]
            .into_iter()
            .flatten()
            .filter(|f| {
                f.at > accepted
                    && f.at >= last_user_at.unwrap_or(0)
                    && matches!(f.kind.as_str(), "answer" | "user")
            })
            .filter_map(next_step)
            .max_by_key(|f| f.at);
        let mut conflict = false;
        if let Some((at, value)) = self.done {
            conflict = value
                && [
                    failed.as_ref(),
                    step.as_ref(),
                    goal.as_ref(),
                    follow_up.as_ref(),
                ]
                .into_iter()
                .flatten()
                .any(|f| f.at > at)
                || !value && accepted > at;
            done = value;
        }
        let mut unfinished = [
            outcome.as_ref().filter(|f| f.kind == "suggestion").cloned(),
            step,
            follow_up,
            failed
                .as_ref()
                .map(|f| f.inferred(&format!("Investigate: {}", f.text))),
        ]
        .into_iter()
        .flatten()
        .max_by_key(|f| f.at);
        if let Some(edit) = &self.replacement {
            conflict |= unfinished
                .as_ref()
                .is_some_and(|f| f.at > edit.at && f.text != edit.text)
                || accepted > edit.at;
            unfinished = Some(edit.clone());
        }
        if let Some(block) = &self.waiting {
            conflict |= accepted > block.at;
        }
        let action = unfinished
            .clone()
            .unwrap_or_else(|| latest.inferred("Next step unknown"));
        Checkpoint {
            id: self.id(),
            revision,
            project_label: self.signals.values().find_map(|s| {
                (s.projects.first() == project_id.as_ref())
                    .then(|| s.project_label.clone())
                    .flatten()
            }),
            relinked: self.mapping.is_some(),
            project_id,
            goal,
            outcome,
            unfinished,
            action,
            blocker: self.waiting.clone().or(failed),
            latest,
            last_user_at,
            pinned: self.pinned.is_some(),
            dismissed: self.dismissed.is_some(),
            done,
            completed_at: if done && !conflict {
                self.done
                    .map(|(at, _)| at)
                    .or_else(|| (accepted > 0).then_some(accepted))
            } else {
                None
            },
            waiting: self.waiting.is_some(),
            later_until: self.later.map(|(_, t)| t),
            conflict,
            state: self,
        }
    }
}

/// Each call covers one already routed objective and at least one signal.
pub(super) fn reduce(previous: Option<Checkpoint>, events: &[Event]) -> Checkpoint {
    let mut state = previous.map(|c| c.state).unwrap_or_else(|| State {
        stream: stream(&events[0]),
        ..State::default()
    });
    for event in events {
        state.ingest(event);
    }
    state.view(0)
}

fn records(db: &Connection, stream: Option<&str>, history: bool) -> Result<Vec<(u64, State)>> {
    // Use the stream index when a batch only touched a few objectives.
    let filter = if stream.is_some() {
        "c.stream=?1"
    } else {
        "?1 IS NULL"
    };
    let mut stmt = db.prepare(&format!(
        "SELECT revision,data FROM checkpoints AS c
        WHERE {filter}
        AND (?2 OR c.revision=(SELECT max(revision) FROM checkpoints WHERE id=c.id))
        ORDER BY revision DESC"
    ))?;
    let rows = stmt.query_map(params![stream, history], |r| {
        Ok((r.get(0)?, r.get::<_, String>(1)?))
    })?;
    rows.map(|r| {
        let (revision, data) = r?;
        Ok((revision, serde_json::from_str(&data)?))
    })
    .collect()
}

impl Store {
    pub(super) fn checkpoints(&self) -> Result<Vec<Checkpoint>> {
        current(&self.db)
    }
}

pub(super) fn current(db: &Connection) -> Result<Vec<Checkpoint>> {
    let mut items: Vec<_> = records(db, None, false)?
        .into_iter()
        .map(|(revision, state)| state.view(revision))
        .collect();
    Store::project_decisions(db, &mut items)?;
    Ok(items)
}

impl Checkpoint {
    pub(super) fn covers(&self, stream: &str, at: i64) -> bool {
        self.state.stream == stream && self.state.contains(at)
    }

    // A goal, result or next step can come from different signals. Check
    // every signal in the objective, including the original project hints.
    pub(super) fn draft_citations(
        &self,
        db: &Connection,
        scope: &super::grants::GrantScope,
        policy: &Policy,
    ) -> Result<Vec<Citation>> {
        let mut exists = db.prepare(
            "SELECT payload FROM events WHERE event_key=? AND source=? AND at=?
             AND revision=json_extract(payload,'$.revision')",
        )?;
        self.state
            .signals
            .values()
            .map(|s| {
                if self.project_id.as_ref() != Some(&scope.project_id)
                    || !(s.projects.as_slice() == std::slice::from_ref(&scope.project_id)
                        || self.relinked && s.projects.is_empty())
                    || !scope.sources.contains(&s.fact.source)
                    || s.fact.source == "calendar"
                {
                    return Err(Error::Conflict);
                }
                let payload: Option<String> = exists
                    .query_row(params![s.key, s.fact.source, s.fact.at], |r| r.get(0))
                    .optional()?;
                let event: Event = serde_json::from_str(&payload.ok_or(Error::Conflict)?)?;
                if event.key()? != s.key
                    || (matches!(event.source.as_str(), "notes" | "meetings")
                        && !super::notes::current(policy, &event))
                {
                    return Err(Error::Conflict);
                }
                // Older mission checkpoints may have inherited an unrelated cwd.
                if event.source == "missions"
                    && !event
                        .origins
                        .iter()
                        .filter_map(|o| o.strip_prefix("projects/"))
                        .map(|id| digest(&format!("project:{id}")))
                        .eq([scope.project_id.clone()])
                {
                    return Err(Error::Conflict);
                }
                Ok(Citation {
                    key: s.key,
                    stream: self.state.stream.clone(),
                    origins: s.origins.clone(),
                    projects: s.projects.clone(),
                    indivisible: s.indivisible,
                    at: s.fact.at,
                    project_id: scope.project_id.clone(),
                    source: s.fact.source.clone(),
                    mapped_at: self.state.mapping.as_ref().map(|(at, _)| *at),
                })
            })
            .collect()
    }

    // Never use a relink to import a different project's evidence into a grant.
    pub(super) fn grant_sources(&self) -> BTreeSet<String> {
        self.state
            .signals
            .values()
            .filter(|signal| {
                self.project_id.as_ref().is_some_and(|id| {
                    signal.projects.as_slice() == std::slice::from_ref(id)
                        || (self.relinked && signal.projects.is_empty())
                })
            })
            .map(|signal| signal.fact.source.clone())
            .collect()
    }

    // Pins and other controls create new revisions. A repeated instruction
    // from a different event must not inherit an old decision.
    fn action_signal(&self) -> Option<&Signal> {
        self.state
            .signals
            .values()
            .find(|s| s.fact.at == self.action.at && s.fact.kind == self.action.kind)
    }

    pub(super) fn action_from(&self, key: Key) -> bool {
        self.action_signal().is_some_and(|s| s.key == key)
    }
}

pub(super) fn project_sources(db: &Connection, project: &str) -> Result<BTreeSet<String>> {
    Ok(records(db, None, false)?
        .into_iter()
        .map(|(revision, state)| state.view(revision))
        .filter(|c| c.project_id.as_deref() == Some(project))
        .flat_map(|c| c.grant_sources())
        .collect())
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct GoalRef {
    at: i64,
    pub(super) proof: String,
}

#[derive(Serialize)]
pub(crate) struct MemoryGoal {
    checkpoint: String,
    source: String,
    text: String,
    pub(super) goal: GoalRef,
}

// Keep provider identifiers, paths and deletion keys inside the native store.
fn goal_ref(e: &Event) -> Result<GoalRef> {
    Ok(GoalRef {
        at: e.at,
        proof: digest(&format!("memory:{:?}", e.key()?)),
    })
}

fn eligible_goal(c: &Checkpoint, e: &Event, p: &Policy, now: i64) -> bool {
    !c.dismissed
        && !c.relinked
        && !c.conflict
        && c.later_until.is_none_or(|t| t <= now)
        && matches!(e.source.as_str(), "codex" | "claude" | "antigravity")
        && e.kind == "user"
        && e.evidence.chars().count() <= 192
        && e.at >= now.saturating_sub(i64::from(p.retention_days.min(30)) * 86_400_000)
        && p.allows_context_revision(e, Some(e.at))
        && c.project_id
            .as_ref()
            .is_some_and(|id| e.project_hints.as_slice() == std::slice::from_ref(id))
        && c.covers(&stream(e), e.at)
}

// Read only while the user opens memory. An earlier preference still counts
// when the latest message in a conversation was just "go ahead".
pub(super) fn memory_goals(
    store: &Store,
    project: Option<&str>,
    revision: u64,
    now: i64,
) -> Result<Vec<MemoryGoal>> {
    let p = store.policy(now)?;
    if p.paused || p.revision != revision {
        return Err(Error::Conflict);
    }
    let work = store.checkpoints()?;
    let mut sessions = BTreeMap::<&str, Vec<_>>::new();
    for c in &work {
        if project.is_none() || c.project_id.as_deref() == project {
            sessions.entry(&c.state.stream).or_default().push(c);
        }
    }
    let mut stmt = store.db.prepare(
        "SELECT payload FROM events WHERE at BETWEEN ? AND ? AND source IN ('codex','claude','antigravity')
         AND json_extract(payload,'$.kind')='user' ORDER BY at DESC,event_key LIMIT 4096")?;
    let start = now.saturating_sub(i64::from(p.retention_days.min(30)) * 86_400_000);
    let mut goals = vec![];
    for row in stmt.query_map([start, now], |r| r.get::<_, String>(0))? {
        let e: Event = serde_json::from_str(&row?)?;
        let Some(group) = sessions.get(stream(&e).as_str()) else {
            continue;
        };
        if let Some(c) = group.iter().find(|c| eligible_goal(c, &e, &p, now)) {
            goals.push(MemoryGoal {
                checkpoint: c.id.clone(),
                goal: goal_ref(&e)?,
                text: e.evidence,
                source: e.source,
            });
            if goals.len() == 1024 {
                break;
            }
        }
    }
    Ok(goals)
}

// Freeze the deletion keys of exactly the observed fact shown in the
// confirmation picker. A later revision must never redirect the citation.
pub(super) fn citation(
    db: &Connection,
    id: &str,
    revision: u64,
    decision: Option<&str>,
    goal: Option<&GoalRef>,
    now: i64,
) -> Result<(Citation, Option<Citation>)> {
    let data: Option<String> = db
        .query_row(
            "SELECT data FROM checkpoints WHERE id=?1 AND revision=?2
         AND revision=(SELECT max(revision) FROM checkpoints WHERE id=?1)",
            params![id, revision],
            |r| r.get(0),
        )
        .optional()?;
    let state: State = serde_json::from_str(&data.ok_or(Error::Conflict)?)?;
    let c = state.view(revision);
    // A learned preference must follow the actual user message through
    // retention and forgetting, even when an assistant answered later.
    let project_id = c.project_id.as_ref().ok_or(Error::Conflict)?;
    if let Some(goal) = goal {
        let policy = Policy::read(db, now)?;
        let mut stmt = db.prepare("SELECT payload FROM events WHERE at=?")?;
        for row in stmt.query_map([goal.at], |r| r.get::<_, String>(0))? {
            let e: Event = serde_json::from_str(&row?)?;
            if eligible_goal(&c, &e, &policy, now) && goal_ref(&e)?.proof == goal.proof {
                return Ok((
                    Citation {
                        key: e.key()?,
                        stream: c.state.stream.clone(),
                        origins: origin_keys(&e),
                        projects: e.project_hints,
                        indivisible: e.indivisible,
                        at: e.at,
                        source: e.source,
                        project_id: project_id.clone(),
                        mapped_at: None,
                    },
                    None,
                ));
            }
        }
        return Err(Error::Conflict);
    }
    let signal = c
        .state
        .signals
        .values()
        .max_by_key(|s| s.order())
        .ok_or(Error::Conflict)?;
    let freeze = |signal: &Signal| Citation {
        key: signal.key,
        stream: c.state.stream.clone(),
        origins: signal.origins.clone(),
        projects: signal.projects.clone(),
        indivisible: signal.indivisible,
        at: signal.fact.at,
        project_id: project_id.clone(),
        source: signal.fact.source.clone(),
        mapped_at: c.state.mapping.as_ref().map(|(at, _)| *at),
    };
    // The picker shows the latest observation. A matching scoped decision
    // can also depend on a different signal, such as a plan before an exit.
    let action = c.action_signal().filter(|s| {
        s.key != signal.key
            && c.action.provenance == "observed"
            && decision == Some(c.action.text.as_str())
    });
    Ok((freeze(signal), action.map(freeze)))
}

fn save(tx: &Transaction, state: &State) -> Result<()> {
    let id = state.id();
    tx.execute(
        "INSERT INTO checkpoints(id,stream,data) VALUES(?,?,?)",
        params![id, state.stream, serde_json::to_string(state)?],
    )?;
    tx.execute(
        "DELETE FROM checkpoints WHERE id=?1 AND revision NOT IN
        (SELECT revision FROM checkpoints WHERE id=?1 ORDER BY revision DESC LIMIT 10)",
        [id],
    )?;
    Ok(())
}

pub(super) fn update(tx: &Transaction, events: Vec<Event>) -> Result<()> {
    let mut groups = BTreeMap::<String, Vec<Event>>::new();
    for event in events {
        // Deck items participate via the live agenda with its own dates.
        if !matches!(event.source.as_str(), "tasks" | "calendar") {
            groups.entry(stream(&event)).or_default().push(event);
        }
    }
    for (key, mut group) in groups {
        group.sort_by_key(|e| e.at);
        let states = records(tx, Some(&key), false)?;
        while let Some(first) = group.first() {
            let start = states
                .iter()
                .filter_map(|(_, s)| s.end)
                .filter(|&t| t <= first.at)
                .max()
                .unwrap_or_default();
            let previous = states
                .iter()
                .find(|(_, s)| s.contains(first.at))
                .map(|(_, s)| s);
            let end = previous.as_ref().and_then(|s| s.end).or_else(|| {
                states
                    .iter()
                    .map(|(_, s)| s.start)
                    .filter(|&t| t > first.at)
                    .min()
            });
            let n = group.partition_point(|e| end.is_none_or(|t| e.at < t));
            let mut current = reduce(previous.cloned().map(|s| s.view(0)), &group[..n]).state;
            if previous.is_none() {
                current.start = start;
            }
            current.end = end;
            if previous != Some(&current) {
                save(tx, &current)?;
            }
            group.drain(..n);
        }
    }
    Ok(())
}

fn raw(tx: &Transaction) -> Result<Vec<(Key, Event)>> {
    let mut stmt = tx.prepare("SELECT event_key,payload FROM events ORDER BY at,event_key")?;
    let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get::<_, String>(1)?)))?;
    rows.map(|r| {
        let (key, data) = r?;
        Ok((key, serde_json::from_str(&data)?))
    })
    .collect()
}

pub(super) fn correct(tx: &Transaction, id: &str, edit: Correction, now: i64) -> Result<()> {
    let mut state = records(tx, None, false)?
        .into_iter()
        .map(|(_, s)| s)
        .find(|s| s.id() == id)
        .ok_or(Error::Conflict)?;
    let text = |s: &str| -> Result<Fact> {
        let s = s.trim();
        if s.is_empty() || s.chars().count() > 512 {
            return Err(Error::InvalidControl);
        }
        Ok(Fact::manual(&crate::secrets::redact(s), now))
    };
    match edit {
        Correction::Pin { pinned } => state.pinned = pinned.then_some(now),
        Correction::Dismiss { dismissed } => state.dismissed = dismissed.then_some(now),
        Correction::Done { done } => state.done = Some((now, done)),
        Correction::Later { until } if until.is_none_or(|t| t > now) => {
            state.later = until.map(|t| (now, t))
        }
        Correction::Waiting { text: s } => {
            state.waiting = if s.is_empty() { None } else { Some(text(&s)?) }
        }
        Correction::Replace { text: s } => {
            state.replacement = if s.is_empty() { None } else { Some(text(&s)?) };
        }
        Correction::Relink { project_id }
            if !project_id.trim().is_empty()
                && project_id.len() <= 256
                && crate::secrets::redact(&project_id) == project_id =>
        {
            state.mapping = Some((now, project_id));
        }
        // An explicit boundary in one session. Keep corrections on its
        // original objective and route subsequent messages to the new one.
        Correction::Split { at } if at > state.start && state.contains(at) && at <= now => {
            let mut other = State {
                stream: state.stream.clone(),
                start: at,
                end: state.end,
                mapping: state.mapping.clone(),
                ..State::default()
            };
            state.end = Some(at);
            state.signals.retain(|kind, s| {
                if s.fact.at >= at {
                    other.signals.insert(kind.clone(), s.clone());
                    false
                } else {
                    true
                }
            });
            for (_, e) in raw(tx)? {
                if stream(&e) == state.stream {
                    if state.contains(e.at) {
                        state.ingest(&e)
                    } else if other.contains(e.at) {
                        other.ingest(&e)
                    }
                }
            }
            if state.signals.is_empty() || other.signals.is_empty() {
                return Err(Error::InvalidControl);
            }
            // Mixed history cannot remain attached to the original after
            // the new objective is relinked or forgotten independently.
            for (revision, old) in records(tx, Some(&state.stream), true)? {
                if old.id() == id && old.signals.values().any(|s| s.fact.at >= at) {
                    tx.execute("DELETE FROM checkpoints WHERE revision=?", [revision])?;
                }
            }
            save(tx, &other)?;
        }
        _ => return Err(Error::InvalidControl),
    }
    save(tx, &state)
}

impl State {
    fn remove(&mut self, scope: &Scope, policy: &mut Policy) {
        if let Scope::Project { id } = scope {
            self.mapping = self.mapping.take().filter(|(_, p)| p != id);
        }
        if let Scope::Time { start, end } = scope {
            let hit = |at: i64| (*start..*end).contains(&at);
            self.pinned = self.pinned.filter(|&at| !hit(at));
            self.dismissed = self.dismissed.filter(|&at| !hit(at));
            self.done = self.done.filter(|&(at, _)| !hit(at));
            self.later = self.later.filter(|&(at, _)| !hit(at));
            self.mapping = self.mapping.take().filter(|(at, _)| !hit(*at));
            self.waiting = self.waiting.take().filter(|f| !hit(f.at));
            self.replacement = self.replacement.take().filter(|f| !hit(f.at));
        }
        self.signals.retain(|_, s| {
            let removed = match scope {
                Scope::Time { start, end } => {
                    s.fact.at >= *start && (s.fact.at < *end || s.indivisible)
                }
                Scope::Origin { origin } => matches_origin(&s.origins, origin),
                Scope::Project { id } => s.projects.contains(id),
            };
            if removed {
                policy.forgotten.insert(s.key);
                if matches!(s.fact.source.as_str(), "notes" | "meetings") {
                    policy.blocked_notes.insert(s.fact.local_ref.clone());
                }
            }
            !removed
        });
    }
}

// Called after ordinary policy deletion. A manual mapping can cover evidence
// without that project hint, including revisions whose raw rows have expired.
pub(super) fn purge(tx: &Transaction, scope: &Scope, policy: &mut Policy) -> Result<()> {
    let mut histories = BTreeMap::<String, Vec<_>>::new();
    for (revision, state) in records(tx, None, true)? {
        histories
            .entry(state.id())
            .or_default()
            .push((revision, state));
    }
    let mut events = BTreeMap::<String, Vec<_>>::new();
    for (key, event) in raw(tx)? {
        events.entry(stream(&event)).or_default().push((key, event));
    }
    for mut history in histories.into_values() {
        // Only the current explicit mapping assigns the entire stream.
        // A superseded mapping invalidates just its own revisions. Native
        // project hints apply separately to each piece of evidence.
        let drop_project = match scope {
            Scope::Project { id } => history[0].1.mapping.as_ref().is_some_and(|(_, p)| p == id),
            _ => false,
        };
        let mut rebuild = false;
        for (index, (revision, state)) in history.iter_mut().enumerate() {
            if drop_project {
                policy
                    .forgotten
                    .extend(state.signals.values().map(|s| s.key));
            } else {
                let before = state.clone();
                state.remove(scope, policy);
                if *state == before {
                    continue;
                }
            }
            rebuild |= index == 0;
            tx.execute("DELETE FROM checkpoints WHERE revision=?", [*revision])?;
        }
        if !rebuild {
            continue;
        }
        let (_, mut current) = history.remove(0);
        if drop_project {
            policy.forget_stream(current.stream.clone(), current.start, current.end);
        } else {
            // The raw rows may already have expired. Earlier unaffected
            // summaries can still supply a goal or result. Never restore
            // superseded corrections from a historical revision.
            for (_, previous) in history {
                for (slot, signal) in previous.signals {
                    current.retain_latest(slot, signal);
                }
            }
        }
        if let Some(rows) = events.get(&current.stream) {
            for (key, event) in rows {
                if !current.contains(event.at) {
                    continue;
                }
                if drop_project {
                    policy.forgotten.insert(*key);
                    tx.execute("DELETE FROM events WHERE event_key=?", [key])?;
                } else {
                    current.ingest(event);
                }
            }
        }
        if !drop_project && !current.signals.is_empty() {
            save(tx, &current)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::continuity::{store::Store, Batch, Change, Control};
    use serde_json::json;

    const T: i64 = 1_800_000_000_000;
    const LATE: i64 = T + 8 * 86_400_000;
    fn control(db: &mut Store, change: Change, now: i64) {
        let generation = db.policy(now).unwrap().generation;
        db.apply_control(Control { generation, change }, now)
            .unwrap();
    }
    fn setup() -> (tempfile::TempDir, Store) {
        let root = tempfile::tempdir().unwrap();
        let mut db = Store::open(root.path()).unwrap();
        for source in ["missions", "codex", "files"] {
            control(
                &mut db,
                Change::Source {
                    source: source.into(),
                    enabled: true,
                    import_days: None,
                },
                T,
            );
        }
        (root, db)
    }
    fn event(name: &str, kind: &str, n: i64, text: &str) -> Event {
        let session = matches!(kind, "user" | "answer");
        let project = if session { "work" } else { "other" };
        let source = if session { "codex" } else { "missions" };
        Event {
            source: source.into(),
            native_id: format!("{name}/{kind}/{n}"),
            revision: n.to_string(),
            at: T + n,
            origins: [format!("{source}/{name}"), format!("projects/{project}")].into(),
            project_hints: vec![project.into()],
            kind: kind.into(),
            evidence: text.into(),
            indivisible: false,
            local_ref: if session {
                format!("/projects/work/sessions/{name}")
            } else {
                format!("/missions/{name}")
            },
        }
    }
    fn commit(db: &mut Store, events: Vec<Event>, now: i64) {
        db.commit_batch(Batch {
            events,
            collected_at: now,
            expected_policy_revision: db.policy(now).unwrap().revision,
            ..Default::default()
        })
        .unwrap();
    }
    fn edit(db: &mut Store, id: &str, now: i64, edit: serde_json::Value) {
        let generation = db.policy(now).unwrap().generation;
        let c = serde_json::from_value(
            json!({"type":"correct","id":id,"generation":generation,"edit":edit}),
        )
        .unwrap();
        db.apply_control(c, now).unwrap();
    }
    fn one(db: &Store) -> Checkpoint {
        let mut items = db.checkpoints().unwrap();
        assert_eq!(items.len(), 1);
        items.pop().unwrap()
    }
    #[test]
    fn completion_evidence_requires_acceptance_or_manual_confirmation() {
        let (_tmp, mut db) = setup();
        commit(&mut db, vec![event("m", "exit", 1, "Finished")], T + 1);
        assert_eq!(one(&db).completed_at, None);
        commit(&mut db, vec![event("m", "accepted", 2, "Accepted")], T + 2);
        let id = one(&db).id;
        assert_eq!(one(&db).completed_at, Some(T + 2));
        edit(&mut db, &id, T + 3, json!({"type":"done","done":false}));
        assert_eq!(one(&db).completed_at, None);
        edit(&mut db, &id, T + 4, json!({"type":"done","done":true}));
        assert_eq!(one(&db).completed_at, Some(T + 4));
        commit(&mut db, vec![event("m", "failed", 5, "Blocked")], T + 5);
        assert_eq!(one(&db).completed_at, None);
    }

    #[test]
    fn interrupted_objectives() {
        let (root, mut db) = setup();
        commit(
            &mut db,
            vec![
                event("s", "user", 1, "Fix export"),
                event("s2", "user", 2, "Write notes"),
            ],
            T + 2,
        );
        let objectives = db.checkpoints().unwrap();
        assert_eq!(objectives.len(), 2);
        let id = &objectives
            .iter()
            .find(|o| o.last_user_at == Some(T + 1))
            .unwrap()
            .id;
        for n in 3..15 {
            commit(
                &mut db,
                vec![event("s", "answer", n, "Fixed.\nNext: check playback")],
                T + n,
            );
        }
        let item = || {
            db.checkpoints()
                .unwrap()
                .into_iter()
                .find(|o| &o.id == id)
                .unwrap()
        };
        assert_eq!(item().action.text, "check playback");
        let history: i64 = db
            .db
            .query_row("SELECT count(*) FROM checkpoints WHERE id=?", [id], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(history, 10);
        edit(
            &mut db,
            id,
            T + 15,
            json!({"type":"replace","text":"Verify export"}),
        );
        let old = event("s", "answer", 14, "Fixed.\nNext: check playback");
        let before = db
            .checkpoints()
            .unwrap()
            .into_iter()
            .find(|o| &o.id == id)
            .unwrap()
            .revision;
        drop(db);
        let mut db = Store::open(root.path()).unwrap();
        let mut late = event("s", "answer", 4, "Next: late");
        late.revision = "later-arrival".into();
        commit(&mut db, vec![old, late], T + 16);
        let item = db
            .checkpoints()
            .unwrap()
            .into_iter()
            .find(|o| &o.id == id)
            .unwrap();
        assert_eq!(item.revision, before);
        assert!(!item.conflict);
        commit(
            &mut db,
            vec![
                event("s", "answer", 17, "Next: publish"),
                event("m", "exit", 18, "Finished"),
            ],
            T + 18,
        );
        let items = db.checkpoints().unwrap();
        let focus = items.iter().max_by_key(|o| o.last_user_at).unwrap();
        assert_eq!(focus.project_id.as_deref(), Some("work"));
        let item = items.iter().find(|o| &o.id == id).unwrap();
        assert_eq!(item.action.text, "Verify export");
        assert!(item.conflict);
    }
    #[test]
    fn collector_projects_only_sourced_facts() {
        use crate::continuity::sources::{Collector, RevisionCache};
        let (_root, mut db) = setup();
        let cwd = tempfile::tempdir().unwrap();
        let mut cache = RevisionCache::default();
        let mut collector = Collector::new(&db, &[], &mut cache).with_provider(&|_| None);
        let feed=serde_json::from_value(json!({"missions":{"live":true,"fetchedAt":T+3,"items":[
            {"id":"cut","projectId":"studio","cwd":cwd.path(),"kind":"goal","text":"Export","at":T},
            {"id":"cut","projectId":"studio","cwd":cwd.path(),"kind":"plan","text":"Verify","at":T+1},
            {"id":"cut","projectId":"studio","cwd":cwd.path(),"kind":"exit","text":"Exit 0","runId":"run-1","at":T+2}
        ]}})).unwrap();
        let batch = collector.collect(feed, T + 3).unwrap();
        db.commit_batch(batch).unwrap();
        let item = one(&db);
        assert_eq!(item.project_id, Some(digest("project:studio")));
        assert_ne!(
            item.project_id,
            Some(crate::continuity::sources::project(
                &cwd.path().canonicalize().unwrap()
            ))
        );
        assert!(db.events().unwrap().iter().all(|e| e
            .origins
            .contains(cwd.path().canonicalize().unwrap().to_str().unwrap())
            && e.origins.contains("projects/studio")));
        assert_eq!(item.latest.local_ref, "/missions/cut");
        assert_eq!(item.action.text, "Verify");
        assert_eq!(item.action.at, T + 1);
        assert!(!item.done);
        let wire = serde_json::to_string(&item).unwrap();
        for private in ["state", "nativeId", "origins", "run-1"] {
            assert!(!wire.contains(private));
        }
    }

    #[test]
    fn later_failure() {
        let (_root, mut db) = setup();
        commit(
            &mut db,
            vec![
                event("m", "goal", 1, "Ship"),
                event("m", "exit", 2, "Exit 0"),
            ],
            T + 2,
        );
        assert!(!one(&db).done);
        assert_eq!(one(&db).action.text, "Next step unknown");
        commit(&mut db, vec![event("m", "accepted", 3, "Accepted")], T + 3);
        assert!(one(&db).done);
        commit(
            &mut db,
            vec![event("m", "failed", 4, "Export failed")],
            T + 4,
        );
        let item = one(&db);
        assert!(!item.done && item.blocker.is_some());
        edit(&mut db, &item.id, T + 5, json!({"type":"done","done":true}));
        assert!(!one(&db).conflict);
        commit(
            &mut db,
            vec![event("m", "failed", 6, "Missing media")],
            T + 6,
        );
        commit(&mut db, vec![], LATE);
        assert!(db.events().unwrap().is_empty());
        let item = one(&db);
        assert!(item.done && item.conflict);
        assert_eq!(item.outcome.unwrap().text, "Missing media");
    }
    #[test]
    fn split_and_forget_preserve_other_objective() {
        let (root, mut db) = setup();
        commit(
            &mut db,
            vec![
                event("s", "user", 1, "First"),
                event("s", "user", 2, "Second"),
            ],
            T + 2,
        );
        let id = one(&db).id;
        edit(&mut db, &id, T + 3, json!({"type":"split","at":T+2}));
        let items = db.checkpoints().unwrap();
        assert_eq!(items.len(), 2);
        let second = &items.iter().find(|o| o.id != id).unwrap().id;
        edit(
            &mut db,
            second,
            T + 4,
            json!({"type":"relink","projectId":"moved"}),
        );
        control(
            &mut db,
            Change::Forget {
                scope: Scope::Project { id: "moved".into() },
            },
            T + 5,
        );
        assert_eq!(one(&db).goal.unwrap().text, "First");
        assert!(!db
            .db
            .prepare("SELECT 1 FROM checkpoints WHERE data LIKE '%Second%'")
            .unwrap()
            .exists([])
            .unwrap());
        drop(db);
        let mut db = Store::open(root.path()).unwrap();
        commit(&mut db, vec![event("s", "user", 6, "Fresh")], T + 6);
        assert_eq!(db.checkpoints().unwrap().len(), 2);
    }

    #[test]
    fn partial_forget_and_expired_exclusion() {
        let (_root, mut db) = setup();
        let first = event("m", "plan", 2, "Review");
        let latest = event("m", "plan", 3, "Unwanted");
        let mut goal = event("m", "goal", 1, "Old goal");
        goal.origins.insert("private/meeting".into());
        commit(
            &mut db,
            vec![goal.clone(), first.clone(), latest.clone()],
            T + 3,
        );
        assert_eq!(one(&db).action.text, "Unwanted");
        control(
            &mut db,
            Change::Forget {
                scope: Scope::Time {
                    start: T + 3,
                    end: T + 4,
                },
            },
            T + 4,
        );
        assert_eq!(one(&db).action.text, "Review");
        commit(&mut db, vec![], LATE);
        control(
            &mut db,
            Change::Exclusion {
                origin: "private".into(),
                excluded: true,
            },
            LATE,
        );
        assert!(one(&db).goal.is_none());
        assert_eq!(one(&db).action.text, "Review");
        control(&mut db, Change::Retention { days: 30 }, LATE);
        commit(&mut db, vec![goal, first, latest], LATE);
        assert_eq!(db.events().unwrap().len(), 1);
        assert!(!db
            .db
            .prepare(
                "SELECT 1 FROM checkpoints WHERE data LIKE '%Unwanted%' OR data LIKE '%Old goal%'"
            )
            .unwrap()
            .exists([])
            .unwrap());
    }

    #[test]
    fn stale_and_ambiguous_corrections() {
        let (root, mut db) = setup();
        let mut ambiguous = event("s", "user", 1, "User intent");
        ambiguous.project_hints.push("other".into());
        commit(&mut db, vec![ambiguous], T + 1);
        assert!(one(&db).project_id.is_none());
        let id = one(&db).id;
        let generation = db.policy(T + 1).unwrap().generation;
        for change in [
            json!({"type":"pin","pinned":true}),
            json!({"type":"dismiss","dismissed":true}),
            json!({"type":"later","until":T+99}),
            json!({"type":"waiting","text":"Approval"}),
            json!({"type":"relink","projectId":"linked"}),
        ] {
            edit(&mut db, &id, T + 2, change);
        }
        let stale=serde_json::from_value(json!({"generation":generation,"type":"correct","id":id,"edit":{"type":"pin","pinned":false}})).unwrap();
        assert!(matches!(
            db.apply_control(stale, T + 3),
            Err(Error::Conflict)
        ));
        drop(db);
        let db = Store::open(root.path()).unwrap();
        let item = one(&db);
        assert!(item.pinned && item.dismissed && item.waiting);
        assert_eq!(item.later_until, Some(T + 99));
        assert_eq!(item.blocker.unwrap().text, "Approval");
        assert_eq!(item.project_id.as_deref(), Some("linked"));
    }
    #[test]
    fn forget_superseded_mapping() {
        for expire in [false, true] {
            let (root, mut db) = setup();
            let goal = event("s", "user", 1, "Keep original goal");
            commit(&mut db, vec![goal.clone()], T + 1);
            let id = one(&db).id;
            edit(
                &mut db,
                &id,
                T + 2,
                json!({"type":"relink","projectId":"former"}),
            );
            edit(
                &mut db,
                &id,
                T + 3,
                json!({"type":"relink","projectId":"current"}),
            );
            let now = if expire { LATE } else { T + 5 };
            commit(&mut db, vec![], now);
            control(
                &mut db,
                Change::Forget {
                    scope: Scope::Project {
                        id: "former".into(),
                    },
                },
                now,
            );
            assert!(!db
                .db
                .prepare("SELECT 1 FROM checkpoints WHERE data LIKE '%former%'")
                .unwrap()
                .exists([])
                .unwrap());
            drop(db);
            let mut db = Store::open(root.path()).unwrap();
            let item = one(&db);
            assert_eq!(item.project_id.as_deref(), Some("current"));
            assert_eq!(item.goal.unwrap().text, "Keep original goal");
            control(&mut db, Change::Retention { days: 30 }, now);
            commit(&mut db, vec![goal, event("s", "answer", 4, "Answer")], now);
            assert_eq!(db.events().unwrap().len(), 2);
            assert_eq!(one(&db).outcome.unwrap().text, "Answer");
        }
    }

    #[test]
    fn forget_native_hint_keeps_other_project_evidence() {
        let (_root, mut db) = setup();
        let mut old = event("m", "goal", 1, "Former goal");
        old.project_hints = vec!["former".into()];
        commit(&mut db, vec![old, event("m", "plan", 2, "Review")], T + 2);
        let id = one(&db).id;
        edit(
            &mut db,
            &id,
            T + 3,
            json!({"type":"relink","projectId":"current"}),
        );
        commit(&mut db, vec![], LATE);
        control(
            &mut db,
            Change::Forget {
                scope: Scope::Project {
                    id: "former".into(),
                },
            },
            LATE,
        );
        let current = one(&db);
        assert_eq!(current.project_id.as_deref(), Some("current"));
        assert_eq!(current.action.text, "Review");
        assert!(current.goal.is_none());
    }

    #[test]
    fn tied_failure_survives_rebuild() {
        let accepted = event("m", "accepted", 3, "Accepted");
        let failed = event("m", "failed", 3, "Check failed");
        for results in [[failed.clone(), accepted.clone()], [accepted, failed]] {
            let (_root, mut db) = setup();
            let mut events = vec![
                event("m", "goal", 1, "Goal"),
                event("m", "plan", 2, "Review"),
            ];
            events.extend(results);
            commit(&mut db, events, T + 3);
            let item = one(&db);
            assert!(!item.done);
            assert_eq!(item.outcome.unwrap().kind, "failed");
            control(
                &mut db,
                Change::Forget {
                    scope: Scope::Time {
                        start: T + 2,
                        end: T + 3,
                    },
                },
                T + 4,
            );
            assert!(!one(&db).done);
            assert_eq!(one(&db).blocker.unwrap().text, "Check failed");
            edit(&mut db, &item.id, T + 5, json!({"type":"split","at":T+3}));
            let split = db
                .checkpoints()
                .unwrap()
                .into_iter()
                .find(|o| o.id != item.id)
                .unwrap();
            assert!(!split.done);
            assert_eq!(split.outcome.unwrap().kind, "failed");
        }
    }

    #[test]
    fn forget_moved_and_expired() {
        for expire in [false, true] {
            let (root, mut db) = setup();
            let old = event("s", "user", 1, "Private");
            commit(&mut db, vec![old.clone()], T + 1);
            let id = one(&db).id;
            edit(
                &mut db,
                &id,
                T + 2,
                json!({"type":"relink","projectId":"moved"}),
            );
            let now = if expire { LATE } else { T + 4 };
            commit(
                &mut db,
                vec![event("s", "answer", 3, "Private result")],
                now,
            );
            control(
                &mut db,
                Change::Forget {
                    scope: Scope::Project { id: "moved".into() },
                },
                now,
            );
            drop(db);
            let mut db = Store::open(root.path()).unwrap();
            control(&mut db, Change::Retention { days: 30 }, now);
            commit(
                &mut db,
                vec![old, event("s", "answer", 2, "Previously unseen")],
                now,
            );
            assert!(db.events().unwrap().is_empty());
            assert!(db.checkpoints().unwrap().is_empty());
            commit(
                &mut db,
                vec![event("s", "user", now - T + 1, "Fresh")],
                now + 1,
            );
            assert_eq!(one(&db).goal.unwrap().text, "Fresh");
        }
    }
}
