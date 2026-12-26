//! Durable consent. Adapters check before inference. The writer rechecks under
//! the same transaction as the cursor advance, even for late arrivals.
use super::{checkpoint, knowledge, store::Store, Change, Control, Error, Event, Result, Scope};
use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

const DAY: i64 = 86_400_000;

fn import_days(days: u8) -> Result<i64> {
    match days {
        1..=7 => Ok(i64::from(days) * DAY),
        _ => Err(Error::InvalidControl),
    }
}

impl Event {
    pub(super) fn key(&self) -> Result<[u8; 32]> {
        let tuple = (&self.source, &self.native_id, &self.revision);
        Ok(Sha256::digest(serde_json::to_vec(&tuple)?).into())
    }
}

#[derive(Serialize, Deserialize)]
struct Interval {
    start: i64,
    end: Option<i64>,
}

impl Interval {
    fn contains(&self, at: i64) -> bool {
        at >= self.start && self.end.is_none_or(|end| at < end)
    }
}

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Source {
    intervals: Vec<Interval>,
    // Folders added after setup start their own consent window. Folders
    // already selected at setup share the source's explicit import choice.
    #[serde(default)]
    root_starts: BTreeMap<String, i64>,
    // A whole-document adapter needs user review after any collection gap.
    pub(super) needs_review: bool,
    reviewed_revision: u64,
    reviewed_at: i64,
    #[serde(default)]
    pub(super) reviewed_notes: BTreeSet<String>,
}

impl Source {
    pub(super) fn enabled(&self) -> bool {
        self.intervals.last().is_some_and(|i| i.end.is_none())
    }
}

// Active, user-entered exclusions remain visible in Settings. Permanent
// boundaries contain only opaque IDs and times, never the forgotten names.
#[derive(Serialize, Deserialize)]
enum Boundary {
    Project(Key),
    Stream(String, i64, Option<i64>),
    Origin(Key),
    Time(i64),
}

#[derive(Serialize, Deserialize)]
struct Suppression {
    boundary: Boundary,
    end: i64,
    revision: u64,
}

pub(super) type Key = [u8; 32];

fn digest(s: &str) -> Key {
    Sha256::digest(s.as_bytes()).into()
}

// Adapters supply canonical paths, not display names. Match each ancestor at
// component boundaries so an exclusion for "work" does not match "workshop".
fn normalize(origin: &str) -> String {
    let path = origin.trim().replace('\\', "/").to_lowercase();
    if let Some(unc) = path.strip_prefix("//?/unc/") {
        return format!("//{}", unc.trim_end_matches('/'));
    }
    let path = path.strip_prefix("//?/").unwrap_or(&path);
    if path == "/" {
        return path.to_owned();
    }
    path.trim_end_matches('/').to_owned()
}

pub(super) fn origin_keys(event: &Event) -> BTreeSet<Key> {
    origin_fingerprints(&event.origins)
}

pub(super) fn origin_fingerprints(origins: &BTreeSet<String>) -> BTreeSet<Key> {
    let mut keys = BTreeSet::new();
    for origin in origins {
        let path = normalize(origin);
        keys.insert(digest(&path));
        for (i, _) in path.match_indices('/') {
            keys.insert(digest(&path[..i.max(1)]));
        }
    }
    keys
}

pub(super) fn matches_origin(keys: &BTreeSet<Key>, origin: &str) -> bool {
    keys.contains(&digest(&normalize(origin)))
}

impl Suppression {
    fn matches(&self, event: &Event, origins: &BTreeSet<Key>) -> bool {
        match &self.boundary {
            Boundary::Project(key) => event.project_hints.iter().any(|id| digest(id) == *key),
            Boundary::Stream(id, start, end) => {
                event.at >= *start
                    && end.is_none_or(|to| event.at < to)
                    && checkpoint::stream(event) == *id
            }
            Boundary::Origin(key) => origins.contains(key),
            Boundary::Time(start) => event.at >= *start,
        }
    }
}

#[derive(Serialize, Deserialize)]
pub(super) struct Link {
    pub(super) id: String,
    pub(super) source: String,
    pub(super) project: String,
    pub(super) path: PathBuf,
    pub(super) identity: String,
    pub(super) start: i64,
}

impl Link {
    pub(super) fn root<'a>(&self, policy: &'a Policy) -> Option<&'a Path> {
        let root = policy
            .roots
            .iter()
            .find(|path| super::sources::project(path) == self.project)?;
        (root.is_dir()
            && super::workspace::inside(root, root)
            && !policy.excludes(root.to_str()?)
            && !policy.excludes(self.path.to_str()?)
            && super::workspace::inside(&self.path, &self.path)
            && super::notes::identity(&self.path).ok()? == self.identity
            && !super::is_private(&self.path))
        .then_some(root.as_path())
    }
}

#[derive(Serialize, Deserialize)]
pub(super) struct Policy {
    #[serde(skip)]
    pub(super) generation: u64,
    #[serde(skip)]
    pub(super) revision: u64,
    #[serde(skip)]
    now: i64,
    changed_at: i64,
    pub(super) sources: BTreeMap<String, Source>,
    #[serde(default)]
    pub(super) roots: Vec<std::path::PathBuf>,
    #[serde(default)]
    pub(super) project_links: BTreeSet<[String; 2]>,
    #[serde(default)]
    pub(super) dependencies: BTreeSet<[String; 2]>,
    #[serde(default)]
    pub(super) ai_links: bool,
    #[serde(default)]
    pub(super) hidden_matches: BTreeSet<[String; 2]>,
    #[serde(default)]
    pub(super) links: Vec<Link>,
    #[serde(default)]
    pub(super) domains: BTreeMap<String, String>,
    // Opaque task or occurrence digest only. None dismisses permanently.
    #[serde(default)]
    pub(super) deck_deferrals: BTreeMap<String, Option<i64>>,
    // Kind and opaque checkpoint/Deck digest only. Never store the prompt.
    #[serde(default)]
    pub(super) hidden_today: BTreeMap<String, i64>,
    #[serde(default)]
    pub(super) dismissed_memories: BTreeSet<String>,
    #[serde(default)]
    pub(super) blocked_notes: BTreeSet<String>,
    // Before this point a note could have been moved from an excluded link.
    // Never inspect disabled folders to recover its former identity.
    #[serde(default)]
    note_floor: i64,
    #[serde(default)]
    restricted_note_roots: BTreeSet<Key>,
    pub(super) paused: bool,
    #[serde(default)]
    pub(super) local_summaries: bool,
    pauses: Vec<Interval>,
    pub(super) retention_days: u16,
    pub(super) exclusions: BTreeSet<String>,
    suppressed: Vec<Suppression>,
    pub(super) forgotten: BTreeSet<Key>,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            generation: 0,
            revision: 0,
            now: 0,
            changed_at: 0,
            paused: false,
            local_summaries: false,
            retention_days: 7,
            sources: BTreeMap::new(),
            roots: Vec::new(),
            project_links: BTreeSet::new(),
            dependencies: BTreeSet::new(),
            ai_links: false,
            hidden_matches: BTreeSet::new(),
            links: Vec::new(),
            domains: BTreeMap::new(),
            deck_deferrals: BTreeMap::new(),
            hidden_today: BTreeMap::new(),
            dismissed_memories: BTreeSet::new(),
            blocked_notes: BTreeSet::new(),
            note_floor: 0,
            restricted_note_roots: BTreeSet::new(),
            pauses: Vec::new(),
            exclusions: BTreeSet::new(),
            suppressed: Vec::new(),
            forgotten: BTreeSet::new(),
        }
    }
}

