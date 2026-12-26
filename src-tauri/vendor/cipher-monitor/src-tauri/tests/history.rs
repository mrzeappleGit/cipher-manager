use chrono::{DateTime, Duration, Local, TimeZone, Utc};
use cipher_meter::{
    providers::{claude::parse_line, codex::Codex, cursor::Cursor, Provider},
    usage::{local_day, summarize, LogCache, Pricing},
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::fs;

fn now() -> DateTime<Utc> {
    Local
        .with_ymd_and_hms(2026, 9, 12, 12, 0, 0)
        .unwrap()
        .with_timezone(&Utc)
}
fn pricing() -> Pricing {
    Pricing::parse(include_str!("../../pricing.json")).unwrap()
}
fn row(at: DateTime<Utc>, id: &str, model: &str) -> Value {
    json!({"type":"assistant","timestamp":at,"requestId":id,
        "message":{"id":id,"model":model,"usage":{"input_tokens":1000,"output_tokens":100}}})
}

#[test]
fn ninety_local_days_keep_historical_model_costs_and_restart_without_duplicates() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("history.jsonl");
    let start = (local_day(now(), &Local) - Duration::days(89))
        .and_hms_opt(0, 0, 0)
        .unwrap()
        .and_local_timezone(Local)
        .earliest()
        .unwrap()
        .with_timezone(&Utc);
    let rows = [
        row(start - Duration::seconds(1), "expired", "gpt-5.6-sol"),
        row(start, "boundary", "gpt-5.6-sol"),
        row(now() - Duration::days(30), "unpriced", "unknown"),
        row(now(), "today", "gpt-5.6-sol"),
        row(now() + Duration::seconds(1), "future", "gpt-5.6-sol"),
    ];
    fs::write(
        &path,
        rows.iter().map(|v| format!("{v}\n")).collect::<String>(),
    )
    .unwrap();
    let mut cache = LogCache::default();
    cache.update(&path, now(), parse_line).unwrap();
    assert!(!cache.merged().values().any(|e| e.key.0 == "expired"));
    assert!(cache.merged().values().any(|e| e.key.0 == "boundary"));
    let snapshot = summarize(cache.merged().into_values().collect(), &pricing(), now());
    let data = serde_json::to_value(&snapshot).unwrap();
    let history = data["history"].as_array().unwrap();
    assert_eq!(history.len(), 90);
    assert_eq!(
        history[0]["day"],
        start.with_timezone(&Local).date_naive().to_string()
    );
    assert_eq!(history[0]["total"], 1100);
    assert_eq!(history[0]["models"][0]["model"], "gpt-5.6-sol");
    assert_eq!(
        history[0]["cost"],
        pricing().cost("gpt-5.6-sol", &snapshot.tokens).unwrap()
    );
    assert!(history[59]["cost"].is_null());
    assert_eq!(history[59]["tokens_complete"], true);
    assert_eq!(snapshot.total, 1100);
    assert_eq!(snapshot.days.len(), 7);
    assert_eq!(
        history
            .iter()
            .map(|d| d["total"].as_u64().unwrap())
            .sum::<u64>(),
        3300
    );

    let mut restarted = LogCache::default();
    restarted.update(&path, now(), parse_line).unwrap();
    let copy = dir.path().join("copy.jsonl");
    fs::copy(&path, &copy).unwrap();
    restarted.update(&copy, now(), parse_line).unwrap();
    let rescanned = summarize(
        restarted.merged().into_values().collect(),
        &pricing(),
        now(),
    );
    assert_eq!(
        serde_json::to_value(rescanned).unwrap()["history"],
        data["history"]
    );
    cache.prune(now() + Duration::days(1));
    assert!(!cache.merged().values().any(|e| e.key.0 == "boundary"));
}

#[test]
fn source_read_age_survives_summary_refresh_and_parse_errors_are_incomplete() {
    let dir = tempfile::tempdir().unwrap();
    let extra = dir.path().join("extra");
    fs::create_dir(&extra).unwrap();
    let path = extra.join("bad.jsonl");
    fs::write(&path, "{broken}\n").unwrap();
    let mut provider = Codex::from_config(dir.path().join("default"));
    provider.set_extra_roots(vec![extra.clone(), extra.clone()]);
    assert_eq!(provider.roots().iter().filter(|p| **p == extra).count(), 1);
    provider.update_files(None, now());
    let first = provider.scan_today(now(), &pricing());
    let later = now() + Duration::minutes(10);
    provider.update_files(None, later);
    let snapshot = provider.scan_today(later, &pricing());
    assert_eq!(snapshot.source_updated_at, Some(now()));
    assert_eq!(snapshot.source_updated_at, first.source_updated_at);
    assert_eq!(snapshot.updated_at, later);
    assert!(!snapshot.tokens_complete);
    assert!(snapshot
        .history
        .iter()
        .all(|day| !day.tokens_complete && day.cost.is_none()));
    let mut missing = Codex::from_config(dir.path().join("missing"));
    missing.update_files(None, now());
    let missing = missing.scan_today(now(), &pricing());
    assert!(!missing.tokens_complete);
    assert!(missing.source_updated_at.is_none());
}

