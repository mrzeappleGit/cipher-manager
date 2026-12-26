//! Existing Markdown documents only. No recorder, transcript or model calls.
use super::{
    policy::{Link, Policy},
    sources::{digest, Scan},
    workspace::inside,
    Batch, Error, Event, Result,
};
use crate::secrets::Redactor;
use std::{fs, path::Path, time::UNIX_EPOCH};

pub(super) struct Cursor<'a> {
    policy: &'a Policy,
    link: &'a Link,
    now: i64,
}

// A path is not a file ID. Pin selected directories and reject hard-linked
// files so an alias cannot be used to read another root or the device store.
pub(super) fn identity(path: &Path) -> Result<String> {
    #[cfg(windows)]
    {
        let handle = winapi_util::Handle::from_path_any(path).map_err(|_| Error::Unavailable)?;
        let info = winapi_util::file::information(&handle).map_err(|_| Error::Unavailable)?;
        if info.file_index() == 0 || (!path.is_dir() && info.number_of_links() != 1) {
            return Err(Error::Unavailable);
        }
        Ok(digest(&format!(
            "{}:{}",
            info.volume_serial_number(),
            info.file_index()
        )))
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let m = fs::metadata(path).map_err(|_| Error::Unavailable)?;
        if m.is_file() && m.nlink() != 1 {
            return Err(Error::Unavailable);
        }
        Ok(digest(&format!("{}:{}", m.dev(), m.ino())))
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = path;
        Err(Error::Unavailable)
    }
}

#[derive(PartialEq, Eq)]
struct Stamp {
    id: String,
    modified: std::time::SystemTime,
    len: u64,
}

impl Stamp {
    fn review_key(&self, path: &Path) -> Result<String> {
        let ns = self
            .modified
            .duration_since(UNIX_EPOCH)
            .map_err(|_| Error::Unavailable)?
            .as_nanos();
        Ok(digest(&format!(
            "{}:{}:{ns}:{}",
            self.id,
            self.len,
            path.to_str().ok_or(Error::Unavailable)?
        )))
    }
}

fn eligible(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|name| {
            name.ends_with(".md")
                && !name.starts_with(['.', '~'])
                && !name.to_ascii_lowercase().ends_with(".export.md")
        })
}

#[derive(Clone, serde::Serialize)]
pub(super) struct Review {
    pub(super) source: String,
    pub(super) token: String,
    files: Vec<String>,
    #[serde(skip)]
    pub(super) revision: u64,
    #[serde(skip)]
    keys: std::collections::BTreeSet<String>,
}

impl Review {
    pub(super) fn confirm(self, source: &str, token: &str, revision: u64) -> Result<super::Change> {
        if self.source != source || self.token != token || self.revision != revision {
            return Err(Error::Conflict);
        }
        Ok(super::Change::ReviewedNotes {
            source: self.source,
            keys: self.keys,
        })
    }
}

// Freeze names and revision keys together, before the user sees the list.
// Never enumerate an excluded root or read content to decide eligibility.
pub(super) fn review(policy: &Policy, source: &str) -> Result<Review> {
    if !policy.enabled(source) || !policy.requires_note_review(source) {
        return Err(Error::InvalidControl);
    }
    let redactor = crate::secrets::Redactor::load();
    let mut files = Vec::new();
    let mut approved = std::collections::BTreeSet::new();
    for link in policy
        .links
        .iter()
        .filter(|l| l.source == source && l.root(policy).is_some())
    {
        for entry in fs::read_dir(&link.path).map_err(|_| Error::Unavailable)? {
            let path = entry.map_err(|_| Error::Unavailable)?.path();
            if !eligible(&path) || policy.excludes(path.to_str().ok_or(Error::Unavailable)?) {
                continue;
            }
            if let Ok(stamp) = confined(&link.path, &path) {
                let name = path.to_str().ok_or(Error::Unavailable)?;
                if !policy.blocked_notes.contains(&stamp.id) && redactor.text(name) == name {
                    approved.insert(stamp.review_key(&path)?);
                    files.push(name.to_owned());
                }
            }
        }
    }
    files.sort();
    let token = digest(&serde_json::to_string(&(
        source,
        policy.revision,
        &approved,
    ))?);
    Ok(Review {
        source: source.into(),
        token,
        files,
        revision: policy.revision,
        keys: approved,
    })
}

