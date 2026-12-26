use super::Provider;
use crate::usage::{forecast, summarize, LimitWindow, Limits, LogCache, Pricing, ProviderSnapshot};
use crate::usage::{Entry, Tokens, UsagePart};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    time::{Duration, Instant},
};

#[derive(Deserialize)]
struct Record {
    #[serde(rename = "type")]
    kind: String,
    timestamp: Option<chrono::DateTime<chrono::Utc>>,
    #[serde(rename = "requestId")]
    request_id: Option<String>,
    message: Option<Message>,
}
#[derive(Deserialize)]
struct Message {
    id: Option<String>,
    model: Option<String>,
    usage: Option<Usage>,
    stop_reason: Option<String>,
}
#[derive(Deserialize)]
struct Usage {
    input_tokens: u64,
    output_tokens: u64,
    #[serde(default)]
    cache_creation_input_tokens: u64,
    #[serde(default)]
    cache_read_input_tokens: u64,
    cache_creation: Option<CacheCreation>,
    #[serde(default)]
    iterations: Option<Vec<Iteration>>,
}
#[derive(Deserialize)]
struct Iteration {
    #[serde(rename = "type")]
    kind: String,
    model: Option<String>,
    #[serde(flatten)]
    usage: Usage,
}
#[derive(Deserialize)]
struct CacheCreation {
    #[serde(default)]
    ephemeral_1h_input_tokens: u64,
}

pub fn parse_line(line: &[u8]) -> Result<Option<Entry>, String> {
    // Base schema/dedup: PokeTokenBar/Core/LocalUsageReader.swift; TTL split: ai-token-monitor/providers/claude_code.rs.
    let row: Record = serde_json::from_slice(line)
        .map_err(|_| "Unrecognized or incomplete transcript record.")?;
    if row.kind != "assistant" {
        return Ok(None);
    }
    let Some(msg) = row.message else {
        return Err("Assistant message is missing.".into());
    };
    let Some(usage) = msg.usage else {
        return Ok(None);
    };
    let model = msg.model.unwrap_or_else(|| "unknown".into());
    if model.starts_with('<') || model == "synthetic" {
        return Ok(None);
    }
    let key = (
        msg.id
            .filter(|id| !id.is_empty())
            .ok_or("Usage record has no message ID.")?,
        row.request_id.unwrap_or_default(),
    );
    let at = row
        .timestamp
        .ok_or("Usage record has no valid timestamp.")?;
    let mut parts = vec![];
    // Confirmed with a local fallback fixture and Anthropic's per-attempt billing documentation:
    // https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback#billing-and-rate-limits
    // Only fallback chains replace the outer totals; ordinary iterations decompose the same usage.
    let iterations = usage.iterations.as_deref().unwrap_or_default();
    if iterations.iter().any(|i| i.kind == "fallback_message") {
        if iterations.len() > 1000 {
            return Err("Too many usage iterations.".into());
        }
        for attempt in iterations {
            let model = attempt
                .model
                .clone()
                .ok_or("Fallback attempt has no model.")?;
            parts.push(UsagePart {
                cost_unavailable: false,
                model,
                tokens: attempt.usage.tokens()?,
                billable: attempt.usage.output_tokens > 0,
            });
        }
    } else {
        parts.push(UsagePart {
            cost_unavailable: false,
            model: model.clone(),
            tokens: usage.tokens()?,
            billable: !(msg.stop_reason.as_deref() == Some("refusal") && usage.output_tokens == 0),
        });
    }
    let mut tokens = Tokens::default();
    for part in &parts {
        tokens.add(&part.tokens);
    }
    Ok(Some(Entry {
        key,
        at,
        model,
        tokens,
        parts,
    }))
}