#[test]
fn cursor_history_retains_old_days_and_marks_missing_counters_on_their_day() {
    let dir = tempfile::tempdir().unwrap();
    let extra = dir.path().join("extra");
    fs::create_dir(&extra).unwrap();
    let db = Connection::open(extra.join("state.vscdb")).unwrap();
    db.execute_batch("CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE,value BLOB);")
        .unwrap();
    for (id, at, input) in [
        ("old", now() - Duration::days(89), 1000),
        ("expired", now() - Duration::days(90), 1000),
        ("missing", now() - Duration::days(30), 0),
        ("today", now(), 2000),
    ] {
        db.execute("INSERT INTO cursorDiskKV VALUES (?1,?2)", params![format!("bubbleId:s:{id}"),
            json!({"createdAt":at,"modelType":"gpt-5.6-sol","tokenCount":{"inputTokens":input,"outputTokens":0}}).to_string()]).unwrap();
    }
    let mut provider = Cursor::with_paths(vec![], dir.path().join("settings"));
    provider.set_extra_roots(vec![extra.clone(), extra]);
    provider.update_files(None, now());
    let snapshot = provider.scan_today(now(), &pricing());
    assert_eq!(snapshot.files, 1);
    assert_eq!(snapshot.history[0].total, 1000);
    assert!(!snapshot.history[59].tokens_complete);
    assert!(snapshot.tokens_complete);
    assert_eq!(snapshot.total, 2000);
    assert_eq!(snapshot.source_updated_at, Some(now()));
    assert_eq!(
        provider
            .scan_today(now() + Duration::minutes(1), &pricing())
            .source_updated_at,
        Some(now())
    );
}

#[test]
fn csv_validates_coverage_and_escapes_untrusted_model_cells() {
    use cipher_meter::usage::history_csv;
    let model = "=HYPERLINK(\"unsafe\",\"label\")\nnext";
    let entry = parse_line(row(now(), "csv", model).to_string().as_bytes())
        .unwrap()
        .unwrap();
    let mut snapshot = summarize(vec![entry], &pricing(), now());
    snapshot.id = "claude".into();
    snapshot.mark_incomplete();
    let day = local_day(now(), &Local);
    let providers = [snapshot];
    let csv = history_csv(&providers, day, day, Some("claude")).unwrap();
    assert!(csv.starts_with(
        "day,provider,model,total,input,output,cache_write,cache_read,cost_usd,tokens_complete\r\n"
    ));
    assert!(csv.contains("\"'=HYPERLINK(\"\"unsafe\"\",\"\"label\"\")\nnext\""));
    assert!(csv.ends_with(",1100,1000,100,0,0,,false\r\n"));
    assert!(history_csv(&providers, day, day, Some("missing")).is_err());
    assert!(history_csv(&providers, day - Duration::days(90), day, None).is_err());
    assert!(history_csv(&providers, day, day + Duration::days(1), None).is_err());
    assert!(history_csv(&providers, day, day - Duration::days(1), None).is_err());
}

#[test]
fn incomplete_sources_keep_known_model_estimates_but_not_an_aggregate_cost() {
    let entry = parse_line(row(now(), "partial", "gpt-5.6-sol").to_string().as_bytes())
        .unwrap()
        .unwrap();
    let mut snapshot = summarize(vec![entry], &pricing(), now());
    let known_cost = snapshot.models[0].cost;
    assert!(known_cost.is_some_and(|cost| cost > 0.));
    snapshot.mark_incomplete();
    assert!(!snapshot.tokens_complete && snapshot.cost.is_none());
    assert_eq!(snapshot.models[0].cost, known_cost);
    let day = snapshot.history.last().unwrap();
    assert!(!day.tokens_complete && day.cost.is_none());
    assert_eq!(day.models[0].cost, known_cost);
}
