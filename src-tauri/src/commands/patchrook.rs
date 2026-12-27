//! The only Patchrook request. Never pass the transport error, response body or
//! unrecognized JSON fields back to the webview.
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::time::Duration;

const MAX_BYTES: usize = 256 * 1024;
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
const INVALID: &str = "invalid_response";

#[derive(Deserialize, Serialize)]
pub struct Summary {
    version: u8,
    login: String,
    status: String,
    // A missing field is a schema error. Only an explicit null means unavailable.
    #[serde(deserialize_with = "Option::deserialize")]
    last_scan: Option<f64>,
    enabled_repositories: u64,
    repositories: u64,
    open_prs: u64,
    reviews_30d: u64,
    findings_30d: u64,
    calls_today: u64,
    daily_limit: u64,
    provider: String,
    recent: Vec<Review>,
}

#[derive(Deserialize, Serialize)]
struct Review {
    id: u64,
    repo: String,
    number: u64,
    head: String,
    title: String,
    timestamp: f64,
    status: String,
    findings: u64,
}

impl Summary {
    fn valid(&self) -> bool {
        // JavaScript Date takes milliseconds, while the wire format is seconds.
        let valid_time = |seconds| (0.0..=8_640_000_000_000.0).contains(&seconds);
        self.version == 1
            && matches!(
                self.status.as_str(),
                "running" | "paused" | "offline" | "degraded"
            )
            && matches!(
                self.provider.as_str(),
                "both" | "codex" | "claude" | "offline"
            )
            && self.last_scan.is_none_or(valid_time)
            && self.enabled_repositories <= self.repositories
            && [
                self.repositories,
                self.open_prs,
                self.reviews_30d,
                self.findings_30d,
                self.calls_today,
                self.daily_limit,
            ]
            .into_iter()
            .all(|n| n <= MAX_SAFE_INTEGER)
            && self.recent.iter().all(|review| {
                (1..=MAX_SAFE_INTEGER).contains(&review.id)
                    && (1..=MAX_SAFE_INTEGER).contains(&review.number)
                    && valid_time(review.timestamp)
                    && review.findings <= MAX_SAFE_INTEGER
            })
    }
}

pub(crate) fn patchrook_origin(raw: &str) -> Result<String, &'static str> {
    let url = tauri::Url::parse(raw).map_err(|_| "invalid_url")?;
    let host = url.host_str().ok_or("invalid_url")?;
    let origin = format!("https://{host}:8443");
    // Comparing the raw input with the only permitted spelling also rejects
    // empty credentials, dot segments and escapes normalized by URL parsers.
    if !raw
        .strip_suffix('/')
        .unwrap_or(raw)
        .eq_ignore_ascii_case(&origin)
        || !host.ends_with(".ts.net")
        || host.len() > 253
        || !host.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
    {
        return Err("invalid_url");
    }
    Ok(origin)
}

pub(super) fn fetch(dashboard_url: &str) -> Result<Summary, &'static str> {
    let origin = patchrook_origin(dashboard_url)?;
    // A fresh TLS client with no shared cookies, proxy or identity headers.
    // Tailscale Serve authenticates the owner independently of CipherManager.
    let response = ureq::AgentBuilder::new()
        .https_only(true)
        .try_proxy_from_env(false)
        .redirects(0)
        .timeout_connect(Duration::from_secs(4))
        .timeout(Duration::from_secs(10))
        .build()
        .get(&format!("{origin}/api/v1/summary"))
        .set("Accept", "application/json")
        .call();
    match response {
        Ok(r) | Err(ureq::Error::Status(_, r)) => parse_response(r),
        Err(_) => Err("offline"),
    }
}