fn confined(root: &Path, path: &Path) -> Result<Stamp> {
    if !inside(root, root)
        || !inside(root, path)
        || path.parent() != Some(root)
        || path.extension().and_then(|s| s.to_str()) != Some("md")
        || super::is_private(path)
    {
        return Err(Error::Unavailable);
    }
    let m = fs::symlink_metadata(path).map_err(|_| Error::Unavailable)?;
    if !m.is_file() || m.len() > 200_000 {
        return Err(Error::Unavailable);
    }
    Ok(Stamp {
        id: identity(path)?,
        modified: m.modified().map_err(|_| Error::Unavailable)?,
        len: m.len(),
    })
}

// Recheck the identity and review of a stored excerpt without reading any
// document body or admitting a renamed, edited or unlinked revision.
pub(super) fn current(policy: &Policy, event: &Event) -> bool {
    if !matches!(event.source.as_str(), "notes" | "meetings")
        || !policy.allows(event)
        || policy.blocked_notes.contains(&event.native_id)
    {
        return false;
    }
    policy.links.iter().any(|link| {
        link.source == event.source
            && event.project_hints == [link.project.as_str()]
            && event.at >= link.start
            && link.root(policy).is_some()
            && event.origins.iter().map(Path::new).any(|path| {
                eligible(path)
                    && path.parent() == Some(&link.path)
                    && confined(&link.path, path).is_ok_and(|stamp| {
                        stamp.id == event.native_id
                            && stamp
                                .modified
                                .duration_since(UNIX_EPOCH)
                                .is_ok_and(|d| d.as_millis() == event.at as u128)
                            && (!policy.requires_note_review(&link.source)
                                || stamp.review_key(path).is_ok_and(|key| {
                                    policy.sources[&link.source].reviewed_notes.contains(&key)
                                }))
                    })
            })
    })
}

fn action(body: &str) -> Option<String> {
    let mut actions = false;
    for line in body.lines().map(str::trim) {
        if matches!(
            line.trim_start_matches('#')
                .trim()
                .to_ascii_lowercase()
                .as_str(),
            "transcript" | "on screen"
        ) {
            break;
        }
        if line
            .trim_start_matches('#')
            .trim()
            .trim_matches('*')
            .trim_end_matches(':')
            .eq_ignore_ascii_case("Action items")
        {
            actions = true;
            continue;
        }
        if line.starts_with('#') {
            actions = false;
        }
        if !actions {
            continue;
        }
        let Some(item) = line.strip_prefix("- ").or_else(|| line.strip_prefix("* ")) else {
            continue;
        };
        let item = item.strip_prefix("[ ] ").unwrap_or(item);
        let Some((owner, text)) = item.split_once('→').or_else(|| item.split_once("->")) else {
            continue;
        };
        if owner.trim().trim_matches('*').eq_ignore_ascii_case("me") && !text.trim().is_empty() {
            return Some(format!(
                "Suggested for Me — {}",
                text.trim().chars().take(145).collect::<String>()
            ));
        }
    }
    None
}

