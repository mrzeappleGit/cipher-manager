//! Stream individual dated messages. Provider summaries combine history across
//! consent intervals and cannot be used as evidence.
use super::{
    sources::{digest, project, segment, RevisionCache, Scan},
    workspace::inside,
    Event,
};
use crate::{antigravity, codex, commands::is_safe_segment, parse};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

pub(super) fn scan(
    scan: &mut Scan<'_>,
    root: &Path,
    cache: &mut RevisionCache,
) -> Result<(), &'static str> {
    let root = scan.verified(root).ok_or("disconnected")?;
    let (base, depth) = match scan.source {
        "claude" => (root.join("projects"), 1),
        "codex" => (root.join("sessions"), 3),
        _ => {
            let path = root.join("history.jsonl");
            if !inside(&root, &path) || !path.is_file() {
                return Err("disconnected");
            }
            if !scan.excluded(&path) {
                read(scan, &path, cache)
            }
            return Ok(());
        }
    };
    if !inside(&root, &base) || !base.is_dir() || scan.excluded(&base) {
        return Err("disconnected");
    }
    walk(scan, &base, depth, cache);
    Ok(())
}

fn walk(scan: &mut Scan<'_>, dir: &Path, depth: u8, cache: &mut RevisionCache) {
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
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if depth == 0
            && (!name.ends_with(".jsonl")
                || scan.source == "codex" && !name.starts_with("rollout-"))
        {
            continue;
        }
        if !inside(dir, &path) || scan.excluded(&path) {
            continue;
        }
        if depth > 0 && path.is_dir() {
            walk(scan, &path, depth - 1, cache)
        } else if depth == 0 && path.is_file() {
            read(scan, &path, cache)
        }
    }
}

fn read(scan: &mut Scan<'_>, file: &Path, cache: &mut RevisionCache) {
    let Ok(meta) = fs::metadata(file) else {
        scan.gap = true;
        return;
    };
    let Ok(modified) = meta.modified() else {
        scan.gap = true;
        return;
    };
    // Use mtime solely to find candidate files, never to date a message.
    if let Ok(time) = modified.duration_since(UNIX_EPOCH) {
        let since = scan
            .cursor
            .map_or(scan.earliest(), |c| c.saturating_sub(300_000));
        if (time.as_millis() as i64) < since {
            return;
        }
    }
    let key = digest(&format!("{}:{}", scan.source, file.display()));
    let stamp = (modified, meta.len(), scan.policy.revision, scan.now);
    if cache.unchanged(&key, stamp, scan.cursor) {
        return;
    }
    let mut session = Session::default();
    let mut future = false;
    let result = parse::read_events(file, |line| {
        if line["isSidechain"] == true || line["isMeta"] == true {
            return;
        }
        let Some(message) = session.message(scan.source, line, file) else {
            return;
        };
        // The provider can append a message while this scan is running.
        // Leave the file uncached so the next scan rechecks that message.
        if message.at > scan.now {
            future = true;
            return;
        }
        let text = message.text.trim();
        if text.is_empty() || message.at <= 0 || !is_safe_segment(&message.id) {
            return;
        }
        if message.kind == "user" {
            // buildMissionPrompt may be wrapped with the selected skill or a plan request.
            session.automated = text
                .lines()
                .any(|line| line.starts_with("Work toward the following user objective."))
                || text.contains("cipher-proposals");
            if codex::synthetic_prompt(text) {
                return;
            }
        }
        if session.automated || text.contains("cipher-proposals") {
            return;
        }
        if message.at < scan.earliest() {
            return;
        }
        let mut origins = std::collections::BTreeSet::from([
            file.to_string_lossy().into_owned(),
            format!("{}/{}", scan.source, message.id),
        ]);
        let mut hints = vec![];
        if let Some(path) = session.cwd.as_deref() {
            if scan.policy.excludes(&path.to_string_lossy()) {
                return;
            }
            if let Some(path) = scan.verified(path) {
                origins.insert(path.to_string_lossy().into_owned());
                hints.push(project(&path));
            } else if path.exists() || !path.is_absolute() {
                return;
            } else {
                origins.insert(path.to_string_lossy().into_owned());
            }
        }
        let cwd = session
            .cwd
            .as_ref()
            .and_then(|p| p.to_str())
            .unwrap_or_default();
        let native_project = match scan.source {
            "claude" => file
                .parent()
                .and_then(Path::file_name)
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_string(),
            "codex" => codex::codex_project_id(cwd),
            _ => antigravity::antigravity_project_id(cwd),
        };
        if !is_safe_segment(&native_project) {
            return;
        }
        let local_ref = format!(
            "/projects/{}/sessions/{}",
            segment(&native_project),
            segment(&message.id)
        );
        let native_id = format!(
            "{}/{}/{}",
            message.id,
            message.kind,
            line["uuid"]
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| message.at.to_string())
        );
        scan.stage(Event {
            source: scan.source.into(),
            native_id,
            revision: digest(text),
            at: message.at,
            origins,
            project_hints: hints,
            kind: message.kind.into(),
            local_ref,
            evidence: text.to_owned(),
            indivisible: false,
        });
    });
    if !matches!(result, Ok(true)) {
        scan.gap = true;
    } else if !future {
        cache.remember(key, stamp, scan.cursor);
    }
}

