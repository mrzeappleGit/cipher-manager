use super::{checkpoint, policy::Policy, Batch, Error, Event, Result};
use crate::secrets::Redactor;
use rusqlite::{params, Connection, TransactionBehavior};
use std::{
    fs,
    path::{Path, PathBuf},
};

const DB: &str = "continuity.sqlite3";

pub(super) fn private_root() -> Result<PathBuf> {
    #[cfg(not(test))]
    let local = dirs::data_local_dir().ok_or(Error::Unavailable)?;
    #[cfg(test)]
    let local = {
        thread_local! { static LOCAL: tempfile::TempDir = tempfile::tempdir().unwrap(); }
        LOCAL.with(|dir| dir.path().to_owned())
    };
    Ok(local.join("CipherManager").join("Continuity"))
}

/// Guard readers even when collection is disabled or the store cannot open.
/// Canonical paths cover junctions and symlinks. Compare file identities too
/// because a hard link can have an entirely unrelated path and extension.
pub(crate) fn is_private(path: &Path) -> bool {
    private_filter()(path)
}

/// Git stages the entire worktree, including files outside the selected notes
/// folder. Check before staging to keep private data out of Git objects.
pub(crate) fn check_vault_tree(base: &Path) -> std::io::Result<()> {
    let root = private_root().map_err(|_| std::io::Error::other("no local storage"))?;
    let base = base.canonicalize()?;
    if resolved(&root)
        .map_err(|_| std::io::Error::other("unknown storage"))?
        .starts_with(&base)
    {
        return Err(std::io::Error::other("nested storage"));
    }
    if !root.try_exists()? {
        return Ok(());
    }
    let private = private_filter();
    let mut pending = vec![base.clone()];
    let mut seen = std::collections::HashSet::new();
    while let Some(dir) = pending.pop() {
        if private(&dir) {
            return Err(std::io::Error::other("private directory"));
        }
        let canonical = dir.canonicalize()?;
        if !canonical.starts_with(&base) {
            return Err(std::io::Error::other("external directory"));
        }
        if !seen.insert(canonical) {
            continue;
        }
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            if entry.file_name() == ".git" {
                continue;
            }
            let path = entry.path();
            if path.is_dir() {
                pending.push(path);
            } else if private(&path) {
                return Err(std::io::Error::other("private file"));
            }
        }
    }
    Ok(())
}

/// Resolve once per walk. All database files and SQLite sidecars are siblings.
pub(crate) fn private_filter() -> impl Fn(&Path) -> bool {
    use same_file::Handle;
    let files = (|| -> std::io::Result<_> {
        let root = private_root().map_err(|_| std::io::Error::other("no local storage"))?;
        let root = match root.canonicalize() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            result => result?,
        };
        let mut handles = Vec::new();
        for entry in fs::read_dir(&root)? {
            match Handle::from_path(entry?.path()) {
                Ok(file) => handles.push(file),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e),
            }
        }
        Ok(Some((root, handles)))
    })();
    move |path| match &files {
        Err(_) => true,
        Ok(None) => false,
        Ok(Some((root, handles))) => {
            let Ok(path) = path.canonicalize() else {
                return true;
            };
            path.starts_with(root)
                || (!path.is_dir()
                    && Handle::from_path(path).map_or(true, |file| handles.contains(&file)))
        }
    }
}

// The shared state directory may not exist yet. Resolve its nearest existing
// ancestor without creating files in a synced directory.
fn resolved(path: &Path) -> Result<PathBuf> {
    match path.canonicalize() {
        Ok(p) => Ok(p),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Ok(resolved(path.parent().ok_or(Error::Unavailable)?)?
                .join(path.file_name().ok_or(Error::Unavailable)?))
        }
        Err(_) => Err(Error::Unavailable),
    }
}

pub(super) struct Store {
    pub(super) db: Connection,
    pub(super) device: Option<String>,
}

