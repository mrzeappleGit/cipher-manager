use cipher_meter::providers::claude::parse_line;

const FIXTURE: &str = include_str!("fixtures/claude.jsonl.fixture");

#[test]
fn reads_real_usage_without_double_counting_nested_details() {
    let entry = parse_line(FIXTURE.lines().next().unwrap().as_bytes())
        .unwrap()
        .unwrap();
    assert_eq!(entry.model, "claude-fable-5-1");
    assert_eq!(entry.tokens.input, 86);
    assert_eq!(entry.tokens.output, 764);
    assert_eq!(entry.tokens.cache_write, 2000);
    assert_eq!(entry.tokens.cache_write_1h, 2000);
    assert_eq!(entry.tokens.cache_read, 66055);
    assert_eq!(entry.tokens.total(), 68905);
}

#[test]
fn ignores_non_assistant_records_and_rejects_broken_usage() {
    assert!(
        parse_line(br#"{"type":"user","message":{"content":"redacted"}}"#)
            .unwrap()
            .is_none()
    );
    assert!(parse_line(b"{bad json}").is_err());
    let mut row: serde_json::Value = serde_json::from_str(FIXTURE.lines().next().unwrap()).unwrap();
    row["message"]["usage"]["input_tokens"] = (-1).into();
    assert!(parse_line(row.to_string().as_bytes()).is_err());
    row["message"]["usage"]["input_tokens"] = "changed schema".into();
    assert!(parse_line(row.to_string().as_bytes()).is_err());
}

#[test]
fn real_fallback_attributes_each_attempt_once() {
    let line = include_str!("fixtures/claude-fallback.jsonl.fixture")
        .lines()
        .next()
        .unwrap();
    let entry = parse_line(line.as_bytes()).unwrap().unwrap();
    assert_eq!(entry.tokens.total(), 775593);
    assert_eq!(entry.parts.len(), 2);
    assert_eq!(entry.parts[0].model, "claude-fable-5");
    assert_eq!(entry.parts[0].tokens.cache_write_1h, 927);
    assert_eq!(entry.parts[1].model, "claude-opus-4-8");
    assert_eq!(entry.parts[1].tokens.cache_write_1h, 0);
}

#[test]
fn ignores_real_synthetic_record_with_null_iterations() {
    let line = include_str!("fixtures/claude-null-iterations.jsonl.fixture").trim();
    assert!(parse_line(line.as_bytes()).unwrap().is_none());
}
