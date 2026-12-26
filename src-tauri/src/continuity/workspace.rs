//! Selected roots only. Never invoke Git (config, hooks and external helpers)
//! or read the contents of arbitrary user files.
use super::{
    sources::{digest, project, Scan},
    Event,
};
use std::{
    fs,
    path::{Component, Path},
    time::UNIX_EPOCH,
};

pub(super) fn inside(root: &Path, path: &Path) -> bool {
    path.canonicalize()
        .is_ok_and(|resolved| resolved.starts_with(root) && resolved == path)
}

pub(super) fn scan(scan: &mut Scan<'_>, roots: &[std::path::PathBuf]) -> Result<(), &'static str> {
    let mut found = false;
    for path in roots {
        let Some(root) = scan.verified(path) else {
            scan.gap = true;
            continue;
        };
        // The caller persists the canonical path at selection. Never adopt
        // a junction or symlink target substituted after that selection.
        if root != *path || generated(&root) {
            scan.gap = true;
            continue;
        }
        if scan.source == "files" {
            found = true;
            files(scan, &root, &root);
        } else {
            match head(scan, &root) {
                Some(event) => {
                    found = true;
                    scan.stage(event)
                }
                None => scan.gap = true,
            }
        }
    }
    if found {
        Ok(())
    } else {
        Err("disconnected")
    }
}

fn generated(path: &Path) -> bool {
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    name.starts_with('.')
        // Reviewed memory-inbox copies may land under a watched root.
        || name.strip_prefix("handoff-").and_then(|s| s.strip_suffix(".md"))
            .is_some_and(|key| key.len() == 16 && key.bytes().all(|b| b.is_ascii_hexdigit()))
        || name.ends_with('~')
        || name.starts_with("~$")
        || matches!(
            name.as_str(),
            "dist"
                | "dist-snapshot"
                | "target"
                | "build"
                | "out"
                | "node_modules"
                | "coverage"
                | "__pycache__"
                | "cipher-manager"
                | "cipher-jobs"
                | "cipher-deck"
        )
        || matches!(
            path.extension().and_then(|s| s.to_str()),
            Some("tmp" | "swp" | "pyc" | "log" | "obj" | "pdb")
        )
}

fn modified(m: &fs::Metadata) -> Option<i64> {
    m.modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis()
        .try_into()
        .ok()
}

fn files(scan: &mut Scan<'_>, root: &Path, dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        scan.gap = true;
        return;
    };
    for entry in entries {
        let Ok(entry) = entry else {
            scan.gap = true;
            continue;
        };
        let path = entry.path();
        if generated(&path) || !inside(root, &path) || scan.excluded(&path) {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            scan.gap = true;
            continue;
        };
        if meta.is_dir() {
            files(scan, root, &path);
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        let Some(at) = modified(&meta) else { continue };
        if at < scan.earliest() {
            continue;
        }
        let origin = path.to_string_lossy().into_owned();
        let name = path.strip_prefix(root).unwrap_or(&path).display();
        scan.stage(Event {
            source: "files".into(),
            native_id: digest(&origin),
            revision: format!("{}:{}", at, meta.len()),
            at,
            origins: [origin.clone()].into(),
            project_hints: vec![project(root)],
            kind: "save".into(),
            local_ref: origin,
            evidence: format!("Saved {name}"),
            indivisible: false,
        });
    }
}

fn head(scan: &Scan<'_>, root: &Path) -> Option<Event> {
    let git = root.join(".git");
    if !inside(root, &git) || !git.is_dir() || scan.excluded(&git) {
        return None;
    }
    let read = |path: &Path| {
        if !inside(&git, path) || scan.excluded(path) {
            return None;
        }
        let meta = fs::metadata(path).ok()?;
        if !meta.is_file() || meta.len() > 4096 {
            return None;
        }
        Some((fs::read_to_string(path).ok()?, modified(&meta)?))
    };
    let path = git.join("HEAD");
    let (head, stamp) = read(&path)?;
    let mut origins = std::collections::BTreeSet::from([path.to_string_lossy().into_owned()]);
    let (oid, at) = if let Some(reference) = head.trim().strip_prefix("ref: ") {
        if !reference.starts_with("refs/heads/")
            || reference.contains(['\\', ':'])
            || Path::new(reference)
                .components()
                .any(|c| !matches!(c, Component::Normal(_)))
        {
            return None;
        }
        let path = git.join(reference);
        origins.insert(path.to_string_lossy().into_owned());
        read(&path)?
    } else {
        (head, stamp)
    };
    let oid = oid.trim();
    if !matches!(oid.len(), 40 | 64) || !oid.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let id = project(root);
    Some(Event {
        source: "git".into(),
        native_id: id.clone(),
        revision: format!("{oid}:{at}"),
        at,
        origins,
        project_hints: vec![id],
        kind: "head".into(),
        local_ref: root.to_string_lossy().into_owned(),
        evidence: format!("Git HEAD {}", &oid[..12]),
        indivisible: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::continuity::{
        sources::{Collector, ContextInput, RevisionCache},
        store::Store,
        Change, Control,
    };
    #[test]
    fn reviewed_memory_copy_is_not_a_save() {
        assert!(generated(Path::new(
            "output/memory/handoff-0123456789abcdef.md"
        )));
        assert!(!generated(Path::new("output/memory/handoff-review.md")));
    }

    fn link_dir(target: &Path, link: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
        #[cfg(windows)]
        assert!(std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .output()
            .unwrap()
            .status
            .success());
    }

    #[test]
    fn replaced_selected_root() {
        const NOW: i64 = 1_800_000_000_000;
        let tmp = tempfile::tempdir().unwrap();
        let mut db = Store::open(&tmp.path().join("db")).unwrap();
        for (generation, source) in [(0, "files"), (1, "git")] {
            db.apply_control(
                Control {
                    generation,
                    change: Change::Source {
                        source: source.into(),
                        enabled: true,
                        import_days: None,
                    },
                },
                NOW - 100,
            )
            .unwrap();
        }
        let root = tmp.path().join("selected");
        fs::create_dir(&root).unwrap();
        let selected = [root.canonicalize().unwrap()];
        fs::remove_dir(&root).unwrap();
        let outside = tmp.path().join("outside");
        fs::create_dir_all(outside.join(".git")).unwrap();
        for (name, value) in [
            ("secret.txt", "private".to_owned()),
            (".git/HEAD", "b".repeat(40)),
        ] {
            let path = outside.join(name);
            fs::write(&path, value).unwrap();
            fs::File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(UNIX_EPOCH + std::time::Duration::from_millis(NOW as u64 - 1))
                .unwrap();
        }
        link_dir(&outside, &root);
        let batch = Collector::new(&db, &selected, &mut RevisionCache::default())
            .collect(ContextInput::default(), NOW)
            .unwrap();
        assert!(batch.events.is_empty());
        assert_eq!(batch.statuses["files"], "disconnected");
        assert_eq!(batch.statuses["git"], "disconnected");
        assert!(batch.cursors.is_empty());
    }
    #[test]
    fn escaped_root() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("project");
        fs::create_dir(&root).unwrap();
        fs::write(tmp.path().join("outside"), "").unwrap();
        assert!(!inside(
            &root.canonicalize().unwrap(),
            &root.join("../outside")
        ));
        link_dir(tmp.path(), &root.join("link"));
        assert!(!inside(&root.canonicalize().unwrap(), &root.join("link")));
    }
}