// SQLite may write an existing database or rollback journal during open.
// Reject aliases before SQLite gets a chance to initialize or recover it.
fn check_private_file(path: &Path) -> Result<()> {
    let metadata = match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        result => result.map_err(|_| Error::Unavailable)?,
    };
    if !metadata.is_file() {
        return Err(Error::Unavailable);
    }
    #[cfg(windows)]
    let links = fs::File::open(path)
        .and_then(|file| winapi_util::file::information(&file))
        .map_err(|_| Error::Unavailable)?
        .number_of_links();
    #[cfg(unix)]
    let links = std::os::unix::fs::MetadataExt::nlink(&metadata);
    #[cfg(not(any(windows, unix)))]
    let links = 0;
    if links != 1 {
        return Err(Error::Unavailable);
    }
    Ok(())
}

impl Store {
    pub(super) fn open(root: &Path) -> Result<Self> {
        let root = resolved(root)?;
        let state = crate::commands::app_state_path().map_err(|_| Error::Unavailable)?;
        for shared in [
            Some(state),
            crate::claude::claude_root(),
            crate::codex::codex_root(),
        ]
        .into_iter()
        .flatten()
        {
            let shared = resolved(&shared)?;
            if root.starts_with(&shared) || shared.starts_with(&root) {
                return Err(Error::Unavailable);
            }
        }
        fs::create_dir_all(&root).map_err(|_| Error::Unavailable)?;
        for suffix in ["", "-wal", "-shm", "-journal"] {
            check_private_file(&root.join(format!("{DB}{suffix}")))?;
        }
        let mut db = Connection::open(root.join(DB))?;
        db.execute_batch(
            "PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA secure_delete=ON;",
        )?;
        let integrity: String = db.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
        if integrity != "ok" {
            return Err(Error::Unavailable);
        }
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let version: i64 = tx.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        match version {
            0 if !tx.prepare("SELECT 1 FROM sqlite_schema")?.exists([])? => {
                tx.execute_batch(
                "CREATE TABLE meta (id INTEGER PRIMARY KEY CHECK(id=1), generation INTEGER NOT NULL,
                     policy_revision INTEGER NOT NULL, policy TEXT NOT NULL CHECK(json_valid(policy))) STRICT;
                 CREATE TABLE events (event_key BLOB PRIMARY KEY, source TEXT NOT NULL,
                     native_id TEXT NOT NULL, revision TEXT NOT NULL, at INTEGER NOT NULL,
                     payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
                 CREATE INDEX by_time ON events(at);
                 CREATE TABLE checkpoints (revision INTEGER PRIMARY KEY AUTOINCREMENT,
                     id TEXT NOT NULL, stream TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data))) STRICT;
                 CREATE INDEX by_objective ON checkpoints(id,revision);
                 CREATE INDEX by_stream ON checkpoints(stream);
                 CREATE TABLE cursors (source TEXT PRIMARY KEY, cursor INTEGER NOT NULL) STRICT;
                 CREATE TABLE statuses (source TEXT PRIMARY KEY, status TEXT NOT NULL) STRICT;
                 PRAGMA user_version=1;"
                )?;
                tx.execute(
                    "INSERT INTO meta VALUES(1,0,0,?)",
                    [serde_json::to_string(&Policy::default())?],
                )?;
            }
            1..=5 => {
                Policy::read(&tx, 0)?;
                tx.prepare("SELECT event_key,source,native_id,revision,at,payload FROM events")?;
                tx.prepare("SELECT source,cursor FROM cursors")?;
                tx.prepare("SELECT source,status FROM statuses")?;
                tx.prepare("SELECT revision,id,stream,data FROM checkpoints")?;
            }
            _ => return Err(Error::Unavailable),
        }
        if version < 2 {
            tx.execute_batch(
                "CREATE TABLE knowledge (
                    id TEXT PRIMARY KEY, project TEXT, replaces TEXT UNIQUE,
                    superseded INTEGER NOT NULL DEFAULT 0,
                    data TEXT NOT NULL CHECK(json_valid(data))
                 ) STRICT;
                 PRAGMA user_version=2;",
            )?;
        }
        tx.prepare("SELECT id,project,replaces,superseded,data FROM knowledge")?;
        if version < 3 {
            tx.execute_batch(
                "CREATE TABLE grants (
                    id TEXT PRIMARY KEY, device TEXT NOT NULL, revision INTEGER NOT NULL UNIQUE,
                    created_at INTEGER NOT NULL, remaining INTEGER NOT NULL CHECK(remaining>=0),
                    scope TEXT NOT NULL CHECK(json_valid(scope))
                 ) STRICT;
                 PRAGMA user_version=3;",
            )?;
        }
        tx.prepare("SELECT id,device,revision,created_at,remaining,scope FROM grants")?;
        if version < 4 {
            tx.execute_batch(
                "CREATE TABLE receipts (
                    id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, at INTEGER NOT NULL,
                    outcome TEXT NOT NULL, reason TEXT NOT NULL
                 ) STRICT;
                 CREATE TABLE drafts (
                    id TEXT PRIMARY KEY REFERENCES receipts(id), body TEXT NOT NULL,
                    dependencies TEXT NOT NULL CHECK(json_valid(dependencies))
                 ) STRICT;
                 PRAGMA user_version=4;",
            )?;
        }
        if version < 5 {
            tx.execute_batch(
                "CREATE TABLE schedule (device TEXT PRIMARY KEY, last_tick INTEGER NOT NULL) STRICT;
                 ALTER TABLE receipts ADD COLUMN dismissed INTEGER NOT NULL DEFAULT 0;
                 PRAGMA user_version=5;",
            )?;
        }
        tx.prepare("SELECT device,last_tick FROM schedule")?;
        tx.prepare("SELECT id,grant_id,at,outcome,reason,dismissed FROM receipts")?;
        tx.prepare("SELECT id,body,dependencies FROM drafts")?;
        tx.commit()?;
        Ok(Self {
            db,
            device: super::grants::device(&root),
        })
    }

    #[cfg(test)]
    pub(super) fn events(&self) -> Result<Vec<Event>> {
        let mut stmt = self.db.prepare(
            "SELECT payload FROM events ORDER BY at,source,native_id,revision,event_key",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        rows.map(|row| Ok(serde_json::from_str(&row?)?)).collect()
    }

    pub(super) fn commit_batch(&mut self, batch: Batch) -> Result<u64> {
        let redactor = Redactor::load();
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut policy = Policy::read(&tx, batch.collected_at)?;
        if policy.revision != batch.expected_policy_revision
            || batch
                .statuses
                .keys()
                .chain(batch.cursors.keys())
                .any(|s| !policy.enabled(s))
            || batch.cursors.values().any(|&at| at > batch.collected_at)
        {
            return Err(Error::Conflict);
        }
        policy.expire(&tx)?;
        if !batch.blocked_notes.is_subset(&policy.blocked_notes) {
            policy.blocked_notes.extend(batch.blocked_notes);
            tx.execute(
                "UPDATE meta SET policy=?",
                [serde_json::to_string(&policy)?],
            )?;
        }
        let mut fresh = Vec::new();
        {
            let mut insert = tx.prepare(
                "INSERT INTO events(event_key,source,native_id,revision,at,payload) VALUES(?,?,?,?,?,?)
                 ON CONFLICT(event_key) DO NOTHING",
            )?;
            for event in batch.events {
                if event.indivisible && policy.blocked_notes.contains(&event.native_id) {
                    continue;
                }
                if !policy.allows(&event) {
                    continue;
                }
                // Distinct source IDs can redact to the same string. Hash the
                // original, unambiguously framed tuple before sanitizing it.
                let key = event.key()?;
                let mut payload = serde_json::to_value(&event)?;
                redactor.value(&mut payload);
                // Redaction must not silently sever the provenance used for deletion.
                let sanitized: Event = serde_json::from_value(payload)?;
                if event.origins != sanitized.origins
                    || event.project_hints != sanitized.project_hints
                    || event.source != sanitized.source
                {
                    continue;
                }
                let mut event = sanitized;
                event.evidence = event.evidence.chars().take(512).collect();
                if insert.execute(params![
                    key.as_slice(),
                    event.source,
                    event.native_id,
                    event.revision,
                    event.at,
                    serde_json::to_string(&event)?
                ])? == 1
                {
                    fresh.push(event);
                }
            }
        }
        checkpoint::update(&tx, fresh)?;
        for (source, status) in batch.statuses {
            tx.execute(
                "INSERT OR REPLACE INTO statuses VALUES(?,?)",
                params![redactor.text(&source), redactor.text(&status)],
            )?;
        }
        for (source, cursor) in batch.cursors {
            tx.execute(
                "INSERT INTO cursors VALUES(?,?) ON CONFLICT(source)
                DO UPDATE SET cursor=max(cursor,excluded.cursor)",
                params![redactor.text(&source), cursor],
            )?;
        }
        let generation = tx.query_row(
            "UPDATE meta SET generation=generation+1 RETURNING generation",
            [],
            |r| r.get(0),
        )?;
        tx.commit()?;
        Ok(generation)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands;
    use crate::continuity::{Change, Control};

    struct State {
        cursor: Option<i64>,
        event_count: usize,
        generation: u64,
    }

    fn state(store: &Store) -> State {
        store
            .db
            .query_row(
                "SELECT (SELECT cursor FROM cursors WHERE source='session'),
                    (SELECT count(*) FROM events), generation FROM meta",
                [],
                |r| {
                    Ok(State {
                        cursor: r.get(0)?,
                        event_count: r.get(1)?,
                        generation: r.get(2)?,
                    })
                },
            )
            .unwrap()
    }

    fn fixture_batch(store: &mut Store) -> Batch {
        store
            .apply_control(
                Control {
                    generation: 0,
                    change: Change::Source {
                        source: "session".into(),
                        enabled: true,
                        import_days: None,
                    },
                },
                100,
            )
            .unwrap();
        Batch {
            events: vec![Event {
                source: "session".into(),
                native_id: "msg-1".into(),
                revision: "v1".into(),
                at: 123,
                origins: ["session".into()].into(),
                project_hints: vec!["fixture".into()],
                kind: "user".into(),
                local_ref: "thread-1".into(),
                evidence: "fix export sk-test-VALUE-123".into(),
                indivisible: false,
            }],
            cursors: [("session".into(), 123)].into(),
            statuses: [("session".into(), "fresh".into())].into(),
            expected_policy_revision: 1,
            collected_at: 123,
            ..Default::default()
        }
    }

    #[test]
    fn distinct_keys_survive_redaction_and_replay() {
        let tmp = tempfile::tempdir().unwrap();
        let mut store = Store::open(tmp.path()).unwrap();
        let mut batch = fixture_batch(&mut store);
        batch.events[0].native_id = "msg-sk-test-VALUE-123".into();
        let mut second = batch.events[0].clone();
        second.native_id = "msg-release-mock-secret-value".into();
        second.evidence = "another action".into();
        batch.events.push(second);
        store.commit_batch(batch.clone()).unwrap();
        drop(store);
        let mut store = Store::open(tmp.path()).unwrap();
        store.commit_batch(batch).unwrap();
        let events = store.events().unwrap();
        assert_eq!(events.len(), 2);
        assert!(events.iter().all(|e| e.native_id == "msg-[redacted]"));
        assert_ne!(events[0].evidence, events[1].evidence);
    }

    #[test]
    fn linked_database_is_never_initialized() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("private");
        fs::create_dir(&root).unwrap();
        let shared = tmp.path().join("shared.json");
        fs::write(&shared, []).unwrap();
        fs::hard_link(&shared, root.join(DB)).unwrap();
        assert!(Store::open(&root).is_err());
        assert_eq!(fs::metadata(&shared).unwrap().len(), 0);
    }

    #[test]
    fn atomic_replay() {
        let tmp = tempfile::tempdir().unwrap();
        let mut store = Store::open(tmp.path()).unwrap();
        let batch = fixture_batch(&mut store);
        let before = state(&store);
        store
            .db
            .execute_batch(
                "CREATE TEMP TRIGGER fail BEFORE INSERT ON cursors
            BEGIN SELECT RAISE(ABORT,'simulated fault'); END;",
            )
            .unwrap();
        assert!(store.commit_batch(batch.clone()).is_err());
        drop(store);
        let mut store = Store::open(tmp.path()).unwrap();
        let after_fault = state(&store);
        assert_eq!(after_fault.cursor, before.cursor);
        assert_eq!(after_fault.generation, before.generation);
        assert_eq!(after_fault.event_count, 0);
        assert!(store.checkpoints().unwrap().is_empty());
        assert_eq!(
            store.commit_batch(batch.clone()).unwrap(),
            before.generation + 1
        );
        store.commit_batch(batch.clone()).unwrap();
        let after_retry = state(&store);
        assert_eq!(after_retry.event_count, 1);
        assert_eq!(after_retry.cursor, Some(123));
        assert_eq!(store.checkpoints().unwrap().len(), 1);
        assert_eq!(store.events().unwrap()[0].evidence, "fix export [redacted]");
        assert!(store
            .commit_batch(Batch {
                expected_policy_revision: 0,
                ..batch
            })
            .is_err());
        assert_eq!(state(&store).generation, after_retry.generation);
    }

    #[test]
    fn nested_roots() {
        let _lock = commands::state_env_lock().lock().unwrap();
        let profile = commands::TestProfile::new("private-", false);
        assert!(Store::open(&profile.join("state/private")).is_err());
        assert!(Store::open(&profile.join("plans/private")).is_err());
        let root = private_root().unwrap();
        let vault = root.parent().unwrap().to_str().unwrap();
        let _store = Store::open(&root).unwrap();
        let note = root.join("note.md");
        fs::write(&note, "private").unwrap();
        let sidecar = root.join(format!("{DB}-wal"));
        fs::write(&sidecar, "private").unwrap();
        let alias = profile.join("plans/alias.md");
        fs::create_dir_all(alias.parent().unwrap()).unwrap();
        fs::hard_link(&sidecar, &alias).unwrap();
        fs::hard_link(&sidecar, root.parent().unwrap().join("alias.md")).unwrap();
        fs::hard_link(&note, root.parent().unwrap().join("linked.md")).unwrap();
        fs::hard_link(&sidecar, profile.join("state/private.json")).unwrap();
        let vault_listing = commands::list_vault_impl(vault).unwrap();
        let direct_read = commands::read_vault(vault, note.to_str().unwrap());
        assert!(vault_listing.is_empty());
        assert!(direct_read.is_err());
        assert!(commands::list_vault_impl(root.to_str().unwrap())
            .unwrap()
            .is_empty());
        assert!(commands::read_document(alias.to_str().unwrap()).is_err());
        assert!(commands::list_documents().plans.is_empty());
        assert!(commands::read_app_state("private").is_err());
        let public = root.parent().unwrap().join("public.md");
        fs::write(&public, "public").unwrap();
        assert_eq!(commands::list_vault_impl(vault).unwrap().len(), 1);
        assert_eq!(
            commands::read_vault(vault, public.to_str().unwrap()).unwrap(),
            "public"
        );
    }

    #[test]
    fn preserve_incompatible_databases() {
        let tmp = tempfile::tempdir().unwrap();
        let db = tmp.path().join(DB);
        Connection::open(&db)
            .unwrap()
            .execute_batch("PRAGMA user_version=99")
            .unwrap();
        let before = fs::read(&db).unwrap();
        assert!(Store::open(tmp.path()).is_err());
        assert_eq!(fs::read(&db).unwrap(), before);
        fs::write(&db, b"corrupt").unwrap();
        assert!(Store::open(tmp.path()).is_err());
        assert_eq!(fs::read(&db).unwrap(), b"corrupt");
    }
}