impl Policy {
    fn prune_connections(&mut self, db: &Connection) -> Result<()> {
        if !self.project_links.is_empty() || !self.hidden_matches.is_empty() || !self.dependencies.is_empty() {
            let known = self.map_projects(db)?;
            for pairs in [&mut self.dependencies, &mut self.project_links, &mut self.hidden_matches] {
                pairs.retain(|pair| pair.iter().all(|id| known.contains(id)));
            }
        }
        Ok(())
    }

    fn map_projects(&self, db: &Connection) -> Result<BTreeSet<String>> {
        let mut ids: BTreeSet<_> = checkpoint::current(db)?
            .into_iter()
            .filter_map(|c| c.project_id)
            .collect();
        ids.extend(self.roots.iter()
            .filter(|r| !self.excludes(&r.to_string_lossy()))
            .map(|r| super::sources::project(r)));
        let mut decisions = db.prepare("SELECT DISTINCT project FROM knowledge WHERE project IS NOT NULL AND superseded=0 AND json_extract(data,'$.hit.kind')='decision'")?;
        for id in decisions.query_map([], |row| row.get::<_,String>(0))? {
            ids.insert(id?);
        }
        Ok(ids)
    }

    // A manual project assignment covers an entire objective, including
    // facts older than the ten retained checkpoint revisions.
    pub(super) fn forgotten_stream(&self, stream: &str, at: i64) -> bool {
        self.suppressed.iter().any(|marker| {
            marker.revision == self.revision && matches!(&marker.boundary,
                Boundary::Stream(id, start, end) if id == stream && at >= *start && end.is_none_or(|to| at < to))
        })
    }

    pub(super) fn forget_stream(&mut self, id: String, start: i64, end: Option<i64>) {
        self.suppressed.push(Suppression {
            boundary: Boundary::Stream(id, start, end),
            end: self.now.saturating_add(1),
            revision: self.revision,
        });
    }
    pub(super) fn read(db: &Connection, now: i64) -> Result<Self> {
        let (generation, revision, json) = db.query_row(
            "SELECT generation,policy_revision,policy FROM meta WHERE id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, String>(2)?)),
        )?;
        let mut policy: Self = serde_json::from_str(&json)?;
        policy.generation = generation;
        policy.revision = revision;
        policy.now = now;
        policy.hidden_today.retain(|_, until| *until > now);
        Ok(policy)
    }

    pub(super) fn enabled(&self, source: &str) -> bool {
        !self.paused
            && self.now >= self.changed_at
            && self.sources.get(source).is_some_and(Source::enabled)
    }

    pub(super) fn excludes(&self, origin: &str) -> bool {
        let path = normalize(origin);
        path.is_empty()
            || self.exclusions.iter().any(|rule| {
                path == *rule
                    || path
                        .strip_prefix(rule)
                        .is_some_and(|suffix| rule == "/" || suffix.starts_with('/'))
            })
    }

    fn cutoff(&self) -> i64 {
        self.now
            .saturating_sub(i64::from(self.retention_days) * DAY)
    }

    pub(super) fn can_backfill(&self, source: &str) -> bool {
        match source {
            "foreground" | "browser" => false,
            name if super::vision::app(name).is_some() => false,
            "notes" | "meetings" => self.note_floor == 0,
            _ => true,
        }
    }

    pub(super) fn visual_link(&self, app: &str) -> bool {
        self.sources.get("foreground").is_some_and(Source::enabled)
            && !self.excludes(app)
            && self.links.iter().any(|l| {
                l.source == "foreground"
                    && super::foreground::application(&l.path) == Some(app)
                    && l.path.to_str().is_some_and(|path| !self.excludes(path))
            })
    }

    fn limit_note_history(&mut self, origin: &str) {
        let mut overlaps = self.restricted_note_roots.remove(&digest(origin));
        for link in &self.links {
            if !matches!(link.source.as_str(), "meetings" | "notes") {
                continue;
            }
            let root = normalize(&link.path.to_string_lossy());
            overlaps |= Path::new(&root).starts_with(origin) || Path::new(origin).starts_with(root);
        }
        if overlaps {
            if self.exclusions.contains(origin) {
                self.restricted_note_roots.insert(digest(origin));
            }
            self.note_floor = self.note_floor.max(self.now.saturating_add(1));
            for state in self.sources.values_mut() {
                state.reviewed_notes.clear();
            }
        }
    }

    pub(super) fn requires_note_review(&self, source: &str) -> bool {
        matches!(source, "notes" | "meetings") && !self.restricted_note_roots.is_empty()
    }

    pub(super) fn expire(&self, tx: &Transaction) -> Result<()> {
        // Expiry neither tombstones the event nor invalidates a checkpoint.
        tx.execute("DELETE FROM events WHERE at < ?", [self.cutoff()])?;
        Ok(())
    }

    pub(super) fn allows(&self, event: &Event) -> bool {
        // Previously stored rows survive a gap. An unseen row can only
        // enter during the current uninterrupted collection interval.
        event.at >= self.cutoff()
            && (event.source != "browser" || event.at >= self.changed_at)
            && (!matches!(event.source.as_str(), "notes" | "meetings")
                || event.at >= self.note_floor)
            && self.allows_context_revision(event, Some(event.at))
            && event.project_hints.iter().all(|id| {
                self.sources[&event.source]
                    .root_starts
                    .get(id)
                    .is_none_or(|start| event.at >= *start)
            })
            && self.sources[&event.source]
                .intervals
                .last()
                .is_some_and(|i| i.contains(event.at))
            && self
                .pauses
                .last()
                .is_none_or(|p| p.end.is_some_and(|end| event.at >= end))
    }

