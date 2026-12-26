use chrono::{DateTime, Utc};
use cipher_meter::{providers::claude::parse_line, usage::LogCache};
use std::{fs, io::Write};
const FIXTURE: &str = include_str!("fixtures/claude.jsonl.fixture");
fn now() -> DateTime<Utc> {
    "2026-03-04T13:00:00Z".parse().unwrap()
}

#[test]
fn deduplicates_streaming_records_across_files_and_keeps_max() {
    let dir = tempfile::tempdir().unwrap();
    let a = dir.path().join("a.jsonl");
    let b = dir.path().join("b.jsonl");
    fs::write(&a, FIXTURE).unwrap();
    fs::write(&b, FIXTURE).unwrap();
    let mut cache = LogCache::default();
    cache.update(&a, now(), parse_line).unwrap();
    cache.update(&b, now(), parse_line).unwrap();
    assert_eq!(cache.merged().len(), 4);
    assert_eq!(
        cache
            .merged()
            .values()
            .map(|e| e.tokens.total())
            .sum::<u64>(),
        288582
    );
    let mut row: serde_json::Value = serde_json::from_str(FIXTURE.lines().next().unwrap()).unwrap();
    row["message"]["usage"]["output_tokens"] = 1000.into();
    writeln!(
        fs::OpenOptions::new().append(true).open(&b).unwrap(),
        "{row}"
    )
    .unwrap();
    cache.update(&b, now(), parse_line).unwrap();
    assert_eq!(
        cache
            .merged()
            .values()
            .map(|e| e.tokens.total())
            .sum::<u64>(),
        288818
    );
    // Same message, different request is a separate billable event.
    row["requestId"] = "different-request".into();
    writeln!(
        fs::OpenOptions::new().append(true).open(&b).unwrap(),
        "{row}"
    )
    .unwrap();
    cache.update(&b, now(), parse_line).unwrap();
    assert_eq!(cache.merged().len(), 5);
}

#[test]
fn resumes_only_complete_lines_and_does_no_work_for_unchanged_files() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("a.jsonl");
    let line = FIXTURE.lines().next().unwrap();
    fs::write(&file, &line[..80]).unwrap();
    let mut cache = LogCache::default();
    cache.update(&file, now(), parse_line).unwrap();
    assert!(cache.merged().is_empty());
    let mut out = fs::OpenOptions::new().append(true).open(&file).unwrap();
    writeln!(out, "{}", &line[80..]).unwrap();
    cache.update(&file, now(), parse_line).unwrap();
    assert_eq!(cache.merged().len(), 1);
    assert_eq!(cache.update(&file, now(), parse_line).unwrap(), 0);
    writeln!(out, "{line}").unwrap();
    assert_eq!(
        cache.update(&file, now(), parse_line).unwrap(),
        line.len() as u64 + 1
    );
    assert_eq!(cache.merged().len(), 1);
}

#[test]
fn replacements_truncation_and_deletion_remove_old_contributions() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("a.jsonl");
    fs::write(&file, FIXTURE).unwrap();
    let mut cache = LogCache::default();
    cache.update(&file, now(), parse_line).unwrap();
    fs::write(&file, "{broken}\n").unwrap();
    cache.update(&file, now(), parse_line).unwrap();
    assert!(cache.merged().is_empty());
    assert_eq!(cache.malformed_lines(), 1);
    fs::write(&file, FIXTURE).unwrap();
    cache.update(&file, now(), parse_line).unwrap();
    assert_eq!(cache.merged().len(), 4);
    fs::remove_file(&file).unwrap();
    cache.update(&file, now(), parse_line).unwrap();
    assert!(cache.merged().is_empty());
}
