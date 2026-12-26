//! Device-local continuity. Raw events never cross the desktop command boundary.
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

mod browser;
mod checkpoint;
pub(crate) mod desktop;
mod drafts;
mod export;
mod foreground;
mod grants;
mod graph;
mod knowledge;
mod matching;
mod notes;
mod policy;
mod rank;
#[cfg(test)]
mod replay;
mod schedule;
mod sessions;
mod sources;
mod store;
mod summary;
mod vision;
mod workspace;
pub(crate) use store::{check_vault_tree, is_private, private_filter};

// Do not forward SQL, filesystem paths, or captured data to the UI/logs.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Error {
    Unavailable,
    Conflict,
    InvalidControl,
}

impl From<rusqlite::Error> for Error {
    fn from(_: rusqlite::Error) -> Self {
        Self::Unavailable
    }
}

impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self::Unavailable
    }
}

type Result<T> = std::result::Result<T, Error>;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Event {
    source: String,
    native_id: String,
    revision: String,
    at: i64,
    origins: BTreeSet<String>,
    project_hints: Vec<String>,
    kind: String,
    local_ref: String,
    evidence: String,
    // True only when a whole revision can include earlier, undated history.
    indivisible: bool,
}

#[derive(Clone, Default)]
struct Batch {
    // Opaque IDs only, to suppress excluded documents even after a rename.
    blocked_notes: BTreeSet<String>,
    events: Vec<Event>,
    statuses: BTreeMap<String, String>,
    cursors: BTreeMap<String, i64>,
    expected_policy_revision: u64,
    collected_at: i64,
}

#[derive(Deserialize)]
pub(crate) struct Control {
    generation: u64,
    #[serde(flatten)]
    change: Change,
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Change {
    DismissMemory { key: String },
    RestoreMemories,
    HideToday {
        key: String,
        until: i64,
    },
    RestoreToday,
    ProjectDependency {
        project: String,
        requires: String,
        linked: bool,
    },
    AiLinks {
        enabled: bool,
    },
    HideMatch {
        a: String,
        b: String,
        hidden: bool,
    },
    ProjectLink {
        a: String,
        b: String,
        linked: bool,
    },
    EnableGrant {
        scope: grants::GrantScope,
    },
    RevokeGrant {
        id: String,
    },
    DismissReceipt {
        id: String,
    },
    DeferDeck {
        id: String,
        until: Option<i64>,
    },
    LocalSummaries {
        enabled: bool,
    },
    ConfirmKnowledge {
        entry: knowledge::Entry,
        replaces: Option<String>,
    },
    ForgetKnowledge {
        id: String,
    },
    Domain {
        domain: String,
        project: Option<String>,
    },
    BrowserHost {
        install: bool,
        acting_mode: bool,
    },
    ChooseRoot {
        revision: u64,
    },
    // Only the native folder dialog can construct this variant.
    #[serde(skip)]
    SelectedRoot {
        revision: u64,
        path: std::path::PathBuf,
    },
    RemoveRoot {
        revision: u64,
        id: String,
    },
    ChooseLink {
        source: String,
        project: String,
    },
    #[serde(skip)]
    SelectedLink {
        source: String,
        project: String,
        path: std::path::PathBuf,
    },
    RemoveLink {
        id: String,
    },
    Correct {
        id: String,
        edit: checkpoint::Correction,
    },
    Source {
        source: String,
        enabled: bool,
        import_days: Option<u8>,
    },
    Pause {
        paused: bool,
    },
    Exclusion {
        origin: String,
        excluded: bool,
    },
    Forget {
        scope: Scope,
    },
    Retention {
        days: u16,
    },
    Reconnect {
        source: String,
    },
    PreviewNotes {
        source: String,
    },
    CancelNotes,
    ConfirmNotes {
        source: String,
        token: String,
    },
    // Only a matching, in-memory desktop preview can supply the revision keys.
    #[serde(skip)]
    ReviewedNotes {
        source: String,
        keys: BTreeSet<String>,
    },
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Scope {
    Project { id: String },
    Time { start: i64, end: i64 },
    Origin { origin: String },
}