    /// Only for live current tasks and upcoming appointments in Agenda.
    /// A dated, current projection may predate setup or be in the future.
    /// This does not authorize persisting it as historical activity.
    #[cfg(test)]
    pub(super) fn allows_context(&self, event: &Event) -> bool {
        self.allows_context_revision(event, None)
    }

    /// Use the provider's creation or modification time only. Neither a fetch
    /// timestamp nor a scheduled start proves a forgotten item has changed.
    pub(super) fn allows_context_revision(&self, event: &Event, revised_at: Option<i64>) -> bool {
        if !self.enabled(&event.source)
            || event.at <= 0
            || revised_at.is_some_and(|at| at <= 0 || at > self.now)
            || event.origins.is_empty()
            || event.origins.iter().any(|s| self.excludes(s))
        {
            return false;
        }
        let source = &self.sources[&event.source];
        let in_gap = |at| {
            self.pauses.iter().any(|p| p.contains(at))
                || source
                    .intervals
                    .windows(2)
                    .any(|w| w[0].end.is_some_and(|end| at >= end && at < w[1].start))
        };
        if in_gap(event.at)
            || revised_at.is_some_and(in_gap)
            || event.indivisible
                && (source.needs_review || revised_at.is_none_or(|at| at < source.reviewed_at))
        {
            return false;
        }
        if !self.forgotten.is_empty()
            && event
                .key()
                .map_or(true, |key| self.forgotten.contains(&key))
        {
            return false;
        }
        if self.suppressed.is_empty() {
            return true;
        }
        let origins = origin_keys(event);
        !self.suppressed.iter().any(|s| {
            let unreviewed = event.indivisible && source.reviewed_revision < s.revision;
            match s.boundary {
                Boundary::Time(start) => [Some(event.at), revised_at]
                    .into_iter()
                    .flatten()
                    .any(|at| at >= start && (at < s.end || unreviewed)),
                _ => {
                    s.matches(event, &origins)
                        && (revised_at.is_none_or(|at| at < s.end) || unreviewed)
                }
            }
        })
    }
}

impl Store {
    pub(super) fn policy(&self, now: i64) -> Result<Policy> {
        Policy::read(&self.db, now)
    }

    pub(super) fn apply_control(&mut self, change: Control, now: i64) -> Result<u64> {
        self.apply_with_purge(change, now, checkpoint::purge)
    }

    // Derived tables can delete dependent revisions and rebuild from remaining
    // events here, including when the raw evidence has already expired.
    fn apply_with_purge(
        &mut self,
        change: Control,
        now: i64,
        purge_derived: fn(&Transaction, &Scope, &mut Policy) -> Result<()>,
    ) -> Result<u64> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut policy = Policy::read(&tx, now)?;
        if now < policy.changed_at {
            return Err(Error::Conflict);
        }
        // View preferences do not change consent or invalidate pending drafts.
        if change.change.is_view_edit() {
            if policy.generation != change.generation {
                return Err(Error::Conflict);
            }
            match change.change {
                Change::DismissMemory { key } => {
                    if policy.paused || key.len() != 64 || !key.bytes().all(|c| c.is_ascii_hexdigit())
                        || policy.dismissed_memories.len() >= 2048 {
                        return Err(Error::InvalidControl);
                    }
                    policy.dismissed_memories.insert(key);
                }
                Change::RestoreMemories => policy.dismissed_memories.clear(),
                Change::HideToday { key, until } => {
                    let (kind, id) = key.split_once(':').ok_or(Error::InvalidControl)?;
                    if policy.paused
                        || !matches!(
                            kind,
                            "priority" | "stalled" | "recurring" | "unblocked" | "solution"
                        )
                        || id.len() != 64
                        || !id.bytes().all(|c| c.is_ascii_hexdigit())
                        || until <= now
                        || until > now.saturating_add(26 * 3_600_000)
                        || policy.hidden_today.len() >= 512
                    {
                        return Err(Error::InvalidControl);
                    }
                    policy.hidden_today.insert(key, until);
                }
                Change::RestoreToday => policy.hidden_today.clear(),
                Change::AiLinks { enabled } => {
                    if enabled && policy.paused {
                        return Err(Error::InvalidControl);
                    }
                    policy.ai_links = enabled;
                }
                Change::ProjectDependency {
                    project: ref a,
                    requires: ref b,
                    linked: add,
                }
                | Change::ProjectLink {
                    ref a,
                    ref b,
                    linked: add,
                }
                | Change::HideMatch {
                    ref a,
                    ref b,
                    hidden: add,
                } => {
                    let mut pair = [a.clone(), b.clone()];
                    let directed = matches!(change.change, Change::ProjectDependency { .. });
                    if !directed {
                        pair.sort();
                    }
                    if add {
                        let known = policy.map_projects(&tx)?;
                        if policy.paused || a == b || !known.contains(a) || !known.contains(b) {
                            return Err(Error::InvalidControl);
                        }
                    }
                    let pairs = if directed {
                        &mut policy.dependencies
                    } else if matches!(change.change, Change::ProjectLink { .. }) {
                        &mut policy.project_links
                    } else {
                        &mut policy.hidden_matches
                    };
                    if add { pairs.insert(pair); } else { pairs.remove(&pair); }
                }
                _ => unreachable!(),
            }
            let generation = tx.query_row(
                "UPDATE meta SET policy=?, generation=generation+1 RETURNING generation",
                [serde_json::to_string(&policy)?],
                |r| r.get(0),
            )?;
            tx.commit()?;
            return Ok(generation);
        }
        let mut writer = Writer {
            tx,
            policy,
            purge_derived,
        };
        writer.policy.changed_at = now;
        writer.policy.revision += 1;
        match change.change {
            Change::Correct { id, edit } => return writer.correct(&id, change.generation, edit),
            _ if change.generation != writer.policy.generation => return Err(Error::Conflict),
            Change::ConfirmKnowledge { entry, replaces } => return writer.confirm(entry, replaces),
            other => writer.apply(other)?,
        }
        writer.commit()
    }
}

struct Writer<'a> {
    tx: Transaction<'a>,
    policy: Policy,
    purge_derived: fn(&Transaction, &Scope, &mut Policy) -> Result<()>,
}

