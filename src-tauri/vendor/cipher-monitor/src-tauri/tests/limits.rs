use chrono::{DateTime, Duration, FixedOffset, Utc};
use cipher_meter::{
    providers::claude::{parse_limits, parse_line},
    usage::{forecast, local_day, summarize, Pricing},
};
const NOW: &str = "2026-03-04T13:30:00Z";
#[test]
fn legacy_and_new_limit_shapes_include_model_scopes() {
    let now = NOW.parse().unwrap();
    let raw: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/claude-limits.json")).unwrap();
    let limits = parse_limits(&raw, now).unwrap().unwrap();
    assert_eq!(limits.session.unwrap().percent, 20.);
    assert_eq!(limits.weekly.unwrap().percent, 40.);
    assert_eq!(limits.scoped[0].percent, 60.);
    assert_eq!(limits.scoped[0].label, "Fable weekly");
    let limits = parse_limits(&serde_json::json!({"limits":raw["limits"]}), now)
        .unwrap()
        .unwrap();
    assert_eq!(limits.session.unwrap().percent, 20.);
    assert!(parse_limits(
        &serde_json::json!({"five_hour":{"utilization":"oops"}}),
        now
    )
    .is_err());
    assert!(parse_limits(&serde_json::json!({"unrecognized":true}), now).is_err());
}

#[test]
fn prices_one_hour_cache_and_refuses_unknown_models() {
    let pricing = Pricing::parse(include_str!("../../pricing.json")).unwrap();
    let entry = parse_line(
        include_str!("fixtures/claude.jsonl.fixture")
            .lines()
            .next()
            .unwrap()
            .as_bytes(),
    )
    .unwrap()
    .unwrap();
    let expected = (86. * 10. + 764. * 50. + 2000. * 20. + 66055. * 0.25) / 1_000_000.;
    assert!((pricing.cost(&entry.model, &entry.tokens).unwrap() - expected).abs() < 1e-12);
    assert_eq!(pricing.cost("claude-opus-4-99", &entry.tokens), None);
}

#[test]
fn uses_local_calendar_dates_including_dst_and_midnight() {
    let zone = FixedOffset::west_opt(4 * 3600).unwrap();
    let before: DateTime<Utc> = "2026-07-02T03:59:59Z".parse().unwrap();
    assert_eq!(local_day(before, &zone).to_string(), "2026-07-01");
    assert_eq!(
        local_day(before + Duration::seconds(1), &zone).to_string(),
        "2026-07-02"
    );
    let winter = FixedOffset::west_opt(5 * 3600).unwrap();
    assert_eq!(
        local_day(before + Duration::seconds(1), &winter).to_string(),
        "2026-07-01"
    );
}

#[test]
fn forecast_uses_recent_flow_and_expires_with_the_window() {
    let now: DateTime<Utc> = NOW.parse().unwrap();
    let mut entry = parse_line(
        include_str!("fixtures/claude.jsonl.fixture")
            .lines()
            .next()
            .unwrap()
            .as_bytes(),
    )
    .unwrap()
    .unwrap();
    entry.at = now - Duration::minutes(10);
    let raw = serde_json::json!({"five_hour":{"utilization":50,"resets_at":(now+Duration::hours(2)).to_rfc3339()}});
    let limits = parse_limits(&raw, now).unwrap().unwrap();
    let f = forecast(&[entry.clone()], Some(&limits), now);
    assert_eq!(f.state, "hits_limit");
    assert_eq!(f.hits_at, Some(now + Duration::minutes(30)));
    entry.at = now - Duration::minutes(40);
    assert_eq!(forecast(&[entry], Some(&limits), now).state, "not_on_pace");
    assert_eq!(
        forecast(&[], Some(&limits), now + Duration::hours(3)).state,
        "unavailable"
    );
    let pricing = Pricing::parse(include_str!("../../pricing.json")).unwrap();
    assert_eq!(summarize(vec![], &pricing, now).days.len(), 7);
}

#[test]
fn stale_and_reset_limits_do_not_tint_the_tray() {
    let now: DateTime<Utc> = NOW.parse().unwrap();
    let raw = serde_json::json!({"five_hour":{"utilization":95,"resets_at":(now+Duration::minutes(10)).to_rfc3339()}});
    let limits = parse_limits(&raw, now).unwrap().unwrap();
    assert_eq!(limits.current_windows(now).count(), 1);
    assert_eq!(
        limits.current_windows(now + Duration::minutes(10)).count(),
        0
    );
    assert_eq!(
        limits.current_windows(now + Duration::minutes(16)).count(),
        0
    );
    assert_eq!(
        limits.current_windows(now - Duration::minutes(1)).count(),
        0
    );
}