impl Usage {
    fn tokens(&self) -> Result<Tokens, String> {
        let tokens = Tokens {
            input: self.input_tokens,
            output: self.output_tokens,
            cache_write: self.cache_creation_input_tokens,
            cache_read: self.cache_read_input_tokens,
            cache_write_1h: self
                .cache_creation
                .as_ref()
                .map_or(0, |c| c.ephemeral_1h_input_tokens),
        };
        if [
            tokens.input,
            tokens.output,
            tokens.cache_write,
            tokens.cache_read,
        ]
        .iter()
        .any(|v| *v > 1_000_000_000_000)
            || tokens.cache_write_1h > tokens.cache_write
        {
            return Err("Usage counters are inconsistent.".into());
        }
        Ok(tokens)
    }
}
pub fn parse_limits(raw: &Value, now: DateTime<Utc>) -> Result<Option<Limits>, String> {
    // PokeTokenBar/Core/Models.swift::LimitStatus and OAuthLimitEntry; the sample response includes both formats.
    fn window(raw: &Value, label: String, field: &str) -> Result<LimitWindow, String> {
        let percent = raw[field]
            .as_f64()
            .filter(|v| v.is_finite() && *v >= 0. && *v <= 100.)
            .ok_or("Claude returned an unrecognized limit percentage.")?;
        let resets_at = match &raw["resets_at"] {
            Value::Null => None,
            Value::String(s) => Some(
                s.parse()
                    .map_err(|_| "Claude returned an invalid reset date.")?,
            ),
            _ => return Err("Claude returned an unrecognized reset date.".into()),
        };
        Ok(LimitWindow {
            label,
            percent,
            resets_at,
        })
    }
    let mut result = Limits {
        session: None,
        weekly: None,
        scoped: vec![],
        fetched_at: now,
    };
    for (key, label) in [
        ("five_hour", "5-hour session"),
        ("seven_day", "Weekly"),
        ("seven_day_opus", "Opus weekly"),
        ("seven_day_sonnet", "Sonnet weekly"),
    ] {
        if !raw[key].is_null() {
            let w = window(&raw[key], label.into(), "utilization")?;
            match key {
                "five_hour" => result.session = Some(w),
                "seven_day" => result.weekly = Some(w),
                _ => result.scoped.push(w),
            }
        }
    }
    if let Some(entries) = raw["limits"].as_array() {
        for entry in entries {
            match entry["kind"].as_str() {
                Some("session") if result.session.is_none() => {
                    result.session = Some(window(entry, "5-hour session".into(), "percent")?)
                }
                Some("weekly_all") if result.weekly.is_none() => {
                    result.weekly = Some(window(entry, "Weekly".into(), "percent")?)
                }
                Some("weekly_scoped") => {
                    let name = entry["scope"]["model"]["display_name"]
                        .as_str()
                        .unwrap_or("Model");
                    let w = window(entry, format!("{name} weekly"), "percent")?;
                    result.scoped.retain(|old| old.label != w.label);
                    result.scoped.push(w);
                }
                _ => {}
            }
        }
    }
    if result.windows().next().is_none() {
        return Err("Claude did not return recognized plan limits for this account.".into());
    }
    Ok(Some(result))
}

