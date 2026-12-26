use chrono::{TimeZone, Utc};
use cipher_meter::providers::cursor::{parse_bubble, DatabaseCache};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

fn now() -> chrono::DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 3, 4, 13, 0, 0).unwrap()
}
fn fixture() -> Value {
    serde_json::from_str(include_str!("fixtures/cursor/local-bubbles.json")).unwrap()
}
fn metered(input: u64, output: u64) -> Value {
    let mut record = fixture()[0]["record"].clone();
    record["tokenCount"] = json!({"inputTokens":input,"outputTokens":output});
    record["modelType"] = json!("claude-sonnet-4-6");
    record
}
#[test]
fn real_local_zero_counters_are_unavailable_not_fake_tokens() {
    for row in fixture().as_array().unwrap() {
        assert!(parse_bubble(row["key"].as_str().unwrap(), &row["record"])
            .unwrap()
            .is_none());
    }
    assert!(parse_bubble(
        "bubbleId:s:bad",
        &json!({"tokenCount":{"inputTokens":0,"outputTokens":0}})
    )
    .is_err());
    let entry = parse_bubble("bubbleId:session:message", &metered(1200, 300))
        .unwrap()
        .unwrap();
    assert_eq!(entry.tokens.total(), 1500);
    assert_eq!(entry.tokens.cache_read, 0);
    assert_eq!(entry.model, "claude-sonnet-4-6");
    assert!(parse_bubble("composerData:session", &metered(1200, 300))
        .unwrap()
        .is_none());
    let mut malformed = metered(1, 1);
    malformed["tokenCount"]["inputTokens"] = json!(-1);
    assert!(parse_bubble("bubbleId:s:m", &malformed).is_err());
}
#[test]
fn sqlite_incremental_replacements_wal_deletion_and_failures() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.vscdb");
    let db = Connection::open(&path).unwrap();
    db.execute_batch("PRAGMA journal_mode=WAL;CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE,value BLOB);").unwrap();
    let insert = |key: &str, value: Value| {
        db.execute(
            "INSERT INTO cursorDiskKV VALUES (?1,?2)",
            params![key, value.to_string()],
        )
        .unwrap();
    };
    insert("bubbleId:s:a", metered(1200, 300));
    let mut cache = DatabaseCache::default();
    assert_eq!(cache.update(&path, now(), false).unwrap(), 1);
    assert_eq!(cache.entries().map(|e| e.tokens.total()).sum::<u64>(), 1500);
    assert_eq!(cache.update(&path, now(), false).unwrap(), 0);
    insert("bubbleId:s:a", metered(1400, 400));
    insert("bubbleId:s:b", metered(200, 50));
    assert_eq!(cache.update(&path, now(), false).unwrap(), 2);
    assert_eq!(cache.entries().map(|e| e.tokens.total()).sum::<u64>(), 2050);
    db.execute("DELETE FROM cursorDiskKV WHERE key='bubbleId:s:a'", [])
        .unwrap();
    cache.update(&path, now(), false).unwrap();
    assert_eq!(cache.entries().map(|e| e.tokens.total()).sum::<u64>(), 250);
    db.execute(
        "UPDATE cursorDiskKV SET value=?1 WHERE key='bubbleId:s:b'",
        [metered(400, 100).to_string()],
    )
    .unwrap();
    cache.update(&path, now(), true).unwrap();
    assert_eq!(cache.entries().map(|e| e.tokens.total()).sum::<u64>(), 500);
    drop(db);
    std::fs::write(&path, b"schema changed / unreadable").unwrap();
    assert!(cache.update(&path, now(), false).is_err());
    assert_eq!(cache.entries().map(|e| e.tokens.total()).sum::<u64>(), 500);
    std::fs::remove_file(&path).unwrap();
    cache.update(&path, now(), false).unwrap();
    assert_eq!(cache.entries().count(), 0);
}