#[derive(Default)]
struct Session {
    id: String,
    cwd: Option<PathBuf>,
    automated: bool,
    sidechain: bool,
}
struct Message {
    kind: &'static str,
    text: String,
    at: i64,
    id: String,
}

fn blocks(content: &Value, kind: &str) -> Option<String> {
    let items = content.as_array()?;
    if items
        .iter()
        .any(|v| matches!(v["type"].as_str(), Some("tool_use" | "tool_result")))
    {
        return None;
    }
    Some(
        items
            .iter()
            .filter(|v| v["type"] == kind)
            .filter_map(|v| v["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n"),
    )
}

impl Session {
    fn message(&mut self, source: &str, v: &Value, file: &Path) -> Option<Message> {
        if source == "antigravity" {
            if !antigravity::is_prompt(v) {
                return None;
            }
            self.cwd = v["workspace"].as_str().map(PathBuf::from);
            let conv = v["conversationId"].as_str()?;
            if !is_safe_segment(conv) {
                return None;
            }
            return Some(Message {
                kind: "user",
                text: v["display"].as_str()?.into(),
                at: v["timestamp"].as_i64()?,
                id: format!("antigravity-{conv}"),
            });
        }
        let p = &v["payload"];
        let (kind, text, id) = if source == "codex" {
            match v["type"].as_str()? {
                "session_meta" => {
                    self.id = p["id"].as_str().unwrap_or_default().into();
                    self.cwd = p["cwd"].as_str().map(PathBuf::from);
                    self.sidechain = p["source"].get("subagent").is_some()
                        || p["source"] == "exec"
                        || p["source"] == "subagent";
                    return None;
                }
                "turn_context" => {
                    if let Some(cwd) = p["cwd"].as_str() {
                        self.cwd = Some(cwd.into())
                    }
                    return None;
                }
                "response_item"
                    if p["type"] == "message" && !self.sidechain && !self.id.is_empty() => {}
                _ => return None,
            }
            let (kind, block) = match p["role"].as_str()? {
                "user" => ("user", "input_text"),
                "assistant" if p["phase"] == "final_answer" => ("answer", "output_text"),
                _ => return None,
            };
            (
                kind,
                blocks(&p["content"], block)?,
                format!("codex-{}", self.id),
            )
        } else {
            if let Some(path) = v["cwd"].as_str() {
                self.cwd = Some(path.into())
            }
            let m = &v["message"];
            let kind = match v["type"].as_str()? {
                "user" => "user",
                "assistant"
                    if matches!(
                        m["stop_reason"].as_str(),
                        Some("end_turn" | "stop_sequence")
                    ) =>
                {
                    "answer"
                }
                _ => return None,
            };
            let content = &m["content"];
            let text = match content.as_str() {
                Some(s) => s.to_string(),
                None => blocks(content, "text")?,
            };
            (kind, text, file.file_stem()?.to_str()?.to_owned())
        };
        let at = chrono::DateTime::parse_from_rfc3339(v["timestamp"].as_str()?)
            .ok()?
            .timestamp_millis();
        Some(Message { kind, text, id, at })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::continuity::{
        sources::{Collector, ContextInput},
        store::Store,
        Change, Control,
    };
    use std::time::Duration;

    #[test]
    fn unchanged_answer_after_scan_clock() {
        const NOW: i64 = 1_800_000_000_000;
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let mut db = Store::open(&root.join("db")).unwrap();
        db.apply_control(
            Control {
                generation: 0,
                change: Change::Source {
                    source: "claude".into(),
                    enabled: true,
                    import_days: None,
                },
            },
            NOW - 10,
        )
        .unwrap();
        let dir = root.join("projects/display");
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("thread.jsonl");
        let stamp = chrono::DateTime::from_timestamp_millis(NOW + 1)
            .unwrap()
            .to_rfc3339();
        fs::write(
            &file,
            serde_json::json!({"type":"assistant","cwd":root,"timestamp":stamp,
            "message":{"stop_reason":"end_turn","content":"ready"}})
            .to_string(),
        )
        .unwrap();
        fs::File::options()
            .write(true)
            .open(&file)
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_millis(NOW as u64 + 1))
            .unwrap();
        let provider = |_: &str| Some(root.to_owned());
        let mut cache = RevisionCache::default();
        let mut collect = |db: &Store, now| {
            Collector::new(db, &[], &mut cache)
                .with_provider(&provider)
                .collect(ContextInput::default(), now)
                .unwrap()
        };
        let first = collect(&db, NOW);
        assert!(first.events.is_empty());
        db.commit_batch(first).unwrap();
        let second = collect(&db, NOW + 30_000);
        assert_eq!(second.events.len(), 1);
        assert_eq!(second.events[0].evidence, "ready");
    }
}