fn read_change(path: &Path, cursor: &Cursor, project_root: &Path) -> Result<Option<Event>> {
    let Cursor { policy, link, .. } = cursor;
    let name = path.to_str().ok_or(Error::Unavailable)?;
    let stamp = confined(&link.path, path)?;
    let at = i64::try_from(
        stamp
            .modified
            .duration_since(UNIX_EPOCH)
            .map_err(|_| Error::Unavailable)?
            .as_millis(),
    )
    .map_err(|_| Error::Unavailable)?;
    let mut event = Event {
        source: link.source.clone(),
        native_id: stamp.id.clone(),
        revision: format!("{at}:{}", stamp.len),
        at,
        origins: [
            name.to_owned(),
            project_root.to_str().ok_or(Error::Unavailable)?.into(),
        ]
        .into(),
        project_hints: vec![link.project.clone()],
        kind: "note".into(),
        local_ref: stamp.id.clone(),
        evidence: String::new(),
        indivisible: true,
    };
    if policy.blocked_notes.contains(&stamp.id) || at < link.start || !policy.allows(&event) {
        return Ok(None);
    }
    if policy.requires_note_review(&link.source)
        && !policy.sources[&link.source]
            .reviewed_notes
            .contains(&stamp.review_key(path)?)
    {
        return Err(Error::Unavailable);
    }
    let text = crate::commands::read_vault(link.path.to_str().ok_or(Error::Unavailable)?, name)
        .map_err(|_| Error::Unavailable)?;
    if confined(&link.path, path)? != stamp || link.root(policy) != Some(project_root) {
        return Err(Error::Unavailable);
    }
    let text = text.replace("\r\n", "\n");
    let Some((header, body)) = text
        .strip_prefix("---\n")
        .and_then(|s| s.split_once("\n---\n"))
    else {
        return Err(Error::Unavailable);
    };
    let mut date = None;
    let mut kind = None;
    for line in header.lines() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let value = value.trim().trim_matches('"');
        match key.trim().to_ascii_lowercase().as_str() {
            "date" if date.is_none() => date = Some(value),
            "type" if kind.is_none() => kind = Some(value),
            "date" | "type" => return Err(Error::Unavailable),
            "generated" | "export" => return Ok(None),
            "audio" | "video" | "origin" | "source" => {
                let origin = Path::new(value);
                if value.is_empty() {
                    return Err(Error::Unavailable);
                }
                if policy.excludes(value) {
                    return Ok(None);
                }
                if !origin.is_absolute()
                    || value.starts_with(['\\', '/']) && cfg!(windows)
                    || origin
                        .components()
                        .any(|c| matches!(c, std::path::Component::ParentDir))
                {
                    return Err(Error::Unavailable);
                }
                // Keep both names for later deletion. Resolve metadata only,
                // never read a recording or any referenced file contents.
                let canonical = origin.canonicalize().map_err(|_| Error::Unavailable)?;
                let resolved = canonical.to_str().ok_or(Error::Unavailable)?;
                if policy.excludes(resolved) || super::is_private(&canonical) {
                    return Ok(None);
                }
                if !canonical.is_file() || identity(&canonical).is_err() {
                    return Err(Error::Unavailable);
                }
                event.origins.insert(resolved.into());
                event.origins.insert(value.into());
            }
            _ => {}
        }
    }
    if !matches!(
        (link.source.as_str(), kind),
        ("meetings", Some("meeting")) | ("notes", None | Some("note"))
    ) || text.to_ascii_lowercase().contains("generated by cipher")
    {
        return Ok(None);
    }
    let Some(date) = date.and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()) else {
        return Err(Error::Unavailable);
    };
    // Both the original document date and this revision must be admissible.
    // Never restamp old meeting content with a later save or rename.
    event.at = date.timestamp_millis();
    if event.at > at {
        return Err(Error::Unavailable);
    }
    if event.at < link.start || !policy.allows(&event) {
        return Ok(None);
    }
    event.at = at;
    event.revision = digest(&text);
    if !policy.allows(&event) {
        return Ok(None);
    }
    if let Some(suggestion) = action(body) {
        event.kind = "suggestion".into();
        event.evidence = suggestion;
    } else {
        event.evidence = format!(
            "Updated {}",
            path.file_name()
                .and_then(|n| n.to_str())
                .ok_or(Error::Unavailable)?
        );
    }
    Ok(Some(event))
}