fn parse_response(response: ureq::Response) -> Result<Summary, &'static str> {
    match response.status() {
        200 => {}
        401 | 403 => return Err("access_denied"),
        500..=599 => return Err("offline"),
        _ => return Err(INVALID),
    }
    // Bound the decoded stream even without Content-Length or with gzip.
    let mut body = Vec::new();
    response
        .into_reader()
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut body)
        .map_err(|_| "offline")?;
    if body.len() > MAX_BYTES {
        return Err(INVALID);
    }
    // Serde also accepts structs as positional arrays. Version 1 requires
    // named JSON objects both at the root and for every recent review.
    let json: serde_json::Value = serde_json::from_slice(&body).map_err(|_| INVALID)?;
    let recent = json["recent"].as_array().ok_or(INVALID)?;
    if recent.iter().any(|item| !item.is_object()) {
        return Err(INVALID);
    }
    let summary: Summary = serde_json::from_value(json).map_err(|_| INVALID)?;
    summary.valid().then_some(summary).ok_or(INVALID)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn only_accepts_the_literal_tailscale_https_root() {
        let origin = "https://worker-1.sample.ts.net:8443";
        assert_eq!(patchrook_origin(origin).unwrap(), origin);
        assert_eq!(
            patchrook_origin(&format!("{origin}/").to_uppercase()).unwrap(),
            origin
        );
        for invalid in [
            "http://node.sample.ts.net:8443",
            "https://node.sample.ts.net",
            "https://node.sample.ts.net:443",
            "https://node.sample.ts.net:08443",
            "https://ts.net:8443",
            "https://.ts.net:8443",
            "https://notts.net:8443",
            "https://node.ts.net.example.org:8443",
            "https://example.org@node.ts.net:8443",
            "https://user:pass@node.ts.net:8443",
            "https://@node.ts.net:8443",
            "https://-node.ts.net:8443",
            "https://node-.ts.net:8443",
            "https://node..ts.net:8443",
            "https://node_name.ts.net:8443",
            "https://node%2ets.net:8443",
            "https://node.\tts.net:8443",
            "https://127.0.0.1:8443",
            "https://[::1]:8443",
        ] {
            assert_eq!(patchrook_origin(invalid), Err("invalid_url"), "{invalid}");
        }
        for suffix in [
            "?",
            "#",
            "/?a=1",
            "/#fragment",
            "/x",
            "//",
            "/../",
            "/%2e",
            "\\",
            "\n",
        ] {
            assert_eq!(
                patchrook_origin(&format!("{origin}{suffix}")),
                Err("invalid_url")
            );
        }
        let long_label = "a".repeat(64);
        assert!(patchrook_origin(&format!("https://{long_label}.ts.net:8443")).is_err());
    }

    fn fixture() -> Value {
        json!({
            "version": 1, "login": "example", "status": "paused", "last_scan": null,
            "enabled_repositories": 2, "repositories": 3, "open_prs": 5,
            "reviews_30d": 8, "findings_30d": 13, "calls_today": 4,
            "daily_limit": 0, "provider": "both", "recent": [{
                "id": 81, "repo": "example/demo", "number": 5, "head": "a1b2c3",
                "title": "Update documentation", "timestamp": 1_770_000_000,
                "status": "done", "findings": 2,
            }],
        })
    }

    fn parse(status: u16, body: &str) -> Result<Summary, &'static str> {
        parse_response(ureq::Response::new(status, "Fixture", body).unwrap())
    }

    #[test]
    fn projects_only_the_expected_fields_for_the_webview() {
        let mut sample = fixture();
        sample["unexpected"] = json!("not part of the API");
        sample["recent"][0]["extra"] = json!(true);
        let summary = parse(200, &sample.to_string()).unwrap();
        assert_eq!(summary.last_scan, None);
        assert_eq!(summary.daily_limit, 0);
        assert_eq!((summary.reviews_30d, summary.calls_today), (8, 4));
        assert_eq!((summary.recent[0].id, summary.recent[0].number), (81, 5));
        let wire = serde_json::to_value(summary).unwrap();
        assert!(wire.get("unexpected").is_none());
        assert!(wire["recent"][0].get("extra").is_none());
        sample["recent"] = json!([]);
        sample["last_scan"] = json!(1_770_000_000.25);
        assert_eq!(
            parse(200, &sample.to_string()).unwrap().last_scan,
            Some(1_770_000_000.25)
        );
    }

    #[test]
    fn rejects_malformed_or_unsafe_fields() {
        let mut missing = fixture();
        missing.as_object_mut().unwrap().remove("last_scan");
        assert_eq!(parse(200, &missing.to_string()).err(), Some(INVALID));
        for (path, value) in [
            ("/version", json!(2)),
            ("/status", json!("unknown")),
            ("/provider", json!("unknown")),
            ("/enabled_repositories", json!(4)),
            ("/calls_today", json!(-1)),
            ("/last_scan", json!("yesterday")),
            ("/recent", json!({})),
            (
                "/recent/0",
                json!([81, "demo", 5, "head", "title", 1, "done", 0]),
            ),
            ("/recent/0/id", json!(0)),
            ("/recent/0/id", json!("81")),
            ("/recent/0/id", json!(MAX_SAFE_INTEGER + 1)),
            ("/recent/0/number", json!(0)),
            ("/recent/0/title", json!(null)),
            ("/recent/0/timestamp", json!(1e20)),
            ("/recent/0/findings", json!(0.5)),
        ] {
            let mut sample = fixture();
            *sample.pointer_mut(path).unwrap() = value;
            assert_eq!(
                parse(200, &sample.to_string()).err(),
                Some(INVALID),
                "{path}"
            );
        }
    }

    #[test]
    fn bounds_the_body_and_does_not_echo_server_errors() {
        let mut body = fixture().to_string();
        body.push_str(&" ".repeat(MAX_BYTES - body.len()));
        assert!(parse(200, &body).is_ok());
        body.push(' ');
        assert_eq!(parse(200, &body).err(), Some(INVALID));
        for (status, reason) in [
            (200, INVALID),
            (302, INVALID),
            (401, "access_denied"),
            (403, "access_denied"),
            (503, "offline"),
        ] {
            assert_eq!(parse(status, "private server message").err(), Some(reason));
        }
    }
}
