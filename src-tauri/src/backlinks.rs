//! Read-only incoming links. Paths in Markdown are compared as strings only.
use crate::commands::{list_vault_impl, read_vault, VAULT_MAX_FILES};
use std::path::Path;

// Stay below read_vault's 200,000-character preview limit, even for ASCII.
const MAX_NOTE_BYTES: u64 = 200_000;
const MAX_SCAN_BYTES: u64 = 16 * 1024 * 1024;
const MAX_ROWS: usize = 100;

#[derive(serde::Serialize, Debug)]
pub struct Backlink {
    pub rel: String,
    pub snippet: String,
}

#[derive(serde::Serialize, Debug, Default)]
pub struct Backlinks {
    pub rows: Vec<Backlink>,
    pub partial: bool,
}

#[tauri::command]
pub async fn vault_backlinks(dir: String, rel: String) -> Result<Backlinks, String> {
    tauri::async_runtime::spawn_blocking(move || vault_backlinks_impl(&dir, &rel))
        .await
        .map_err(|e| e.to_string())?
}

pub fn vault_backlinks_impl(dir: &str, rel: &str) -> Result<Backlinks, String> {
    let target = rel.replace('\\', "/").to_lowercase();
    if !target.ends_with(".md")
        || target.contains(':')
        || target.chars().any(char::is_control)
        || target
            .split('/')
            .any(|part| matches!(part, "" | "." | ".."))
    {
        return Err("Expected a vault-relative Markdown note".into());
    }
    let mut notes = list_vault_impl(dir)?;
    let capped = notes.len() == VAULT_MAX_FILES;
    let mut result = Backlinks {
        partial: capped,
        ..Default::default()
    };
    // Listing follows junctions and reports symlink metadata. Require a real
    // listed note at its own canonical path, including for the unread target.
    notes.retain_mut(|note| {
        let path = Path::new(&note.path);
        if !path.canonicalize().is_ok_and(|p| p == path)
            || !path
                .metadata()
                .is_ok_and(|m| m.is_file() && m.len() == note.size_bytes)
        {
            result.partial = true;
            return false;
        }
        note.name = note.name.replace('\\', "/");
        true
    });
    if notes
        .iter()
        .filter(|n| n.name.to_lowercase() == target)
        .count()
        != 1
    {
        return Err("Select a unique Markdown note listed in the vault".into());
    }
    // Like prep.ts, resolve old bare wiki names only when unique. A capped
    // listing can't prove uniqueness, but explicit paths still work.
    let basename = target.rsplit('/').next().unwrap();
    let unique = !capped
        && notes
            .iter()
            .filter(|n| n.name.rsplit('/').next().unwrap().to_lowercase() == basename)
            .count()
            == 1;
    let mut remaining = MAX_SCAN_BYTES;
    for note in notes {
        let source = note.name.to_lowercase();
        if source == target {
            continue;
        }
        if result.rows.len() == MAX_ROWS {
            result.partial = true;
            break;
        }
        if note.size_bytes > MAX_NOTE_BYTES.min(remaining) {
            result.partial = true;
            continue;
        }
        remaining -= note.size_bytes;
        let Ok(body) = read_vault(dir, &note.path) else {
            result.partial = true;
            continue;
        };
        if body.len() as u64 != note.size_bytes {
            result.partial = true;
            continue;
        }
        if let Some(snippet) = first_link(&body, |raw, wiki| {
            destination(raw, wiki, &source).is_some_and(|path| {
                if wiki && !path.contains('/') {
                    unique && path == basename
                } else {
                    path == target
                }
            })
        }) {
            result.rows.push(Backlink {
                rel: note.name,
                snippet,
            });
        }
    }
    Ok(result)
}

// Decode just the path (before any literal #fragment), preserving '+'.
fn decode(path: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(path.len());
    let mut iter = path.bytes();
    while let Some(b) = iter.next() {
        bytes.push(if b == b'%' {
            let high = (iter.next()? as char).to_digit(16)?;
            let low = (iter.next()? as char).to_digit(16)?;
            (high * 16 + low) as u8
        } else {
            b
        });
    }
    String::from_utf8(bytes).ok()
}