#[test]
fn dashboard_counts_cache_categories_once_and_deduplicates_stable_ids() {
    use cipher_meter::providers::cursor::parse_dashboard;
    // Reference-derived positive example: PokeTokenBar CursorUsageTests.swift.
    let event = json!({"id":"event-anon","timestamp":"1772625600000","model":"claude-opus-5-thinking-high",
      "tokenUsage":{"inputTokens":126,"outputTokens":450,"cacheWriteTokens":6112,"cacheReadTokens":1200}});
    let page =
        json!({"usageEventsDisplay":[event.clone(),event],"pagination":{"hasNextPage":false}});
    let result = parse_dashboard(&page, 1).unwrap();
    assert!(!result.has_next);
    assert_eq!(result.entries.len(), 1);
    assert_eq!(result.entries[0].tokens.total(), 7888);
    assert_eq!(result.entries[0].tokens.input, 126);
    let pricing = cipher_meter::usage::Pricing::parse(include_str!("../../pricing.json")).unwrap();
    let cost = pricing
        .cost(&result.entries[0].model, &result.entries[0].tokens)
        .unwrap();
    assert!((cost - (126. * 5. + 450. * 25. + 6112. * 6.25 + 1200. * 0.5) / 1e6).abs() < 1e-12);
    let composer = cipher_meter::usage::Tokens {
        input: 1000,
        output: 100,
        cache_read: 2000,
        ..Default::default()
    };
    assert!((pricing.cost("composer-2.5-fast", &composer).unwrap() - 0.0055).abs() < 1e-12);
    assert!(parse_dashboard(&json!({"unexpected":[]}), 1).is_err());
    assert!(parse_dashboard(&json!({"events":[],"pagination":{"hasNextPage":true}}), 1).is_err());
    assert!(parse_dashboard(
        &json!({"events":[{"id":"a","timestamp":"1772625600000","tokenUsage":{"inputTokens":-1}}]}),
        1
    )
    .is_err());
    let full = json!({"events":vec![json!({"timestamp":1772625600000i64,"model":"gpt","tokenUsage":{"inputTokens":1}});100],"totalUsageEventsCount":101});
    assert!(parse_dashboard(&full, 1).unwrap().has_next);
    assert_eq!(parse_dashboard(&full, 1).unwrap().entries.len(), 100);
}
#[test]
fn monthly_limits_preserve_pool_labels_and_reset_time() {
    use cipher_meter::providers::cursor::parse_monthly_limits;
    // The shape of GetCurrentPeriodUsageResponse.
    let payload = json!({"enabled":true,"billingCycleEnd":"1775001600000",
      "planUsage":{"autoPercentUsed":76.5,"apiPercentUsed":22.0,"totalPercentUsed":48.0}});
    let limits = parse_monthly_limits(&payload, now()).unwrap().unwrap();
    assert!(limits.session.is_none() && limits.weekly.is_none());
    assert_eq!(limits.scoped.len(), 2);
    assert_eq!(limits.scoped[0].percent, 76.5);
    assert_eq!(
        limits.scoped[0].resets_at.unwrap().timestamp_millis(),
        1775001600000
    );
    let fallback = json!({"enabled":true,"billingCycleEnd":1775001600000i64,"planUsage":{"totalSpend":50,"limit":200}});
    assert_eq!(
        parse_monthly_limits(&fallback, now())
            .unwrap()
            .unwrap()
            .scoped[0]
            .percent,
        25.
    );
    assert!(parse_monthly_limits(&json!({"enabled":false}), now())
        .unwrap()
        .is_none());
    assert!(parse_monthly_limits(&json!({"enabled":true,"planUsage":{"limit":0}}), now()).is_err());
}

#[test]
fn cursor_cookie_validation_and_encrypted_settings() {
    use cipher_meter::providers::cursor::{normalize_cookie, save_settings, settings_info};
    assert!(normalize_cookie("bad\r\nInjected: yes").is_err());
    assert!(normalize_cookie("session;other=secret").is_err());
    assert_eq!(
        normalize_cookie(" WorkosCursorSessionToken=user_test%3A%3Ajwt.value.sig ").unwrap(),
        "user_test::jwt.value.sig"
    );
    let dir = tempfile::tempdir().unwrap();
    save_settings(
        dir.path(),
        false,
        Some("user_test::dummy.jwt.value".into()),
        false,
    )
    .unwrap();
    let info = settings_info(dir.path()).unwrap();
    assert!(!info.enabled && info.cookie_set);
    let bytes = std::fs::read(dir.path().join("cursor-settings.bin")).unwrap();
    assert!(!bytes
        .windows(b"dummy.jwt.value".len())
        .any(|b| b == b"dummy.jwt.value"));
    save_settings(dir.path(), false, None, true).unwrap();
    assert!(!settings_info(dir.path()).unwrap().cookie_set);
}

#[test]
fn cursor_provider_is_offline_until_enabled_and_marks_missing_counts() {
    use cipher_meter::providers::{cursor::Cursor, Provider};
    use cipher_meter::usage::Pricing;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.vscdb");
    let db = Connection::open(&path).unwrap();
    db.execute_batch("CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE,value BLOB);CREATE TABLE ItemTable(key TEXT UNIQUE,value BLOB);").unwrap();
    db.execute(
        "INSERT INTO cursorDiskKV VALUES (?1,?2)",
        params!["bubbleId:s:zero", fixture()[0]["record"].to_string()],
    )
    .unwrap();
    let mut provider = Cursor::with_paths(vec![path], dir.path().join("settings"));
    provider.update_files(None, now());
    provider.refresh_limits();
    let snapshot = provider.scan_today(
        now(),
        &Pricing::parse(include_str!("../../pricing.json")).unwrap(),
    );
    assert!(snapshot.installed);
    assert!(!snapshot.tokens_complete);
    assert_eq!(snapshot.total, 0);
    assert!(snapshot.cost.is_none());
    assert!(snapshot.limits.is_none());
    assert!(snapshot.limits_message.unwrap().contains("Settings"));
}