pub(super) fn note_changes(root: &Path, cursor: &Cursor, redactor: &Redactor) -> Result<Batch> {
    let Cursor { policy, link, now } = cursor;
    if link.path != root
        || !matches!(link.source.as_str(), "meetings" | "notes")
        || !policy.enabled(&link.source)
        || !policy.links.iter().any(|l| std::ptr::eq(l, *link))
    {
        return Err(Error::Unavailable);
    }
    let project_root = link.root(policy).ok_or(Error::Unavailable)?;
    let mut batch = Batch {
        collected_at: *now,
        expected_policy_revision: policy.revision,
        ..Default::default()
    };
    let mut gap = policy.sources[&link.source].needs_review;
    for entry in fs::read_dir(root).map_err(|_| Error::Unavailable)? {
        let path = entry.map_err(|_| Error::Unavailable)?.path();
        if !eligible(&path) {
            continue;
        }
        let name = path.to_str().ok_or(Error::Unavailable)?;
        // A filename hidden from the review list cannot be approved. Exclude
        // it before reading or it would block every other reviewed document.
        if policy.excludes(name) || redactor.text(name) != name {
            // Do not open the document for content. Retain only a file ID
            // so an excluded note cannot reappear with a different name.
            if inside(root, &path) && path.is_file() && !super::is_private(&path) {
                if let Ok(id) = identity(&path) {
                    batch.blocked_notes.insert(id);
                }
            }
            continue;
        }
        match read_change(&path, cursor, project_root) {
            Ok(Some(event)) => batch.events.push(event),
            Ok(None) => {}
            Err(_) => gap = true,
        }
    }
    if gap {
        batch.statuses.insert(link.source.clone(), "gap".into());
    }
    Ok(batch)
}