fn destination(raw: &str, wiki: bool, source: &str) -> Option<String> {
    let raw = raw.split('#').next()?.trim();
    let raw = if wiki { raw } else { raw.split('?').next()? };
    let path = decode(raw)?.replace('\\', "/").to_lowercase();
    if path.is_empty() || path.starts_with('/') || path.contains(':') {
        return None;
    }
    if wiki {
        return Some(if path.ends_with(".md") {
            path
        } else {
            format!("{path}.md")
        });
    }
    let mut parts: Vec<_> = source.split('/').collect();
    parts.pop(); // directory of the linking note
    for part in path.split('/') {
        match part {
            ".." => {
                parts.pop()?;
            }
            "." => {}
            "" => return None,
            _ => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

// Parse an inline Markdown destination, including balanced parentheses in
// filenames, angle brackets around paths with spaces and optional titles.
fn markdown_destination(rest: &str) -> Option<(&str, &str)> {
    let mut depth = 0;
    for (i, c) in rest.char_indices() {
        match c {
            '[' => break,
            '(' => depth += 1,
            ')' if depth > 0 => depth -= 1,
            ')' => {
                let inner = rest[..i].trim();
                let (dest, title) = if let Some(angle) = inner.strip_prefix('<') {
                    angle.split_once('>')?
                } else {
                    inner.split_once(char::is_whitespace).unwrap_or((inner, ""))
                };
                let title = title.trim();
                if !title.is_empty()
                    && ![('"', '"'), ('\'', '\''), ('(', ')')]
                        .iter()
                        .any(|&(start, end)| {
                            title.len() >= 2 && title.starts_with(start) && title.ends_with(end)
                        })
                {
                    return None;
                }
                return Some((dest, &rest[i + 1..]));
            }
            _ => {}
        }
    }
    None
}

fn snippet(before: &str, label: &str, after: &str) -> String {
    let start = before.char_indices().rev().nth(59).map_or(0, |(i, _)| i);
    before[start..]
        .chars()
        .chain(label.chars())
        .chain(after.chars())
        .take(180)
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn first_link(text: &str, matches: impl Fn(&str, bool) -> bool) -> Option<String> {
    let mut fence: Option<(char, usize)> = None;
    let mut ticks = 0;
    for line in text.lines() {
        if line.starts_with("    ") || line.starts_with('\t') {
            continue;
        }
        let mut rest = line.trim_start();
        if let Some((marker, width)) = fence {
            if rest.trim_end().trim_matches(marker).is_empty() && rest.trim_end().len() >= width {
                fence = None;
            }
            continue;
        }
        if rest.starts_with("```") || rest.starts_with("~~~") {
            let marker = rest.chars().next()?;
            fence = Some((marker, rest.len() - rest.trim_start_matches(marker).len()));
            ticks = 0;
            continue;
        }
        if rest.is_empty() {
            ticks = 0;
        }
        while let Some(i) = rest.find(['`', '[', '\\']) {
            rest = &rest[i..];
            if rest.starts_with('`') {
                let tail = rest.trim_start_matches('`');
                let width = rest.len() - tail.len();
                if ticks == 0 {
                    ticks = width;
                } else if ticks == width {
                    ticks = 0;
                }
                rest = tail;
                continue;
            }
            if ticks != 0 {
                rest = &rest[1..];
                continue;
            }
            if let Some(escaped) = rest.strip_prefix('\\') {
                let mut chars = escaped.chars();
                chars.next();
                rest = chars.as_str();
                continue;
            }
            let before = &line[..line.len() - rest.len()];
            let wiki = rest.starts_with("[[");
            rest = &rest[if wiki { 2 } else { 1 }..];
            let Some(end) = rest.find(['[', ']', '`']) else {
                break;
            };
            let inner = &rest[..end];
            rest = &rest[end..];
            let (raw, label, after) = if wiki {
                let Some(after) = rest.strip_prefix("]]") else {
                    continue;
                };
                let (raw, label) = inner.split_once('|').unwrap_or((inner, inner));
                (raw, label, after)
            } else {
                let Some((raw, after)) = rest.strip_prefix("](").and_then(markdown_destination)
                else {
                    continue;
                };
                if before.ends_with('!') {
                    rest = after;
                    continue;
                }
                (raw, inner, after)
            };
            if matches(raw, wiki) {
                return Some(snippet(
                    before,
                    if label.is_empty() { raw } else { label },
                    after,
                ));
            }
            rest = after;
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn write(root: &Path, rel: &str, body: impl AsRef<[u8]>) {
        let path = root.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, body).unwrap();
    }

    #[test]
    fn one_row_per_source_and_readable_context() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path();
        write(vault, "work/Café plan.md", "[[Café plan]]");
        write(
            vault,
            "people/Rob.md",
            "first line\nSee [[café plan#Dates|the schedule]] today.\n[[work/Café plan.md]]",
        );
        write(
            vault,
            "reports/daily/status.md",
            "[Review](../../work/Caf%C3%A9%20plan.md#Dates)",
        );
        write(vault, "work/near.md", "[local](<./Café plan.md> \"Plan\")");
        write(
            vault,
            "root.md",
            format!(
                "{}[[work\\Café plan.md]]{}",
                "🧪".repeat(300),
                "é".repeat(300)
            ),
        );
        let mut result =
            vault_backlinks_impl(vault.to_str().unwrap(), r"work\Café plan.md").unwrap();
        assert!(!result.partial);
        result.rows.sort_by(|a, b| a.rel.cmp(&b.rel));
        assert_eq!(result.rows.len(), 4);
        assert_eq!(result.rows[0].rel, "people/Rob.md");
        assert_eq!(result.rows[0].snippet, "See the schedule today.");
        assert_eq!(result.rows[1].snippet, "Review");
        assert!(result.rows[2].snippet.contains("Café plan"));
        assert!(result.rows[2].snippet.chars().count() <= 180);
        assert_eq!(result.rows[3].snippet, "local");
    }

    #[test]
    fn ambiguous_names_need_explicit_paths() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path();
        write(vault, "sync.md", "");
        write(vault, "team/sync.md", "");
        write(vault, "legacy.md", "[[sync]] [[Sync.md#part|meeting]]");
        write(vault, "team/current.md", "[sync](sync.md)");
        write(vault, "other.md", "[[team/sync]]");
        let dir = vault.to_str().unwrap();
        assert!(vault_backlinks_impl(dir, "sync.md")
            .unwrap()
            .rows
            .is_empty());
        assert_eq!(
            vault_backlinks_impl(dir, "team/sync.md")
                .unwrap()
                .rows
                .len(),
            2
        );
    }

    #[test]
    fn ignores_examples_mentions_external_links_and_traversal() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path();
        write(vault, "sync.md", "");
        write(
            vault,
            "examples.md",
            r#"sync.md [[other|sync]] \[[sync]]
`[[sync]]` and ``[sync](sync.md)``
    [[sync]]
```md
[[sync]]
```
~~~~
~~~
[sync](sync.md)
~~~~
[[https://example.org/sync]] [sync](https://example.org/sync.md)
[up](../sync.md) [encoded](%2e%2e/sync.md) [[../sync]] [abs](/sync.md)
![image](sync.md)"#,
        );
        write(vault, ".hidden/example.md", "[[sync]]");
        write(vault, "other.txt", "[[sync]]");
        let dir = vault.to_str().unwrap();
        assert!(vault_backlinks_impl(dir, "sync.md")
            .unwrap()
            .rows
            .is_empty());
        for bad in [
            "../sync.md",
            "other.txt",
            "sync",
            ".hidden/example.md",
            "missing.md",
            vault.join("sync.md").to_str().unwrap(),
        ] {
            assert!(vault_backlinks_impl(dir, bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn oversized_invalid_and_excess_sources_are_partial() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path();
        let scan = || vault_backlinks_impl(vault.to_str().unwrap(), "target.md").unwrap();
        write(vault, "target.md", "");
        write(
            vault,
            "large.md",
            format!("[[target]]{}", "x".repeat(MAX_NOTE_BYTES as usize)),
        );
        let result = scan();
        assert!(result.partial && result.rows.is_empty());
        write(vault, "large.md", [0xff]);
        assert!(scan().partial);
        write(vault, "large.md", "");
        for i in 0..=MAX_ROWS {
            write(vault, &format!("{i}.md"), "[[target]]");
        }
        let result = scan();
        assert!(result.partial);
        assert_eq!(result.rows.len(), MAX_ROWS);
    }

    #[test]
    fn linked_folder_cannot_supply_a_target_or_source() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("vault");
        let outside = root.path().join("outside");
        write(&vault, "target.md", "");
        write(&outside, "private.md", "[[target]]");
        let link = vault.join("linked");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, &link).unwrap();
        #[cfg(windows)]
        assert!(std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(&link)
            .arg(&outside)
            .output()
            .unwrap()
            .status
            .success());
        let dir = vault.to_str().unwrap();
        let result = vault_backlinks_impl(dir, "target.md").unwrap();
        assert!(result.partial && result.rows.is_empty());
        assert!(vault_backlinks_impl(dir, "linked/private.md").is_err());
        #[cfg(windows)]
        fs::remove_dir(&link).unwrap();
    }
}