impl Writer<'_> {
    fn confirm(self, entry: knowledge::Entry, replaces: Option<String>) -> Result<u64> {
        if self.policy.paused {
            return Err(Error::InvalidControl);
        }
        knowledge::insert(&self.tx, entry, replaces, self.policy.now)?;
        self.commit()
    }

    fn commit(self) -> Result<u64> {
        self.policy.expire(&self.tx)?;
        super::drafts::cancel(
            &self.tx,
            None,
            if self.policy.paused {
                "paused"
            } else {
                "policy"
            },
        )?;
        let generation = self.tx.query_row(
            "UPDATE meta SET policy=?,policy_revision=?,generation=generation+1 RETURNING generation",
            params![serde_json::to_string(&self.policy)?,self.policy.revision],
            |r| r.get(0))?;
        self.tx.commit()?;
        Ok(generation)
    }

    fn correct(self, id: &str, expected: u64, edit: checkpoint::Correction) -> Result<u64> {
        if expected != self.policy.generation {
            return Err(Error::Conflict);
        }
        checkpoint::correct(&self.tx, id, edit, self.policy.now)?;
        self.commit()
    }

    fn apply(&mut self, change: Change) -> Result<()> {
        let p = &mut self.policy;
        let now = p.now;
        match change {
            Change::EnableGrant { .. }
            | Change::RevokeGrant { .. }
            | Change::DismissReceipt { .. } => return Err(Error::InvalidControl),
            Change::DeferDeck { id, until } => {
                if p.paused
                    || id.len() != 64
                    || !id.bytes().all(|b| b.is_ascii_hexdigit())
                    || until.is_some_and(|t| t <= now)
                {
                    return Err(Error::InvalidControl);
                }
                p.deck_deferrals
                    .retain(|_, time| time.is_none_or(|t| t > now));
                p.deck_deferrals.insert(id, until);
            }
            Change::LocalSummaries { enabled } => {
                if enabled && p.paused {
                    return Err(Error::InvalidControl);
                }
                p.local_summaries = enabled;
            }
            Change::Domain { domain, project } => {
                if let Some(id) = project {
                    if !super::browser::valid_domain(&domain)
                        || p.domains.contains_key(&domain)
                        || !p
                            .roots
                            .iter()
                            .any(|root| super::sources::project(root) == id)
                    {
                        return Err(Error::InvalidControl);
                    }
                    p.domains.insert(domain, id);
                } else if p.domains.remove(&domain).is_none() {
                    return Err(Error::InvalidControl);
                }
            }
            Change::SelectedLink {
                source,
                project,
                path,
            } => {
                let path = path.canonicalize().map_err(|_| Error::InvalidControl)?;
                let valid = match source.as_str() {
                    "foreground" => {
                        path.is_file() && super::foreground::application(&path).is_some()
                    }
                    "meetings" | "notes" => path.is_dir(),
                    _ => false,
                };
                if !valid
                    || path.to_str().is_none()
                    || super::is_private(&path)
                    || !p
                        .roots
                        .iter()
                        .any(|r| super::sources::project(r) == project)
                    || p.links.iter().any(|l| l.source == source && l.path == path)
                {
                    return Err(Error::InvalidControl);
                }
                let identity = super::notes::identity(&path).map_err(|_| Error::InvalidControl)?;
                let id = super::sources::digest(&format!("{source}:{identity}"));
                if p.links.iter().any(|l| l.id == id) {
                    return Err(Error::InvalidControl);
                }
                let start = if p.sources.contains_key(&source) {
                    now
                } else {
                    0
                };
                p.links.push(Link {
                    id,
                    source,
                    project,
                    path,
                    identity,
                    start,
                });
                if let Some(link) = p
                    .links
                    .last()
                    .filter(|l| matches!(l.source.as_str(), "meetings" | "notes"))
                {
                    let root = normalize(&link.path.to_string_lossy());
                    for rule in p.exclusions.clone() {
                        if Path::new(&root).starts_with(&rule)
                            || Path::new(&rule).starts_with(&root)
                        {
                            p.limit_note_history(&rule);
                        }
                    }
                }
            }
            Change::RemoveLink { id } => {
                let i = p
                    .links
                    .iter()
                    .position(|link| link.id == id)
                    .ok_or(Error::InvalidControl)?;
                p.links.remove(i);
            }
            Change::SelectedRoot { revision, path } => {
                if revision != p.revision - 1 {
                    return Err(Error::Conflict);
                }
                let root = path.canonicalize().map_err(|_| Error::InvalidControl)?;
                if !path.is_absolute()
                    || !root.is_dir()
                    || root.to_str().is_none()
                    || super::is_private(&root)
                    || p.roots.contains(&root)
                {
                    return Err(Error::InvalidControl);
                }
                let id = super::sources::project(&root);
                for source in ["files", "git"] {
                    if let Some(state) = p.sources.get_mut(source) {
                        state.root_starts.insert(id.clone(), now);
                    }
                }
                p.roots.push(root);
                self.tx
                    .execute("DELETE FROM statuses WHERE source IN ('git','files')", [])?;
            }
            Change::RemoveRoot { revision, id } => {
                if revision != p.revision - 1 {
                    return Err(Error::Conflict);
                }
                let index = p
                    .roots
                    .iter()
                    .position(|path| super::sources::project(path) == id)
                    .ok_or(Error::InvalidControl)?;
                p.roots.remove(index);
                p.project_links.retain(|pair| !pair.contains(&id));
                p.dependencies.retain(|pair| !pair.contains(&id));
                p.hidden_matches.retain(|pair| !pair.contains(&id));
                p.links.retain(|link| link.project != id);
                p.domains.retain(|_, linked| *linked != id);
                for source in ["files", "git"] {
                    if let Some(state) = p.sources.get_mut(source) {
                        state.root_starts.remove(&id);
                    }
                }
                self.tx
                    .execute("DELETE FROM statuses WHERE source IN ('git','files')", [])?;
            }
            Change::Source {
                source,
                enabled,
                import_days: days,
            } => {
                if source.is_empty()
                    || super::vision::app(&source).is_some_and(|app| {
                        days.is_some() || enabled && (p.paused || !p.visual_link(app))
                    })
                    || (matches!(source.as_str(), "foreground" | "browser") && days.is_some())
                    || (enabled && source == "browser" && p.domains.is_empty())
                    || (enabled
                        && matches!(source.as_str(), "foreground" | "notes" | "meetings")
                        && !p.links.iter().any(|link| link.source == source))
                    || source.len() > 64
                    || !source.bytes().all(|b| {
                        b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-')
                    })
                    || days.is_some() && (!enabled || p.paused || p.sources.contains_key(&source))
                {
                    return Err(Error::InvalidControl);
                }
                let backfill = p.can_backfill(&source);
                let state = p.sources.entry(source.clone()).or_default();
                if enabled == state.enabled() {
                    return Err(Error::InvalidControl);
                }
                if enabled {
                    let history = days.map(import_days).transpose()?.unwrap_or(0);
                    let start = if backfill {
                        now.saturating_sub(history)
                    } else {
                        now
                    };
                    state.intervals.push(Interval { start, end: None });
                    state.needs_review |= !p.pauses.is_empty() && state.intervals.len() == 1;
                } else {
                    state.intervals.last_mut().ok_or(Error::Unavailable)?.end = Some(now);
                    state.needs_review = true;
                }
                self.tx
                    .execute("DELETE FROM statuses WHERE source=?", [source])?;
            }
            Change::Pause { paused } if paused != p.paused => {
                p.paused = paused;
                if paused {
                    p.pauses.push(Interval {
                        start: now,
                        end: None,
                    });
                    for state in p.sources.values_mut() {
                        state.needs_review = true;
                    }
                    self.tx.execute("DELETE FROM statuses", [])?;
                } else {
                    p.pauses.last_mut().ok_or(Error::Unavailable)?.end = Some(now);
                }
            }
            Change::Reconnect { source }
                if p.enabled(&source) && !p.requires_note_review(&source) =>
            {
                let state = p.sources.get_mut(&source).ok_or(Error::InvalidControl)?;
                state.needs_review = false;
                state.reviewed_at = now;
                state.reviewed_revision = p.revision;
            }
            Change::ReviewedNotes { source, keys }
                if p.enabled(&source) && p.requires_note_review(&source) =>
            {
                let state = p.sources.get_mut(&source).ok_or(Error::InvalidControl)?;
                // Explicitly reviewed revisions can be used up to the prior
                // gap boundary. A new pause must still advance that boundary.
                if state.needs_review {
                    state.reviewed_at = now;
                }
                state.reviewed_notes = keys;
                state.needs_review = false;
                state.reviewed_revision = p.revision;
            }
            Change::Retention { days } if days > 0 => p.retention_days = days,
            Change::Exclusion { origin, excluded } => {
                // Cover the interval between polls if a previously unseen
                // selected document is renamed immediately after exclusion.
                let path = Path::new(&origin);
                if excluded
                    && path.is_absolute()
                    && p.links.iter().any(|link| {
                        matches!(link.source.as_str(), "meetings" | "notes")
                            && p.enabled(&link.source)
                            && path.parent().and_then(Path::to_str).is_some_and(|parent| {
                                normalize(parent) == normalize(&link.path.to_string_lossy())
                            })
                            && link.root(p).is_some()
                    })
                {
                    if let Some(canonical) = path.canonicalize().ok().filter(|f| {
                        f.is_file()
                            && normalize(&f.to_string_lossy()) == normalize(&origin)
                            && !super::is_private(f)
                    }) {
                        if let Ok(id) = super::notes::identity(&canonical) {
                            p.blocked_notes.insert(id);
                        }
                    }
                }
                let origin = normalize(&origin);
                if origin.is_empty() {
                    return Err(Error::InvalidControl);
                }
                if excluded && p.exclusions.insert(origin.clone()) {
                    p.limit_note_history(&origin);
                    self.purge(Scope::Origin { origin })?;
                } else if !excluded && p.exclusions.remove(&origin) {
                    p.limit_note_history(&origin);
                    p.suppressed.push(Suppression {
                        boundary: Boundary::Origin(digest(&origin)),
                        end: now,
                        revision: p.revision,
                    });
                } else {
                    return Err(Error::InvalidControl);
                }
            }
            Change::Forget { scope } => self.purge(scope)?,
            Change::ForgetKnowledge { id } => {
                knowledge::forget(&self.tx, &id)?;
                p.hidden_today.retain(|k, _| !k.starts_with("solution:"));
                p.prune_connections(&self.tx)?;
                super::drafts::purge(&self.tx, None, p)?;
            }
            _ => return Err(Error::InvalidControl),
        }
        // Removing the last eligible link or disabling foreground collection
        // revokes the corresponding visual grant. Relinking needs a new opt-in.
        for name in super::sources::SOURCES {
            if super::vision::app(name).is_some_and(|app| !self.policy.visual_link(app)) {
                if let Some(state) = self.policy.sources.get_mut(name).filter(|s| s.enabled()) {
                    state.intervals.last_mut().ok_or(Error::Unavailable)?.end = Some(now);
                    self.tx
                        .execute("DELETE FROM statuses WHERE source=?", [name])?;
                }
            }
        }
        Ok(())
    }

    fn purge(&mut self, scope: Scope) -> Result<()> {
        // A signal may cite more than one project. Drop temporary hides
        // instead of retaining a reverse index of forgotten evidence.
        self.policy.hidden_today.clear();
        self.policy.dismissed_memories.clear();
        let through_now = self.policy.now.saturating_add(1);
        let (boundary, end) = match &scope {
            Scope::Project { id } if !id.trim().is_empty() => {
                self.policy.project_links.retain(|pair| !pair.contains(id));
                self.policy.dependencies.retain(|pair| !pair.contains(id));
                self.policy.hidden_matches.retain(|pair| !pair.contains(id));
                self.tx.execute(
                    "DELETE FROM grants WHERE json_extract(scope,'$.projectId')=?",
                    [id],
                )?;
                (Boundary::Project(digest(id)), through_now)
            }
            Scope::Origin { origin } if !normalize(origin).is_empty() => {
                (Boundary::Origin(digest(&normalize(origin))), through_now)
            }
            Scope::Time { start, end } if start < end => (Boundary::Time(*start), *end),
            _ => return Err(Error::InvalidControl),
        };
        let marker = Suppression {
            boundary,
            end,
            revision: self.policy.revision,
        };
        let keys = {
            let mut stmt = self.tx.prepare("SELECT event_key,payload FROM events")?;
            let mut rows = stmt.query([])?;
            let mut keys = Vec::new();
            while let Some(row) = rows.next()? {
                let event: Event = serde_json::from_str(&row.get::<_, String>(1)?)?;
                // Project and origin deletion covers every existing row even
                // if the system clock moved backwards since the last batch.
                if (!matches!(scope, Scope::Time { .. }) || event.at < end || event.indivisible)
                    && marker.matches(&event, &origin_keys(&event))
                {
                    if matches!(event.source.as_str(), "meetings" | "notes") {
                        self.policy.blocked_notes.insert(event.native_id);
                    }
                    keys.push(row.get::<_, Key>(0)?);
                }
            }
            keys
        };
        for key in keys {
            self.tx
                .execute("DELETE FROM events WHERE event_key=?", [&key])?;
            self.policy.forgotten.insert(key);
        }
        self.policy.suppressed.push(marker);
        (self.purge_derived)(&self.tx, &scope, &mut self.policy)?;
        knowledge::purge(&self.tx, &scope, &self.policy)?;
        self.policy.prune_connections(&self.tx)?;
        super::drafts::purge(&self.tx, Some(&scope), &self.policy)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::continuity::Batch;

    const T: i64 = 1_800_000_000_000;

    fn message(id: &str, at: i64) -> Event {
        Event {
            source: "session".into(),
            native_id: id.into(),
            revision: "1".into(),
            at,
            origins: ["thread".into()].into(),
            project_hints: vec!["export".into()],
            kind: "user".into(),
            local_ref: "thread".into(),
            evidence: "fix export".into(),
            indivisible: false,
        }
    }

    fn source(enabled: bool, import_days: Option<u8>) -> Change {
        Change::Source {
            source: "session".into(),
            enabled,
            import_days,
        }
    }

    fn control(store: &mut Store, change: Change, now: i64) -> Result<u64> {
        let generation = store.policy(now)?.generation;
        store.apply_control(Control { generation, change }, now)
    }

    fn batch(store: &Store, now: i64, events: Vec<Event>) -> Batch {
        Batch {
            collected_at: now,
            expected_policy_revision: store.policy(now).unwrap().revision,
            events,
            ..Default::default()
        }
    }

    #[test]
    fn memory_dismissals_store_only_digests_and_do_not_change_consent() {
        let tmp = tempfile::tempdir().unwrap();
        let mut db = Store::open(tmp.path()).unwrap();
        let key = super::super::sources::digest("suggestion");
        let before = db.policy(T).unwrap().revision;
        assert!(control(&mut db, Change::DismissMemory { key: "plaintext".into() }, T).is_err());
        control(&mut db, Change::DismissMemory { key: key.clone() }, T).unwrap();
        drop(db);
        let mut db = Store::open(tmp.path()).unwrap();
        assert!(db.policy(T+1).unwrap().dismissed_memories.contains(&key));
        control(&mut db, Change::RestoreMemories, T+2).unwrap();
        assert!(db.policy(T+3).unwrap().dismissed_memories.is_empty());
        assert_eq!(db.policy(T+3).unwrap().revision, before);
    }

    #[test]
    fn daily_hides_are_private_expiring_and_do_not_change_consent() {
        let tmp = tempfile::tempdir().unwrap();
        let mut db = Store::open(tmp.path()).unwrap();
        let key = format!("priority:{}", super::super::sources::digest("only-id"));
        let hide = |id: &str, until| Change::HideToday {
            key: id.to_owned(),
            until,
        };
        let before = db.policy(T).unwrap();
        assert!(control(&mut db, hide("priority:a project name", T + 1000), T).is_err());
        assert!(control(&mut db, hide(&key, T + 27 * 3_600_000), T).is_err());
        control(&mut db, hide(&key, T + 1000), T).unwrap();
        assert!(db
            .apply_control(
                Control {
                    generation: before.generation,
                    change: Change::RestoreToday
                },
                T
            )
            .is_err());
        drop(db);
        let mut db = Store::open(tmp.path()).unwrap();
        let p = db.policy(T + 1).unwrap();
        assert_eq!(p.revision, before.revision);
        assert_eq!(p.hidden_today.get(&key), Some(&(T + 1000)));
        assert!(db.policy(T + 1000).unwrap().hidden_today.is_empty());
        control(&mut db, Change::RestoreToday, T + 2).unwrap();
        assert!(db.policy(T + 2).unwrap().hidden_today.is_empty());
        control(&mut db, hide(&key, T + 1000), T + 2).unwrap();
        control(
            &mut db,
            Change::Forget {
                scope: Scope::Project {
                    id: "project".into(),
                },
            },
            T + 3,
        )
        .unwrap();
        assert!(db.policy(T + 3).unwrap().hidden_today.is_empty());
    }

    #[test]
    fn project_map_links_are_private_undirected_and_forgettable() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("db");
        let mut db = Store::open(&db_path).unwrap();
        let mut ids = Vec::new();
        for name in ["one", "two"] {
            let path = tmp.path().join(name);
            std::fs::create_dir(&path).unwrap();
            ids.push(super::super::sources::project(&path.canonicalize().unwrap()));
            let revision = db.policy(T).unwrap().revision;
            control(&mut db, Change::SelectedRoot { revision, path }, T).unwrap();
        }
        let change = |a: &str, b: &str, linked| Change::ProjectLink {
            a: a.to_owned(), b: b.to_owned(), linked,
        };
        let (a, b) = (&ids[0], &ids[1]);
        assert!(control(&mut db, change(a, a, true), T).is_err());
        assert!(control(&mut db, change(a, "unknown", true), T).is_err());
        let before = db.policy(T).unwrap();
        assert!(!before.ai_links);
        let depends = |a:&str,b:&str| Change::ProjectDependency {
            project:a.into(),requires:b.into(),linked:true
        };
        assert!(control(&mut db, depends(a,a), T).is_err());
        assert!(control(&mut db, depends(b,"unknown"), T).is_err());
        control(&mut db, depends(b,a), T).unwrap();
        control(&mut db, Change::AiLinks { enabled: true }, T).unwrap();
        control(&mut db, Change::HideMatch { a: b.clone(), b: a.clone(), hidden:true }, T).unwrap();
        control(&mut db, change(a, b, true), T).unwrap();
        assert!(db.apply_control(Control { generation: before.generation, change: change(a,b,false) }, T).is_err());
        drop(db);
        let mut db = Store::open(&db_path).unwrap();
        assert!(db.policy(T).unwrap().ai_links);
        assert_eq!(db.policy(T).unwrap().dependencies, BTreeSet::from([[b.clone(),a.clone()]]));
        assert_eq!(db.policy(T).unwrap().hidden_matches.len(), 1);
        control(&mut db, change(b, a, true), T).unwrap();
        assert_eq!(db.policy(T).unwrap().project_links.len(), 1);
        assert_eq!(db.policy(T).unwrap().revision, before.revision);
        control(&mut db, change(b, a, false), T).unwrap();
        assert!(db.policy(T).unwrap().project_links.is_empty());
        control(&mut db, change(b, a, true), T).unwrap();
        control(&mut db, Change::Forget { scope: Scope::Project { id: a.clone() } }, T+1).unwrap();
        assert!(db.policy(T+1).unwrap().project_links.is_empty());
        assert!(db.policy(T+1).unwrap().hidden_matches.is_empty());
        assert!(db.policy(T+1).unwrap().dependencies.is_empty());
    }

    #[test]
    fn graph_history_is_revision_bound_and_respects_dismissal_and_forgetting() {
        use super::super::graph::history;
        let tmp = tempfile::tempdir().unwrap();
        let mut db = Store::open(tmp.path()).unwrap();
        control(&mut db, Change::Source { source:"files".into(),enabled:true,import_days:None },T).unwrap();
        let mut first = message("file-a",T+1);
        first.source="files".into();
        first.kind="save".into();
        first.evidence="Saved banner.png".into();
        let mut second=first.clone();
        second.native_id="file-b".into();
        second.at=T+2;
        db.commit_batch(batch(&db,T+3,vec![first,second])).unwrap();
        let rev=db.policy(T+3).unwrap().revision;
        let read=|db:&Store|serde_json::to_value(history(db,db.policy(T+4).unwrap().revision,T+4).unwrap()).unwrap();
        let graph=read(&db);
        assert_eq!(graph["points"].as_array().unwrap().len(),2);
        assert_ne!(graph["points"][0]["fileKey"],graph["points"][1]["fileKey"]);
        assert!(!graph.to_string().contains("file-a"));
        let id=db.checkpoints().unwrap()[0].id.clone();
        control(&mut db,Change::Correct{id,edit:checkpoint::Correction::Dismiss{dismissed:true}},T+3).unwrap();
        assert!(history(&db,rev,T+4).is_err());
        assert_eq!(read(&db)["points"],serde_json::json!([]));
        control(&mut db, Change::Forget { scope: Scope::Project { id: "export".into() } }, T+4).unwrap();
        assert_eq!(read(&db)["points"],serde_json::json!([]));
        control(&mut db,Change::Pause{paused:true},T+4).unwrap();
        assert!(history(&db,db.policy(T+4).unwrap().revision,T+4).is_err());
    }

    #[test]
    fn private_canary_vault_backup_rejects_aliases_before_git() {
        use crate::{commands, continuity::store::private_root};
        use std::fs;
        let root = private_root().unwrap();
        let mut db = Store::open(&root).unwrap();
        control(&mut db, source(true, None), T).unwrap();
        let mut event = message("private", T);
        event.evidence = "LOCAL_ONLY_492".into();
        db.commit_batch(batch(&db, T, vec![event])).unwrap();
        assert_eq!(db.events().unwrap()[0].evidence, "LOCAL_ONLY_492");
        drop(db);
        let vault = tempfile::tempdir().unwrap();
        let notes = vault.path().join("notes");
        fs::create_dir(&notes).unwrap();
        fs::write(notes.join("public.md"), "PUBLIC_NOTE").unwrap();
        crate::continuity::check_vault_tree(vault.path()).unwrap();
        let alias = vault.path().join("alias.md");
        fs::hard_link(root.join("continuity.sqlite3"), &alias).unwrap();
        assert_eq!(
            commands::list_vault_impl(vault.path().to_str().unwrap())
                .unwrap()
                .len(),
            1
        );
        assert!(
            commands::read_vault(vault.path().to_str().unwrap(), alias.to_str().unwrap()).is_err()
        );
        // Dummy repositories have no config, remotes, or publish destination.
        for (repo, selected) in [
            (vault.path(), notes.as_path()),
            (root.parent().unwrap(), root.as_path()),
        ] {
            fs::create_dir(repo.join(".git")).unwrap();
            let error = commands::sync_vault_git_impl(selected.to_str().unwrap()).unwrap_err();
            assert_eq!(
                error,
                "Vault backup skipped because the repository could not be verified as separate from private workspace data."
            );
        }
        fs::remove_file(alias).unwrap();
        crate::continuity::check_vault_tree(vault.path()).unwrap();
        let junction = notes.join("junction");
        #[cfg(windows)]
        assert!(std::process::Command::new("cmd")
            .args(["/d", "/c", "mklink", "/J"])
            .arg(&junction)
            .arg(&root)
            .output()
            .unwrap()
            .status
            .success());
        #[cfg(unix)]
        std::os::unix::fs::symlink(&root, &junction).unwrap();
        assert!(crate::continuity::check_vault_tree(vault.path()).is_err());
    }

    #[test]
    fn paused_thread_and_restart() {
        let tmp = tempfile::tempdir().unwrap();
        let mut db = Store::open(tmp.path()).unwrap();
        let before = message("before", T);
        assert!(!db.policy(T).unwrap().allows(&before));
        control(&mut db, source(true, None), T).unwrap();
        db.commit_batch(batch(&db, T, vec![before.clone()]))
            .unwrap();
        let unseen = message("unseen", T + 1);
        let stale = batch(&db, T + 1, vec![unseen.clone()]);
        control(&mut db, Change::Pause { paused: true }, T + 2).unwrap();
        assert!(matches!(db.commit_batch(stale), Err(Error::Conflict)));
        drop(db);
        let mut db = Store::open(tmp.path()).unwrap();
        assert!(!db.policy(T + 3).unwrap().enabled("session"));
        control(&mut db, Change::Pause { paused: false }, T + 4).unwrap();
        drop(db);
        let mut db = Store::open(tmp.path()).unwrap();
        let events = vec![
            message("old", T - 1),
            before.clone(),
            unseen,
            message("gap", T + 2),
            message("unknown", 0),
            message("after", T + 4),
        ];
        db.commit_batch(batch(&db, T + 7, events.clone())).unwrap();
        let retained_ids: Vec<_> = db
            .events()
            .unwrap()
            .into_iter()
            .map(|e| e.native_id)
            .collect();
        assert_eq!(retained_ids, ["before", "after"]);
        control(
            &mut db,
            Change::Forget {
                scope: Scope::Time {
                    start: T,
                    end: T + 4,
                },
            },
            T + 8,
        )
        .unwrap();
        drop(db);
        let mut db = Store::open(tmp.path()).unwrap();
        db.commit_batch(batch(&db, T + 9, events)).unwrap();
        let replayed_forgotten = db.events().unwrap().iter().any(|e| e.native_id == "before");
        assert!(!replayed_forgotten);
        assert_eq!(db.events().unwrap().len(), 1);
    }

    #[test]
    fn setup_limits_and_exclusion() {
        let tmp = tempfile::tempdir().unwrap();
        let mut db = Store::open(tmp.path()).unwrap();
        let default_days = db.policy(T).unwrap().retention_days;
        assert_eq!(default_days, 7);
        assert!(import_days(8).is_err());
        assert!(control(&mut db, source(true, Some(0)), T).is_err());
        assert!(control(&mut db, source(true, Some(8)), T).is_err());
        control(&mut db, source(true, Some(7)), T).unwrap();
        let p = db.policy(T).unwrap();
        assert!(p.allows(&message("boundary", T - 7 * DAY)));
        assert!(!p.allows(&message("old", T - 7 * DAY - 1)));
        let mut mixed = message("mixed", T - DAY);
        mixed.origins.insert("C:/Work/Private/notes.md".into());
        assert!(db.policy(T).unwrap().allows(&mixed));
        db.commit_batch(batch(&db, T, vec![mixed.clone()])).unwrap();
        control(
            &mut db,
            Change::Exclusion {
                origin: "c:/work/private".into(),
                excluded: true,
            },
            T + 1,
        )
        .unwrap();
        assert!(db.events().unwrap().is_empty());
        mixed.at = T + 2;
        mixed.revision = "2".into();
        let p = db.policy(T + 2).unwrap();
        assert!(p.excludes(r"\\?\C:\Work\Private\child"));
        assert!(!p.excludes("C:/Work/Private2"));
        let mixed_allowed = p.allows(&mixed);
        assert!(!mixed_allowed);
        control(
            &mut db,
            Change::Exclusion {
                origin: "c:/work/private".into(),
                excluded: false,
            },
            T + 3,
        )
        .unwrap();
        assert!(!db.policy(T + 4).unwrap().allows(&mixed));
        mixed.at = T + 4;
        assert!(db.policy(T + 4).unwrap().allows(&mixed));
        mixed.revision = "1".into();
        assert!(!db.policy(T + 4).unwrap().allows(&mixed));
        control(&mut db, source(false, None), T + 5).unwrap();
        assert!(control(&mut db, source(true, Some(1)), T + 6).is_err());
        control(&mut db, source(true, None), T + 7).unwrap();
        let p = db.policy(T + 8).unwrap();
        assert!(!p.allows(&message("before_disable", T + 4)));
        assert!(!p.allows(&message("disabled", T + 6)));
        assert!(p.allows(&message("resumed", T + 7)));
    }

    #[test]
    fn transactional_forget_and_reviewed_reconnection() {
        let tmp = tempfile::tempdir().unwrap();
        let mut db = Store::open(tmp.path()).unwrap();
        control(&mut db, source(true, None), T).unwrap();
        let generation = db
            .commit_batch(batch(&db, T, vec![message("first", T)]))
            .unwrap();
        let forget = |generation| Control {
            generation,
            change: Change::Forget {
                scope: Scope::Project {
                    id: "export".into(),
                },
            },
        };
        assert!(matches!(
            db.apply_control(forget(generation - 1), T + 1),
            Err(Error::Conflict)
        ));
        db.db
            .execute_batch("CREATE TABLE derived (id TEXT); INSERT INTO derived VALUES ('export');")
            .unwrap();
        let hook = |tx: &Transaction, _: &Scope, _: &mut Policy| {
            tx.execute("DELETE FROM derived", [])?;
            Err(Error::Unavailable)
        };
        assert!(db
            .apply_with_purge(forget(generation), T + 1, hook)
            .is_err());
        assert_eq!(db.events().unwrap().len(), 1);
        assert!(db
            .db
            .prepare("SELECT * FROM derived")
            .unwrap()
            .exists([])
            .unwrap());
        let stale = batch(&db, T + 1, vec![message("late", T)]);
        db.apply_with_purge(forget(generation), T + 1, |tx, scope, policy| {
            checkpoint::purge(tx, scope, policy)?;
            let Scope::Project { id } = scope else {
                panic!()
            };
            tx.execute("DELETE FROM derived WHERE id=?", [id])?;
            Ok(())
        })
        .unwrap();
        assert!(matches!(db.commit_batch(stale), Err(Error::Conflict)));
        drop(db);
        let mut db = Store::open(tmp.path()).unwrap();
        assert!(db.events().unwrap().is_empty());
        assert!(!db
            .db
            .prepare("SELECT * FROM derived")
            .unwrap()
            .exists([])
            .unwrap());
        let p = db.policy(T + 3).unwrap();
        let json = serde_json::to_string(&p).unwrap();
        assert!(!json.contains("export") && !json.contains("first"));
        assert!(!p.allows(&message("late", T)));
        let mut whole = message("document", T + 2);
        assert!(p.allows(&whole));
        whole.indivisible = true;
        assert!(!p.allows(&whole));
        control(
            &mut db,
            Change::Reconnect {
                source: "session".into(),
            },
            T + 3,
        )
        .unwrap();
        let p = db.policy(T + 4).unwrap();
        assert!(!p.allows(&whole));
        whole.at = T + 4;
        assert!(p.allows(&whole));
        control(&mut db, Change::Pause { paused: true }, T + 5).unwrap();
        control(&mut db, Change::Pause { paused: false }, T + 6).unwrap();
        whole.at = T + 7;
        assert!(!db.policy(T + 7).unwrap().allows(&whole));
    }

    #[test]
    fn future_schedule_does_not_override_forgetting() {
        for scope in [
            Scope::Origin {
                origin: "thread".into(),
            },
            Scope::Project {
                id: "export".into(),
            },
        ] {
            let tmp = tempfile::tempdir().unwrap();
            let mut db = Store::open(tmp.path()).unwrap();
            control(&mut db, source(true, None), T).unwrap();
            let appointment = message("appointment", T + DAY);
            assert!(db.policy(T).unwrap().allows_context(&appointment));
            control(&mut db, Change::Forget { scope }, T + 1).unwrap();
            drop(db);
            let db = Store::open(tmp.path()).unwrap();
            let p = db.policy(T + 3).unwrap();
            assert!(!p.allows_context(&appointment));
            assert!(!p.allows_context_revision(&appointment, Some(T)));
            assert!(!p.allows_context_revision(&appointment, Some(T + DAY)));
            let mut updated = appointment;
            updated.revision = "2".into();
            assert!(p.allows_context_revision(&updated, Some(T + 2)));
        }
    }

    #[test]
    fn expiry_and_live_context_are_distinct_from_import() {
        let tmp = tempfile::tempdir().unwrap();
        let mut db = Store::open(tmp.path()).unwrap();
        let current = message("current", T - DAY);
        let upcoming = message("upcoming", T + DAY);
        assert!(!db.policy(T).unwrap().allows_context(&current));
        let change: Control = serde_json::from_str(
            r#"{"generation":0,"type":"source","source":"session","enabled":true}"#,
        )
        .unwrap();
        db.apply_control(change, T).unwrap();
        let p = db.policy(T).unwrap();
        assert!(p.allows_context(&current) && p.allows_context(&upcoming));
        assert!(!p.allows(&current) && !p.allows(&upcoming));
        let original = message("original", T);
        db.commit_batch(batch(&db, T, vec![original.clone()]))
            .unwrap();
        control(&mut db, Change::Retention { days: 1 }, T + DAY + 1).unwrap();
        assert!(db.events().unwrap().is_empty());
        let p = db.policy(T + DAY + 1).unwrap();
        assert!(!p.allows(&original));
        assert!(p.forgotten.is_empty() && p.suppressed.is_empty());
        control(&mut db, Change::Retention { days: 7 }, T + DAY + 2).unwrap();
        assert!(db.policy(T + DAY + 2).unwrap().allows(&original));
    }
}