pub struct Claude {
    roots: Vec<PathBuf>,
    credentials: PathBuf,
    cache: LogCache,
    errors: HashMap<PathBuf, String>,
    scan_errors: Vec<String>,
    client: Result<reqwest::blocking::Client, reqwest::Error>,
    next_request: Instant,
    pub limits: Option<Limits>,
    pub limits_message: Option<String>,
}
impl Claude {
    pub fn new(home: PathBuf) -> Self {
        let config = std::env::var_os("CLAUDE_CONFIG_DIR")
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".claude"));
        let mut roots = vec![home.join(".claude/projects")];
        let configured = config.join("projects");
        if !roots.contains(&configured) {
            roots.push(configured);
        }
        Self {
            roots,
            credentials: config.join(".credentials.json"),
            cache: LogCache::default(),
            errors: HashMap::new(),
            scan_errors: vec![],
            client: reqwest::blocking::Client::builder()
                .timeout(Duration::from_secs(15))
                .redirect(reqwest::redirect::Policy::none())
                .build(),
            next_request: Instant::now(),
            limits: None,
            limits_message: None,
        }
    }
    pub fn refresh_limits(&mut self) {
        if Instant::now() < self.next_request {
            return;
        }
        match self.official_limits() {
            Ok(limits) => {
                self.limits_message = limits
                    .is_none()
                    .then(|| "Sign in to Claude Code to read official plan limits.".into());
                self.limits = limits;
            }
            Err(message) => {
                self.limits_message = Some(message);
                self.limits = None;
            }
        }
    }
}
impl Provider for Claude {
    fn refresh_limits(&mut self) {
        Claude::refresh_limits(self);
    }
    fn is_installed(&self) -> bool {
        self.roots.iter().any(|root| root.is_dir())
    }
    fn roots(&self) -> &[PathBuf] {
        &self.roots
    }
    fn set_extra_roots(&mut self, roots: Vec<PathBuf>) {
        for root in roots {
            if !self.roots.contains(&root) {
                self.roots.push(root);
            }
        }
    }
    fn update_files(&mut self, paths: Option<&[PathBuf]>, now: DateTime<Utc>) {
        let initial = paths.is_none();
        let roots = paths.unwrap_or(&self.roots);
        let mut files = vec![];
        if initial {
            self.scan_errors.clear();
        }
        for root in roots {
            if root.is_dir() {
                for entry in walkdir::WalkDir::new(root).follow_links(false) {
                    match entry {
                        Ok(e)
                            if e.file_type().is_file()
                                && e.path().extension().is_some_and(|x| x == "jsonl") =>
                        {
                            files.push(e.into_path())
                        }
                        Err(_) => {
                            if self.scan_errors.is_empty() {
                                self.scan_errors.push("Some transcript folders cannot be read. Totals may be incomplete.".into());
                            }
                        }
                        _ => {}
                    }
                }
            } else if root.extension().is_some_and(|x| x == "jsonl") || !root.exists() {
                files.push(root.clone());
            }
        }
        files.sort();
        files.dedup();
        for file in &files {
            match self.cache.update(file, now, parse_line) {
                Ok(_) => {
                    self.errors.remove(file);
                }
                Err(e) => {
                    self.errors.insert(file.clone(), e);
                }
            }
        }
        if initial && self.scan_errors.is_empty() {
            self.cache.retain_files(&files);
            self.errors.retain(|p, _| files.contains(p));
        }
    }
    fn scan_today(&mut self, now: DateTime<Utc>, pricing: &Pricing) -> ProviderSnapshot {
        self.cache.prune(now);
        let entries: Vec<_> = self.cache.merged().into_values().collect();
        let forecast = forecast(&entries, self.limits.as_ref(), now);
        let mut snapshot = summarize(entries, pricing, now);
        snapshot.id = "claude".into();
        snapshot.name = "Claude".into();
        snapshot.subtitle = "Claude Code".into();
        snapshot.installed = self.is_installed();
        snapshot.files = self.cache.file_count();
        snapshot.source = "Local transcripts".into();
        snapshot.source_updated_at = self.cache.source_updated_at;
        snapshot.limits = self.limits.clone();
        snapshot.limits_message = self.limits_message.clone();
        snapshot.forecast = forecast;
        snapshot.messages.extend(self.scan_errors.clone());
        if !snapshot.installed {
            snapshot
                .messages
                .push("Claude transcripts not found. Run Claude Code to create a session.".into());
        }
        if let Some(error) = self.errors.values().next() {
            snapshot.messages.push(error.clone());
        }
        if self.cache.malformed_lines() > 0 {
            snapshot.messages.push(format!(
                "{} unreadable records skipped; totals may be incomplete.",
                self.cache.malformed_lines()
            ));
        }
        if snapshot.cost.is_none() {
            snapshot
                .messages
                .push("Some models have no price. Add their rates to pricing.json.".into());
        }
        if !snapshot.installed
            || !self.errors.is_empty()
            || !self.scan_errors.is_empty()
            || self.cache.malformed_lines() > 0
        {
            snapshot.mark_incomplete();
        }
        snapshot
    }
    fn official_limits(&mut self) -> Result<Option<Limits>, String> {
        self.next_request = Instant::now() + Duration::from_secs(60);
        // Read-only auth and endpoint: PokeTokenBar/Core/OAuthLimitsProvider.swift;
        // Windows reference: ksmaster03/claude-usage-tray/claude_usage_tray/api.py.
        let text = match fs::read_to_string(&self.credentials) {
            Ok(text) => text,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => {
                return Err("Claude credentials cannot be read. Check file permissions.".into())
            }
        };
        let auth: Value = serde_json::from_str(&text)
            .map_err(|_| "Claude is updating its credentials. Try refresh shortly.")?;
        let oauth = &auth["claudeAiOauth"];
        let Some(token) = oauth["accessToken"].as_str().filter(|s| !s.is_empty()) else {
            return Ok(None);
        };
        if oauth["expiresAt"]
            .as_i64()
            .is_some_and(|expires| expires <= Utc::now().timestamp_millis())
        {
            return Err("Claude login expired. Open Claude Code and sign in, then refresh.".into());
        }
        let client = self
            .client
            .as_ref()
            .map_err(|_| "Could not initialize secure limit requests.")?;
        let response = client.get("https://api.anthropic.com/api/oauth/usage")
            .bearer_auth(token).header("anthropic-beta", "oauth-2025-04-20").send()
            .map_err(|_| "Claude limits unavailable offline or on this network. Local usage is still tracked.")?;
        match response.status().as_u16() {
            200 => {}
            401 | 403 => {
                return Err(
                    "Claude login rejected. Sign in again in Claude Code, then refresh.".into(),
                )
            }
            429 => {
                let delay = response
                    .headers()
                    .get("retry-after")
                    .and_then(|h| h.to_str().ok())
                    .and_then(|s| {
                        s.parse::<u64>().ok().or_else(|| {
                            DateTime::parse_from_rfc2822(s).ok().map(|date| {
                                (date.with_timezone(&Utc) - Utc::now()).num_seconds().max(0) as u64
                            })
                        })
                    })
                    .unwrap_or(300)
                    .max(60);
                self.next_request = Instant::now()
                    .checked_add(Duration::from_secs(delay))
                    .unwrap_or_else(|| Instant::now() + Duration::from_secs(86400));
                return Err(format!(
                    "Claude rate-limited this check. Retry in {} minutes.",
                    delay.div_ceil(60)
                ));
            }
            code => {
                return Err(format!(
                    "Claude limit endpoint returned HTTP {code}. Local usage is still tracked."
                ))
            }
        }
        if response.content_length().is_some_and(|n| n > 1_048_576) {
            return Err("Claude limit response exceeded its expected size.".into());
        }
        let raw: Value = response
            .json()
            .map_err(|_| "Claude returned an unrecognized limit response.")?;
        parse_limits(&raw, Utc::now())
    }
}
