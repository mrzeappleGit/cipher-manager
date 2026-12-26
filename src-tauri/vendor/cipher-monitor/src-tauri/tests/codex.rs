use chrono::{DateTime, Utc};
use cipher_meter::{
    providers::{
        codex::{parse_limits, Codex},
        Provider,
    },
    usage::Pricing,
};
use serde_json::{json, Value};
use std::{fs, io::Write};
const SESSION: &str = include_str!("fixtures/codex-session-0.jsonl.fixture");
fn now() -> DateTime<Utc> {
    "2026-03-04T14:00:00Z".parse().unwrap()
}
fn pricing() -> Pricing {
    Pricing::parse(include_str!("../../pricing.json")).unwrap()
}
fn setup() -> (tempfile::TempDir, Codex, std::path::PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join(".codex");
    fs::create_dir_all(config.join("sessions")).unwrap();
    let file = config.join("sessions/rollout.jsonl");
    let provider = Codex::from_config(config);
    (dir, provider, file)
}
fn last_event() -> Value {
    serde_json::from_str(SESSION.lines().last().unwrap()).unwrap()
}

#[test]
fn session_sums_turns_without_readding_cached_or_reasoning_tokens() {
    let (_dir, mut provider, file) = setup();
    fs::write(&file, SESSION).unwrap();
    provider.update_files(None, now());
    let snapshot = provider.scan_today(now(), &pricing());
    assert_eq!(snapshot.id, "chatgpt");
    assert_eq!(snapshot.subtitle, "Codex CLI");
    assert_eq!(snapshot.total, 250911);
    assert_eq!(snapshot.tokens.input, 30107);
    assert_eq!(snapshot.tokens.cache_read, 215296);
    assert_eq!(snapshot.tokens.output, 5508);
    assert_eq!(snapshot.models[0].model, "gpt-5.6-sol");
    assert!(snapshot.messages.is_empty(), "{:?}", snapshot.messages);
    assert!((snapshot.cost.unwrap() - 0.3167064).abs() < 1e-8);
}
#[test]
fn dedup_survives_appends_copies_and_keeps_equal_sized_distinct_turns() {
    let (_dir, mut provider, file) = setup();
    fs::write(&file, SESSION).unwrap();
    provider.update_files(None, now());
    let mut row = last_event();
    row["timestamp"] = json!("2026-03-04T12:26:00Z");
    let mut out = fs::OpenOptions::new().append(true).open(&file).unwrap();
    writeln!(out, "{row}").unwrap();
    provider.update_files(Some(std::slice::from_ref(&file)), now());
    assert_eq!(provider.scan_today(now(), &pricing()).total, 250911);
    // Same per-turn usage with a growing cumulative vector is a new request.
    for field in [
        "input_tokens",
        "cached_input_tokens",
        "output_tokens",
        "reasoning_output_tokens",
        "total_tokens",
    ] {
        let sum = row["payload"]["info"]["total_token_usage"][field]
            .as_u64()
            .unwrap()
            + row["payload"]["info"]["last_token_usage"][field]
                .as_u64()
                .unwrap();
        row["payload"]["info"]["total_token_usage"][field] = json!(sum);
    }
    writeln!(out, "{row}").unwrap();
    provider.update_files(Some(std::slice::from_ref(&file)), now());
    assert_eq!(provider.scan_today(now(), &pricing()).total, 295226);
    fs::copy(&file, file.with_file_name("copy.jsonl")).unwrap();
    provider.update_files(None, now());
    assert_eq!(provider.scan_today(now(), &pricing()).total, 295226);
    // Replacing a rollout clears both its token contributions and parser context.
    fs::write(&file, "{broken}\n").unwrap();
    fs::remove_file(file.with_file_name("copy.jsonl")).unwrap();
    provider.update_files(None, now());
    let snapshot = provider.scan_today(now(), &pricing());
    assert_eq!(snapshot.total, 0);
    assert!(snapshot.messages.iter().any(|m| m.contains("unreadable")));
}
#[test]
fn fork_replay_is_removed_but_new_child_and_subagent_work_counts() {
    let (_dir, mut provider, file) = setup();
    fs::write(&file, SESSION).unwrap();
    let mut rows: Vec<Value> = SESSION
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    rows[0]["payload"] = json!({"id":"child","forked_from_id":"session-0"});
    // A fork re-stamps copied events; timestamp-based dedup would fail.
    for row in &mut rows[1..] {
        row["timestamp"] = json!("2026-03-04T13:00:00Z");
    }
    let mut own = last_event();
    own["timestamp"] = json!("2026-03-04T13:01:00Z");
    own["payload"]["info"]["total_token_usage"]["total_tokens"] = json!(300000);
    rows.push(own);
    let child = file.with_file_name("child.jsonl");
    fs::write(
        &child,
        rows.iter().map(|r| format!("{r}\n")).collect::<String>(),
    )
    .unwrap();
    provider.update_files(None, now());
    assert_eq!(provider.scan_today(now(), &pricing()).total, 295226);
    // Genuine child work without replay must survive, including embedded parent metadata.
    let sub = format!(
        "{}\n{}\n{}\n{}\n",
        json!({"type":"session_meta","payload":{"id":"agent","parent_thread_id":"session-0","thread_source":"subagent"}}),
        json!({"type":"session_meta","payload":{"id":"session-0"}}),
        json!({"type":"turn_context","payload":{"model":"gpt-6-astra"}}),
        last_event()
    );
    fs::write(file.with_file_name("subagent.jsonl"), sub).unwrap();
    provider.update_files(None, now());
    assert_eq!(provider.scan_today(now(), &pricing()).total, 339541);
}
#[test]
fn partial_lines_missing_auth_and_malformed_schema_fail_soft() {
    let (_dir, mut provider, file) = setup();
    let rows: Vec<_> = SESSION.lines().collect();
    fs::write(
        &file,
        format!("{}\n{}\n{}", rows[0], rows[1], &rows[2][..50]),
    )
    .unwrap();
    provider.update_files(None, now());
    assert_eq!(provider.scan_today(now(), &pricing()).total, 0);
    writeln!(
        fs::OpenOptions::new().append(true).open(&file).unwrap(),
        "{}",
        &rows[2][50..]
    )
    .unwrap();
    provider.update_files(Some(std::slice::from_ref(&file)), now());
    assert_eq!(provider.scan_today(now(), &pricing()).total, 29023);
    assert!(provider.official_limits().unwrap().is_none());
    fs::write(
        file.parent().unwrap().parent().unwrap().join("auth.json"),
        r#"{"auth_mode":"apikey","OPENAI_API_KEY":"not-a-real-key"}"#,
    )
    .unwrap();
    assert!(provider.official_limits().unwrap().is_none());
    fs::remove_dir_all(file.parent().unwrap()).unwrap();
    provider.update_files(None, now());
    let snapshot = provider.scan_today(now(), &pricing());
    assert!(!snapshot.installed);
    assert_eq!(snapshot.total, 0);
    assert!(!snapshot.messages.is_empty());
}
#[test]
fn official_and_rollout_windows_map_by_duration_not_position() {
    let raw: Value = serde_json::from_str(include_str!("fixtures/codex-limits.json")).unwrap();
    let limits = parse_limits(&raw, now()).unwrap().unwrap();
    assert!(limits.session.is_none());
    assert_eq!(limits.weekly.unwrap().percent, 25.);
    let log: Value =
        serde_json::from_str(include_str!("fixtures/codex.jsonl.fixture").lines().nth(1).unwrap()).unwrap();
    let limits = parse_limits(&log["payload"]["rate_limits"], now())
        .unwrap()
        .unwrap();
    assert!(limits.session.is_none());
    assert_eq!(limits.weekly.unwrap().percent, 40.);
    let raw = json!({"rate_limit":{"primary_window":{"used_percent":91,"limit_window_seconds":18000,"reset_at":1772636400},"secondary_window":{"used_percent":76,"limit_window_seconds":604800,"reset_at":1773000000}}});
    let limits = parse_limits(&raw, now()).unwrap().unwrap();
    assert_eq!(limits.session.unwrap().percent, 91.);
    assert_eq!(limits.weekly.unwrap().percent, 76.);
    assert!(parse_limits(
        &json!({"rate_limit":{"primary_window":{"used_percent":-1,"limit_window_seconds":300}}}),
        now()
    )
    .is_err());
    assert!(parse_limits(&json!({"future_schema":true}), now()).is_err());
}