pub(super) fn scan(
    scan: &mut Scan<'_>,
    blocked: &mut std::collections::BTreeSet<String>,
) -> std::result::Result<(), &'static str> {
    let mut found = false;
    let source = scan.source;
    for link in scan.policy.links.iter().filter(|l| l.source == source) {
        if link
            .path
            .to_str()
            .is_some_and(|path| scan.policy.excludes(path))
        {
            continue;
        }
        let cursor = Cursor {
            policy: scan.policy,
            link,
            now: scan.now,
        };
        match note_changes(&link.path, &cursor, scan.redactor) {
            Err(_) => scan.gap = true,
            Ok(batch) => {
                found = true;
                scan.gap |= !batch.statuses.is_empty();
                blocked.extend(batch.blocked_notes);
                for event in batch.events {
                    scan.stage(event);
                }
            }
        }
    }
    if found {
        Ok(())
    } else {
        Err("disconnected")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::continuity::{sources::project, store::Store, Change, Control};
    use std::time::{Duration, UNIX_EPOCH};

    const T: i64 = 1_800_000_000_000;

    fn write_note(path: &Path, at: i64, modified: i64) {
        write_with_header(path, at, modified, "");
    }

    fn write_with_header(path: &Path, at: i64, modified: i64, header: &str) {
        let date = chrono::DateTime::from_timestamp_millis(at)
            .unwrap()
            .to_rfc3339();
        fs::write(path, format!("---\ntype: meeting\ndate: {date}\n{header}---\n## Summary\nAction items:\n- Someone else → skip\n- Me → verify cut\n## Transcript\nPRIVATE")).unwrap();
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_millis(modified as u64))
            .unwrap();
    }

    fn make_junction(junction: &Path, outside: &Path) {
        #[cfg(windows)]
        assert!(std::process::Command::new("cmd")
            .args(["/d", "/c", "mklink", "/J"])
            .arg(junction)
            .arg(outside)
            .output()
            .unwrap()
            .status
            .success());
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside, junction).unwrap();
    }

    fn apply(db: &mut Store, change: Change, at: i64) {
        let generation = db.policy(at).unwrap().generation;
        db.apply_control(Control { generation, change }, at)
            .unwrap();
    }

    fn selected(base: &Path, roots: &[&Path]) -> Store {
        let mut db = Store::open(&base.join("db")).unwrap();
        apply(
            &mut db,
            Change::SelectedRoot {
                revision: 0,
                path: base.into(),
            },
            T - 10,
        );
        for root in roots {
            apply(
                &mut db,
                Change::SelectedLink {
                    source: "meetings".into(),
                    project: project(base),
                    path: root.to_path_buf(),
                },
                T - 10,
            );
        }
        db
    }

    fn enable(db: &mut Store, now: i64) {
        apply(
            db,
            Change::Source {
                source: "meetings".into(),
                enabled: true,
                import_days: Some(1),
            },
            now,
        );
    }

    fn exclude(db: &mut Store, path: &Path, now: i64) {
        apply(
            db,
            Change::Exclusion {
                origin: path.to_str().unwrap().into(),
                excluded: true,
            },
            now,
        );
    }

    fn changes(db: &Store) -> Batch {
        let policy = db.policy(T + 10).unwrap();
        let link = &policy.links[0];
        note_changes(
            &link.path,
            &Cursor {
                policy: &policy,
                link,
                now: T + 10,
            },
            &Redactor::load(),
        )
        .unwrap()
    }

    #[test]
    fn deleted_note_revalidated_at_both_draft_boundaries() {
        use crate::{
            commands::{state_env_lock, TestProfile},
            continuity::{
                drafts::Claim,
                grants::{tests::setup, DraftRequest},
                sources::{Agenda, Collector, RevisionCache},
            },
        };
        use chrono::{Local, TimeZone, Timelike};
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _profile = TestProfile::new("synthetic-notes", true);
        for after_claim in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            let base = dir.path().canonicalize().unwrap();
            let root = base.join("meetings");
            fs::create_dir(&root).unwrap();
            let file = root.join("meeting.md");
            write_note(&file, T, T);
            let mut db = selected(&base, &[&root]);
            enable(&mut db, T);
            let batch = Collector::new(&db, &[], &mut RevisionCache::default())
                .collect(Default::default(), T + 10)
                .unwrap();
            db.commit_batch(batch).unwrap();
            let (_, _, mut scope) = setup();
            scope.sources = ["meetings".into()].into();
            scope.project_id = project(&base);
            let agenda = Agenda::default();
            let now = T + 60_000;
            let local = Local.timestamp_millis_opt(now).unwrap();
            scope.trigger = crate::continuity::grants::Trigger::Daily {
                minute: (local.hour() * 60 + local.minute()) as u16,
            };
            scope.expires_at = now + 60_000;
            let grant = db
                .enable_grant(scope, db.policy(T).unwrap().generation, &agenda, T + 10)
                .unwrap();
            let req = DraftRequest {
                grant,
                occurrence: local.date_naive().to_string(),
            };
            let revision = Some(db.policy(T).unwrap().revision);
            if after_claim {
                let Claim::New(work) = db.claim(req, revision, &agenda, now).unwrap() else {
                    panic!()
                };
                fs::remove_file(&file).unwrap();
                assert!(db.finish(work.compose(), revision, &agenda, now).is_err());
            } else {
                fs::remove_file(&file).unwrap();
                assert!(db.claim(req, revision, &agenda, now).is_err());
                assert_eq!(db.grants().unwrap()[0].remaining, 1);
            }
            assert!(!db
                .db
                .prepare("SELECT 1 FROM drafts")
                .unwrap()
                .exists([])
                .unwrap());
        }
    }

    #[test]
    fn recall_only_current_local_note_evidence() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        let root = base.join("meetings");
        fs::create_dir(&root).unwrap();
        let file = root.join("meeting.md");
        write_note(&file, T, T);
        let mut db = selected(&base, &[&root]);
        enable(&mut db, T);
        db.commit_batch(changes(&db)).unwrap();
        let ask = || {
            let scope = serde_json::from_value(serde_json::json!({
                "projectId":project(&base),"crossProject":false,"policyRevision":3
            }))
            .unwrap();
            serde_json::to_value(db.answer("verify cut?", &scope, T + 10).unwrap()).unwrap()
        };
        let found = ask();
        assert_eq!(
            found["evidence"][0]["text"],
            "Suggested for Me — verify cut"
        );
        assert!(!found.to_string().contains("PRIVATE"));
        assert!(found["preview"].is_null());
        fs::remove_file(&file).unwrap();
        assert_eq!(ask()["evidence"], serde_json::json!([]));
    }

    fn review_and_confirm(db: &mut Store, now: i64) {
        let policy = db.policy(now).unwrap();
        let preview = review(&policy, "meetings").unwrap();
        let token = preview.token.clone();
        apply(
            db,
            preview
                .confirm("meetings", &token, policy.revision)
                .unwrap(),
            now,
        );
    }

    #[test]
    fn canonical_media_provenance() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().canonicalize().unwrap();
        let root = base.join("meetings");
        let media = base.join("recordings");
        let alias = base.join("alias");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&media).unwrap();
        make_junction(&alias, &media);
        let mut db = selected(&base, &[&root]);
        enable(&mut db, T - 5);
        let wav = media.join("meeting.wav");
        fs::write(&wav, b"synthetic").unwrap();
        let field = |name: &str| {
            format!(
                "audio: {}\n",
                alias
                    .join(name)
                    .to_str()
                    .unwrap()
                    .trim_start_matches(r"\\?\")
                    .replace('\\', "/")
            )
        };
        write_with_header(&root.join("meeting.md"), T, T, &field("meeting.wav"));
        let batch = changes(&db);
        assert_eq!(batch.events.len(), 1);
        assert!(batch.events[0].origins.contains(wav.to_str().unwrap()));
        db.commit_batch(batch).unwrap();
        exclude(&mut db, &media, T + 1);
        assert!(db.events().unwrap().is_empty());
        assert!(db.checkpoints().unwrap().is_empty());
        write_with_header(&root.join("other.md"), T + 2, T + 2, &field("meeting.wav"));
        write_with_header(
            &root.join("missing.md"),
            T + 2,
            T + 2,
            &field("missing.wav"),
        );
        let private = crate::continuity::store::private_root().unwrap();
        fs::create_dir_all(&private).unwrap();
        let secret = private.join("data.wav");
        fs::write(&secret, b"fixture").unwrap();
        let video = format!(
            "video: {}\n",
            secret.to_str().unwrap().trim_start_matches(r"\\?\")
        );
        write_with_header(&root.join("private.md"), T + 2, T + 2, &video);
        assert!(changes(&db).events.is_empty());
    }

    #[test]
    fn uncertain_notes_do_not_advance_the_cursor() {
        use crate::continuity::sources::{Collector, ContextInput, RevisionCache};
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().canonicalize().unwrap();
        let root = base.join("meetings");
        fs::create_dir(&root).unwrap();
        let mut db = selected(&base, &[&root]);
        enable(&mut db, T - 1);
        write_note(&root.join("valid.md"), T, T);
        let uncertain = root.join("uncertain.md");
        for header in ["audio: unavailable.wav\n", "date: conflicting\n"] {
            write_with_header(&uncertain, T, T, header);
            let mut cache = RevisionCache::default();
            let batch = Collector::new(&db, &[], &mut cache)
                .collect(ContextInput::default(), T + 1)
                .unwrap();
            assert_eq!(batch.events.len(), 1);
            assert_eq!(batch.statuses["meetings"], "gap");
            assert!(!batch.cursors.contains_key("meetings"));
        }
    }

    #[test]
    fn excluded_renames_at_setup_and_while_enabled() {
        for (folder, enabled) in [(false, false), (true, false), (true, true)] {
            let tmp = tempfile::tempdir().unwrap();
            let base = tmp.path().canonicalize().unwrap();
            let root = base.join("public");
            let other = base.join("restricted");
            fs::create_dir(&root).unwrap();
            fs::create_dir(&other).unwrap();
            let source = if folder { &other } else { &root };
            let original = source.join("private.md");
            let mut db = selected(&base, &[&root, &other]);
            if enabled {
                enable(&mut db, T - 5);
            }
            write_note(&original, T - 1, T - 1);
            exclude(&mut db, if folder { &other } else { &original }, T);
            fs::rename(&original, root.join("renamed.md")).unwrap();
            if !enabled {
                assert!(!db.policy(T).unwrap().can_backfill("meetings"));
                enable(&mut db, T + 1);
            }
            drop(db);
            let mut db = Store::open(&base.join("db")).unwrap();
            write_note(&root.join("new.md"), T + 2, T + 2);
            assert!(changes(&db).events.is_empty());
            review_and_confirm(&mut db, T + 3);
            let result = changes(&db);
            assert_eq!(result.events.len(), 1, "folder={folder}, enabled={enabled}");
            assert_eq!(result.events[0].at, T + 2);
        }
    }

    #[test]
    fn redacted_filenames_do_not_prevent_reviewing_other_notes() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().canonicalize().unwrap();
        let root = base.join("public");
        let other = base.join("restricted");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&other).unwrap();
        let mut db = selected(&base, &[&root, &other]);
        enable(&mut db, T - 5);
        exclude(&mut db, &other, T);
        write_note(&root.join("sk-test-VALUE-123.md"), T + 1, T + 1);
        write_note(&root.join("public.md"), T + 2, T + 2);
        let preview = review(&db.policy(T + 3).unwrap(), "meetings").unwrap();
        assert_eq!(preview.files, [root.join("public.md").to_str().unwrap()]);
        review_and_confirm(&mut db, T + 3);
        let batch = changes(&db);
        assert_eq!(batch.events.len(), 1);
        assert!(batch.statuses.is_empty());
    }

    #[test]
    fn created_after_folder_exclusion_needs_review() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().canonicalize().unwrap();
        let root = base.join("public");
        let other = base.join("restricted");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&other).unwrap();
        let mut db = selected(&base, &[&root, &other]);
        enable(&mut db, T - 5);
        exclude(&mut db, &other, T);
        let pending = other.join("private.md");
        write_note(&pending, T + 1, T + 1);
        fs::rename(&pending, root.join("moved.md")).unwrap();
        write_note(&root.join("public.md"), T + 2, T + 2);
        let batch = changes(&db);
        assert!(batch.events.is_empty());
        assert_eq!(batch.statuses["meetings"], "gap");
        fs::rename(root.join("moved.md"), &pending).unwrap();
        review_and_confirm(&mut db, T + 3);
        drop(db);
        let db = Store::open(&base.join("db")).unwrap();
        let batch = changes(&db);
        assert_eq!(batch.events.len(), 1);
        assert!(batch.statuses.is_empty());
        // An earlier review cannot bless a future arrival or rewrite.
        fs::rename(&pending, root.join("late.md")).unwrap();
        write_note(&root.join("public.md"), T + 4, T + 4);
        assert!(changes(&db).events.is_empty());
    }

    #[test]
    fn review_does_not_authorize_intervening_moves_and_edits() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().canonicalize().unwrap();
        let root = base.join("allowed");
        let private = base.join("private");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&private).unwrap();
        let mut db = selected(&base, &[&root, &private]);
        enable(&mut db, T - 5);
        exclude(&mut db, &private, T);
        write_note(&root.join("stable.md"), T + 1, T + 1);
        write_note(&root.join("edited.md"), T + 1, T + 1);
        let preview = review(&db.policy(T + 2).unwrap(), "meetings").unwrap();
        write_note(&private.join("hidden.md"), T + 3, T + 3);
        fs::rename(private.join("hidden.md"), root.join("late.md")).unwrap();
        write_note(&root.join("edited.md"), T + 1, T + 3);
        assert_eq!(preview.files.len(), 2);
        let token = preview.token.clone();
        let revision = db.policy(T + 4).unwrap().revision;
        assert!(preview
            .clone()
            .confirm("meetings", "stale", revision)
            .is_err());
        assert!(preview
            .clone()
            .confirm("meetings", &token, revision + 1)
            .is_err());
        assert!(db
            .apply_control(
                Control {
                    generation: db.policy(T + 4).unwrap().generation,
                    change: Change::Reconnect {
                        source: "meetings".into()
                    }
                },
                T + 4
            )
            .is_err());
        apply(
            &mut db,
            preview.confirm("meetings", &token, revision).unwrap(),
            T + 4,
        );
        let batch = changes(&db);
        assert_eq!(batch.events.len(), 1);
        assert!(batch.events[0]
            .origins
            .contains(root.join("stable.md").to_str().unwrap()));
        assert_eq!(batch.statuses["meetings"], "gap");
    }

    #[test]
    fn mixed_case_export() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().canonicalize().unwrap();
        let root = base.join("meetings");
        fs::create_dir(&root).unwrap();
        let mut db = selected(&base, &[&root]);
        enable(&mut db, T - 1);
        write_note(&root.join("report.EXPORT.md"), T, T);
        write_note(&root.join("ordinary.MD"), T, T);
        assert!(changes(&db).events.is_empty());
        assert!(changes(&db).statuses.is_empty());
    }

    #[test]
    fn moved_meeting() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().canonicalize().unwrap();
        let root = base.join("notes");
        let outside = base.join("outside");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&outside).unwrap();
        let junction = root.join("alias");
        make_junction(&junction, &outside);
        write_note(&outside.join("secret.md"), T, T);
        let note = root.join("meeting.md");
        write_note(&note, T, T);
        let mut db = Store::open(&base.join("db")).unwrap();
        apply(
            &mut db,
            Change::SelectedRoot {
                revision: 0,
                path: base.clone(),
            },
            T - 1,
        );
        apply(
            &mut db,
            Change::SelectedLink {
                source: "meetings".into(),
                project: project(&base),
                path: root.clone(),
            },
            T - 1,
        );
        apply(
            &mut db,
            Change::Source {
                source: "meetings".into(),
                enabled: true,
                import_days: None,
            },
            T - 1,
        );
        let collect = |db: &Store, now| {
            let policy = db.policy(now).unwrap();
            let cursor = Cursor {
                policy: &policy,
                link: &policy.links[0],
                now,
            };
            note_changes(&root, &cursor, &Redactor::load()).unwrap()
        };
        let junction_read = confined(&root, &junction.join("secret.md"));
        assert!(junction_read.is_err());
        let batch = collect(&db, T);
        assert_eq!(batch.events.len(), 1);
        assert!(batch.events[0].evidence.contains("Me"));
        assert!(!batch.events[0].evidence.contains("PRIVATE"));
        db.commit_batch(batch).unwrap();
        assert_eq!(db.checkpoints().unwrap()[0].action.provenance, "inferred");
        apply(
            &mut db,
            Change::Exclusion {
                origin: note.to_str().unwrap().into(),
                excluded: true,
            },
            T + 1,
        );
        let moved = root.join("changed.md");
        fs::rename(&note, &moved).unwrap();
        write_note(&moved, T, T + 2);
        assert!(collect(&db, T + 2).events.is_empty());
        // A file excluded before the first read never creates an event.
        write_note(&note, T + 2, T + 2);
        let blocked = collect(&db, T + 2);
        assert!(blocked.events.is_empty());
        db.commit_batch(blocked).unwrap();
        fs::rename(&note, root.join("alias.md")).unwrap();
        drop(db);
        let mut db = Store::open(&base.join("db")).unwrap();
        assert!(collect(&db, T + 2).events.is_empty());
        apply(&mut db, Change::Pause { paused: true }, T + 3);
        apply(&mut db, Change::Pause { paused: false }, T + 5);
        write_note(&root.join("mixed.md"), T + 4, T + 6);
        let mixed_note = collect(&db, T + 6).events.pop();
        assert!(mixed_note.is_none());
        review_and_confirm(&mut db, T + 7);
        assert!(collect(&db, T + 8).events.is_empty());
        write_note(&root.join("new.md"), T + 8, T + 8);
        // An excluded filename can also be recreated and moved between polls.
        write_note(&note, T + 8, T + 8);
        fs::rename(&note, root.join("late.md")).unwrap();
        assert!(collect(&db, T + 8).events.is_empty());
        fs::rename(root.join("late.md"), &note).unwrap();
        review_and_confirm(&mut db, T + 9);
        assert_eq!(collect(&db, T + 9).events.len(), 1);
        // Exercise the real collector, with only the synthetic notes enabled.
        use crate::continuity::sources::{Collector, ContextInput, RevisionCache};
        let mut cache = RevisionCache::default();
        write_note(&root.join("ignore.export.md"), T + 8, T + 8);
        let batch = Collector::new(&db, &[], &mut cache)
            .collect(ContextInput::default(), T + 10)
            .unwrap();
        assert_eq!(batch.cursors["meetings"], T + 10);
        assert_eq!(batch.events.len(), 1);
        assert_eq!(batch.events[0].project_hints, [project(&base)]);
        assert_eq!(batch.events[0].evidence, "Suggested for Me — verify cut");
        // Dependency guard: the adapter may call the confined reader, never
        // recorder APIs. No audio device or background service is initialized.
        let production = include_str!("notes.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        let recorder_starts = production.matches("start_recording").count();
        assert_eq!(recorder_starts, 0);
        assert!(!production.contains("recorder::"));
    }
}