#[test]
fn subagent_with_embedded_parent_meta_keeps_only_its_own_usage() {
    let (_dir, mut provider, file) = setup();
    fs::write(&file, include_str!("fixtures/codex-fork-child.jsonl.fixture")).unwrap();
    let at = "2026-03-04T13:30:00Z".parse().unwrap();
    provider.update_files(None, at);
    assert_eq!(provider.scan_today(at, &pricing()).total, 599976);
    fs::write(
        file.with_file_name("parent.jsonl"),
        include_str!("fixtures/codex-fork-parent.jsonl.fixture"),
    )
    .unwrap();
    provider.update_files(None, at);
    assert_eq!(provider.scan_today(at, &pricing()).total, 132857 + 599976);
}
#[test]
fn counter_resets_model_changes_and_total_only_usage_are_not_mispriced() {
    let (_dir, mut provider, file) = setup();
    let rows: Vec<_> = SESSION.lines().collect();
    let first: Value = serde_json::from_str(rows[2]).unwrap();
    let mut only = first.clone();
    only["timestamp"] = json!("2026-03-04T13:00:00Z");
    only["payload"]["info"] =
        json!({"last_token_usage":{"total_tokens":123},"total_token_usage":{"total_tokens":123}});
    let text = format!(
        "{}{}\n{}\n{}\n{}\n",
        SESSION,
        json!({"type":"turn_context","payload":{"model":"gpt-6-astra"}}),
        first,
        only,
        json!({"timestamp":"2026-03-04T13:01:00Z","type":"event_msg","payload":{"type":"token_count","info":null}})
    );
    fs::write(&file, text).unwrap();
    provider.update_files(None, now());
    let snapshot = provider.scan_today(now(), &pricing());
    assert_eq!(snapshot.total, 250911 + 29023 + 123);
    let astra = snapshot
        .models
        .iter()
        .find(|m| m.model == "gpt-6-astra")
        .unwrap();
    assert_eq!(astra.total, 29146);
    assert!(astra.cost.is_none());
    assert!(snapshot
        .messages
        .iter()
        .any(|m| m.contains("only total tokens")));
    let mut invalid = first;
    invalid["payload"]["info"]["last_token_usage"]["cached_input_tokens"] = json!(999999);
    assert!(cipher_meter::providers::codex::CodexParser::default()
        .parse(invalid.to_string().as_bytes())
        .is_err());
}
#[test]
fn pricing_overrides_keep_edits_and_pick_up_new_provider_defaults() {
    let bundled = pricing();
    let mut overrides = bundled.clone();
    overrides.models.retain(|id, _| id.starts_with("claude-"));
    overrides.models.get_mut("claude-sonnet-4-6").unwrap().input = 7.;
    let combined = bundled.with_overrides(overrides);
    assert_eq!(combined.models["claude-sonnet-4-6"].input, 7.);
    assert_eq!(combined.models["gpt-6-astra"].input, 10.);
}

#[test]
fn oversized_tool_output_is_skipped_without_losing_usage_or_reporting_bad_counters() {
    let (_dir, mut provider, file) = setup();
    let tool = format!(
        r#"{{"type":"response_item","payload":{{"type":"function_call_output","output":"{}"}}}}"#,
        "x".repeat(9 * 1024 * 1024)
    );
    fs::write(&file, format!("{tool}\n{SESSION}")).unwrap();
    provider.update_files(None, now());
    let snapshot = provider.scan_today(now(), &pricing());
    assert_eq!(snapshot.total, 250911);
    assert!(snapshot.messages.is_empty(), "{:?}", snapshot.messages);
}
