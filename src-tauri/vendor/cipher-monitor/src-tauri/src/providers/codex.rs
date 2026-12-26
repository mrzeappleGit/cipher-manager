use super::Provider;
use crate::usage::{
    forecast, keep_max, summarize, Entry, LimitWindow, Limits, LogCache, Pricing, ProviderSnapshot,
    Tokens, UsagePart,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    fs,
    io::Read,
    path::PathBuf,
    time::{Duration, Instant},
};

// Schema and replay rules: PokeTokenBar/Core/LocalUsageReader.swift::parseCodexRollout,
// comparableUsagePrefixCount, resolveOwnedEvents, shouldTrustCodexTotalOnlyLast.
// Incremental offsets use the same cache as Claude; each file owns its parsing context.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
struct Vector {
    input_tokens: u64,
    cached_input_tokens: u64,
    cache_write_input_tokens: u64,
    output_tokens: u64,
    reasoning_output_tokens: u64,
    total_tokens: u64,
}
impl Vector {
    fn fields(self) -> [u64; 6] {
        [
            self.input_tokens,
            self.cached_input_tokens,
            self.cache_write_input_tokens,
            self.output_tokens,
            self.reasoning_output_tokens,
            self.total_tokens,
        ]
    }
    fn validate(self) -> Result<(), String> {
        if self.fields().iter().any(|v| *v > 1_000_000_000_000)
            || self.cached_input_tokens + self.cache_write_input_tokens > self.input_tokens
            || self.reasoning_output_tokens > self.output_tokens
        {
            return Err("Inconsistent Codex usage counters.".into());
        }
        Ok(())
    }
    fn lower_than(self, old: Self) -> bool {
        self.fields().iter().zip(old.fields()).any(|(a, b)| *a < b)
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct UsageState {
    cumulative: Vector,
    last: Vector,
}
#[derive(Deserialize)]
struct Info {
    last_token_usage: Option<Vector>,
    total_token_usage: Option<Vector>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
struct Payload {
    #[serde(rename = "type")]
    kind: String,
    id: Option<String>,
    session_id: Option<String>,
    forked_from_id: Option<String>,
    parent_thread_id: Option<String>,
    thread_source: Option<String>,
    source: Value,
    model: Option<String>,
    info: Option<Info>,
    rate_limits: Value,
}
#[derive(Deserialize)]
struct Record {
    #[serde(rename = "type")]
    kind: String,
    timestamp: Option<DateTime<Utc>>,
    payload: Option<Payload>,
}
struct Event {
    state: Option<UsageState>,
    session: String,
    at: DateTime<Utc>,
}
#[derive(Default)]
pub struct CodexParser {
    owner: Option<String>,
    parent: Option<String>,
    subagent: bool,
    session: String,
    model: String,
    history: Vec<Event>,
    latest_limits: Option<Limits>,
}
// Read only the top-level type without materializing (or finishing) a potentially huge payload.
fn ignored_record(prefix: &[u8]) -> bool {
    struct Kind<'a>(&'a mut Option<String>);
    impl<'de> serde::de::Visitor<'de> for Kind<'_> {
        type Value = ();
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("a rollout object")
        }
        fn visit_map<M: serde::de::MapAccess<'de>>(self, mut map: M) -> Result<(), M::Error> {
            while let Some(key) = map.next_key::<String>()? {
                if key == "type" {
                    *self.0 = Some(map.next_value()?);
                    return Ok(());
                }
                map.next_value::<serde::de::IgnoredAny>()?;
            }
            Err(serde::de::Error::missing_field("type"))
        }
    }
    use serde::Deserializer;
    let mut kind = None;
    // The rest of the map is deliberately left unread; only the decoded top-level type matters.
    let _ = serde_json::Deserializer::from_slice(prefix).deserialize_map(Kind(&mut kind));
    kind.is_some_and(|kind| matches!(kind.as_str(), "response_item" | "compacted"))
}

impl CodexParser {
    pub fn parse(&mut self, line: &[u8]) -> Result<Option<Entry>, String> {
        if ignored_record(line) {
            return Ok(None);
        }
        // Typed deserialization discards prompts/tools instead of retaining arbitrary JSON payloads.
        let row: Record = serde_json::from_slice(line).map_err(|_| "Unrecognized Codex record.")?;
        let Some(p) = row.payload else {
            return Ok(None);
        };
        match row.kind.as_str() {
            "session_meta" => {
                let id = p.id.or(p.session_id).filter(|s| !s.is_empty());
                if self.owner.is_none() {
                    self.owner = id.clone();
                    self.parent = p
                        .forked_from_id
                        .or(p.parent_thread_id)
                        .filter(|s| !s.is_empty());
                    self.subagent = p.thread_source.as_deref() == Some("subagent")
                        || !p.source["subagent"].is_null();
                }
                if let Some(id) = id {
                    if self.session != id {
                        self.model.clear();
                    }
                    self.session = id;
                }
                return Ok(None);
            }
            "turn_context" => {
                self.model = p.model.filter(|s| !s.is_empty()).unwrap_or_default();
                return Ok(None);
            }
            "event_msg" if p.kind == "token_count" => {}
            _ => return Ok(None),
        }
        let at = row
            .timestamp
            .ok_or("Codex token event has no valid timestamp.")?;
        if !p.rate_limits.is_null() {
            if let Ok(Some(limits)) = parse_limits(&p.rate_limits, at) {
                if self
                    .latest_limits
                    .as_ref()
                    .is_none_or(|old| at >= old.fetched_at)
                {
                    self.latest_limits = Some(limits);
                }
            }
        }
        let Some(info) = p.info else { return Ok(None) }; // Rate-limit-only event.
        let last = info
            .last_token_usage
            .ok_or("Codex event has no per-turn usage.")?;
        last.validate()?;
        if let Some(cumulative) = info.total_token_usage {
            cumulative.validate()?;
        }
        let state = info
            .total_token_usage
            .map(|cumulative| UsageState { cumulative, last });
        let previous = self.history.last().filter(|e| e.session == self.session);
        if state.is_some() && previous.is_some_and(|e| e.state == state) {
            return Ok(None);
        }
        let total_only = last.input_tokens + last.output_tokens == 0 && last.total_tokens > 0;
        let trust_total = total_only
            && info.total_token_usage.is_none_or(|c| {
                c.input_tokens + c.output_tokens == 0
                    || c.total_tokens == last.total_tokens
                    || previous
                        .and_then(|e| e.state)
                        .is_some_and(|old| c.total_tokens > old.cumulative.total_tokens)
            });
        let tokens = Tokens {
            input: if trust_total {
                last.total_tokens
            } else {
                last.input_tokens - last.cached_input_tokens - last.cache_write_input_tokens
            },
            output: last.output_tokens,
            cache_read: last.cached_input_tokens,
            cache_write: last.cache_write_input_tokens,
            cache_write_1h: 0,
        };
        let model = if self.model.is_empty() {
            "unknown".into()
        } else {
            self.model.clone()
        };
        let key = (String::new(), self.history.len().to_string());
        self.history.push(Event {
            state,
            session: self.session.clone(),
            at,
        });
        Ok(Some(Entry {
            key,
            at,
            model: model.clone(),
            tokens: tokens.clone(),
            parts: vec![UsagePart {
                model,
                billable: tokens.total() > 0,
                tokens,
                cost_unavailable: trust_total,
            }],
        }))
    }
}

pub fn parse_limits(raw: &Value, now: DateTime<Utc>) -> Result<Option<Limits>, String> {
    // REST fields: ai-token-monitor/src-tauri/src/providers/codex.rs::try_fetch_usage,
    // extract_rate_limits_candidate; sample in codex-limits.json.
    // CodexParser fields: sample in codex.jsonl. Never assume primary means five hours.
    let candidate = raw.get("rate_limit").unwrap_or(raw);
    let mut limits = Limits {
        session: None,
        weekly: None,
        scoped: vec![],
        fetched_at: now,
    };
    for (rest, log) in [
        ("primary_window", "primary"),
        ("secondary_window", "secondary"),
    ] {
        let w = candidate
            .get(rest)
            .or_else(|| candidate.get(log))
            .unwrap_or(&Value::Null);
        if w.is_null() {
            continue;
        }
        let percent = w["used_percent"]
            .as_f64()
            .filter(|p| p.is_finite() && (0. ..=100.).contains(p))
            .ok_or("ChatGPT returned an invalid limit percentage.")?;
        let seconds = w["limit_window_seconds"]
            .as_u64()
            .or_else(|| w["window_minutes"].as_u64().and_then(|m| m.checked_mul(60)))
            .filter(|s| *s > 0)
            .ok_or("ChatGPT returned an unknown limit duration.")?;
        let reset = w
            .get("reset_at")
            .or_else(|| w.get("resets_at"))
            .unwrap_or(&Value::Null);
        let resets_at = if reset.is_null() {
            None
        } else {
            Some(
                reset
                    .as_i64()
                    .and_then(|t| DateTime::from_timestamp(t, 0))
                    .ok_or("ChatGPT returned an invalid reset time.")?,
            )
        };
        let label = match seconds {
            18000 => "5-hour session".into(),
            604800 => "Weekly".into(),
            _ => format!("{}-minute window", seconds / 60),
        };
        let window = LimitWindow {
            label,
            percent,
            resets_at,
        };
        match seconds {
            18000 => limits.session = Some(window),
            604800 => limits.weekly = Some(window),
            _ => limits.scoped.push(window),
        }
    }
    if limits.windows().next().is_none() {
        return Err("ChatGPT did not return recognized Codex plan limits for this account.".into());
    }
    Ok(Some(limits))
}

pub struct Codex {
    roots: Vec<PathBuf>,
    credentials: PathBuf,
    cache: LogCache<CodexParser>,
    errors: HashMap<PathBuf, String>,
    scan_errors: Vec<String>,
    client: Result<reqwest::blocking::Client, reqwest::Error>,
    next_request: Instant,
    limits: Option<Limits>,
    limits_message: Option<String>,
}
impl Codex {
    pub fn new(home: PathBuf) -> Self {
        let config = std::env::var_os("CODEX_HOME")
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".codex"));
        Self::from_config(config)
    }
    pub fn from_config(config: PathBuf) -> Self {
        Self {
            roots: vec![config.join("sessions"), config.join("archived_sessions")],
            credentials: config.join("auth.json"),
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
                self.limits_message = limits.is_none().then(|| "Sign in to Codex CLI with ChatGPT to read plan limits. API-key accounts have no ChatGPT plan bars.".into());
                self.limits = limits;
            }
            Err(message) => {
                self.limits_message = Some(message);
                self.limits = None;
            }
        }
    }
    fn entries(&self) -> (Vec<Entry>, bool) {
        let mut merged = HashMap::new();
        let mut uncertain_fork = false;
        for (path, file) in &self.cache.files {
            let rollout = &file.context;
            // Raw histories already include inherited prefixes, so prefix comparison also
            // handles fork-of-fork without recursively cloning whole histories.
            let matched = rollout
                .parent
                .as_ref()
                .and_then(|parent| {
                    self.cache
                        .files
                        .iter()
                        .filter(|(p, f)| *p != path && f.context.owner.as_ref() == Some(parent))
                        .map(|(_, f)| {
                            rollout
                                .history
                                .iter()
                                .zip(&f.context.history)
                                .take_while(|(a, b)| a.state.is_some() && a.state == b.state)
                                .count()
                        })
                        .max()
                })
                .unwrap_or(0);
            let mut skip = matched;
            if rollout.parent.is_some()
                && matched == 0
                && !rollout.subagent
                && !rollout.history.is_empty()
            {
                // Same fallback as PokeTokenBar::fallbackReplayCount when ancestry is missing.
                // ponytail: timing cannot prove replay; surface uncertainty, replace with explicit replay IDs if Codex adds them.
                uncertain_fork = true;
                skip = 1 + rollout
                    .history
                    .windows(2)
                    .take_while(|p| (p[1].at - p[0].at).num_milliseconds() < 1000)
                    .count();
            }
            let mut epoch = 0u64;
            let mut previous: Option<Vector> = None;
            let mut previous_owner = "";
            for (index, event) in rollout.history.iter().enumerate().skip(skip) {
                let owner = if rollout.parent.is_some() {
                    rollout.owner.as_deref().unwrap_or("")
                } else {
                    &event.session
                };
                if owner != previous_owner {
                    epoch = 0;
                    previous = None;
                }
                if let Some(state) = event.state {
                    if previous.is_some_and(|p| state.cumulative.lower_than(p)) {
                        epoch += 1;
                    }
                    previous = Some(state.cumulative);
                } else {
                    previous = None;
                }
                previous_owner = owner;
                let Some(entry) = file.entries.get(&(String::new(), index.to_string())) else {
                    continue;
                };
                let mut entry = entry.clone();
                entry.key = if let Some(state) = event.state.filter(|_| !owner.is_empty()) {
                    (
                        format!("{owner}|{epoch}"),
                        format!("{:?}|{:?}", state.cumulative.fields(), state.last.fields()),
                    )
                } else {
                    (path.to_string_lossy().into_owned(), index.to_string())
                };
                keep_max(&mut merged, entry);
            }
        }
        (merged.into_values().collect(), uncertain_fork)
    }
}
impl Provider for Codex {
    fn refresh_limits(&mut self) {
        Codex::refresh_limits(self);
    }
    fn is_installed(&self) -> bool {
        self.roots.iter().any(|r| r.is_dir())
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
                        Err(_) if self.scan_errors.is_empty() => self.scan_errors.push(
                            "Some Codex folders cannot be read. Totals may be incomplete.".into(),
                        ),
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
            match self
                .cache
                .update_with(file, now, CodexParser::parse, ignored_record)
            {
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
        let (entries, uncertain_fork) = self.entries();
        // Fresh official snapshots embedded by Codex are useful offline; preserve their original age.
        let logged = self
            .cache
            .files
            .values()
            .filter_map(|f| f.context.latest_limits.as_ref())
            .filter(|l| l.fetched_at <= now)
            .max_by_key(|l| l.fetched_at);
        let limits = self
            .limits
            .as_ref()
            .into_iter()
            .chain(logged)
            .max_by_key(|l| l.fetched_at)
            .cloned();
        let forecast = forecast(&entries, limits.as_ref(), now);
        let total_only = entries
            .iter()
            .any(|e| e.tokens.total() > 0 && e.parts.iter().any(|p| p.cost_unavailable));
        let mut snapshot = summarize(entries, pricing, now);
        snapshot.id = "chatgpt".into();
        snapshot.name = "ChatGPT".into();
        snapshot.subtitle = "Codex CLI".into();
        snapshot.installed = self.is_installed();
        snapshot.files = self.cache.file_count();
        snapshot.source = "Local transcripts".into();
        snapshot.source_updated_at = self.cache.source_updated_at;
        snapshot.limits_message = if limits.as_ref().is_some_and(|l| {
            self.limits
                .as_ref()
                .is_none_or(|live| l.fetched_at > live.fetched_at)
        }) {
            Some(
                format!(
                    "Last reported by Codex CLI. {}",
                    self.limits_message
                        .as_deref()
                        .unwrap_or(if self.limits.is_some() {
                            ""
                        } else {
                            "Checking live plan limits."
                        })
                )
                .trim()
                .into(),
            )
        } else {
            self.limits_message.clone()
        };
        snapshot.limits = limits;
        snapshot.forecast = forecast;
        snapshot.messages.extend(self.scan_errors.clone());
        if !snapshot.installed {
            snapshot
                .messages
                .push("Codex transcripts not found. Run Codex CLI to create a session.".into());
        }
        if let Some(e) = self.errors.values().next() {
            snapshot.messages.push(e.clone());
        }
        if self.cache.malformed_lines() > 0 {
            snapshot.messages.push(format!(
                "{} unreadable records skipped; totals may be incomplete.",
                self.cache.malformed_lines()
            ));
        }
        if uncertain_fork {
            snapshot.messages.push(
                "Some fork ancestry is unavailable; copied usage was estimated from replay timing."
                    .into(),
            );
        }
        if total_only {
            snapshot.messages.push("Some records contain only total tokens. Their input/output split and cost are unavailable; totals are included under input.".into());
        }
        if snapshot.cost.is_none() {
            snapshot.messages.push("Some models have no price or token breakdown. Add known model rates to pricing.json.".into());
        }
        if !snapshot.installed
            || !self.errors.is_empty()
            || !self.scan_errors.is_empty()
            || self.cache.malformed_lines() > 0
            || uncertain_fork
        {
            snapshot.mark_incomplete();
        }
        snapshot
    }
    fn official_limits(&mut self) -> Result<Option<Limits>, String> {
        self.next_request = Instant::now() + Duration::from_secs(60);
        let text = match fs::read_to_string(&self.credentials) {
            Ok(text) => text,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => {
                return Err("Codex credentials cannot be read. Check file permissions.".into())
            }
        };
        let auth: Value = serde_json::from_str(&text)
            .map_err(|_| "Codex is updating its credentials. Try refresh shortly.")?;
        if auth["auth_mode"]
            .as_str()
            .is_some_and(|mode| mode != "chatgpt")
        {
            return Ok(None);
        }
        let Some(token) = auth["tokens"]["access_token"]
            .as_str()
            .filter(|s| !s.is_empty())
        else {
            return Ok(None);
        };
        // ai-token-monitor/providers/codex.rs::try_fetch_usage.
        // Do not mirror its refresh-token flow: credentials remain read-only.
        let client = self
            .client
            .as_ref()
            .map_err(|_| "Could not initialize secure ChatGPT limit requests.")?;
        let mut request = client
            .get("https://chatgpt.com/backend-api/wham/usage")
            .bearer_auth(token)
            .header("User-Agent", "codex-cli")
            .header("Accept", "application/json");
        if let Some(account) = auth["tokens"]["account_id"]
            .as_str()
            .filter(|s| !s.is_empty())
        {
            request = request.header("ChatGPT-Account-Id", account);
        }
        let response = request.send().map_err(|_| {
            "ChatGPT limits unavailable offline or on this network. Local usage is still tracked."
        })?;
        match response.status().as_u16() {
            200 => {}
            401 | 403 => {
                return Err(
                    "Codex login expired or rejected. Sign in again in Codex CLI, then refresh."
                        .into(),
                )
            }
            429 => {
                let delay = response
                    .headers()
                    .get("retry-after")
                    .and_then(|h| h.to_str().ok())
                    .and_then(|s| {
                        s.parse::<u64>().ok().or_else(|| {
                            DateTime::parse_from_rfc2822(s).ok().map(|d| {
                                (d.with_timezone(&Utc) - Utc::now()).num_seconds().max(0) as u64
                            })
                        })
                    })
                    .unwrap_or(300)
                    .clamp(60, 86400);
                self.next_request = Instant::now() + Duration::from_secs(delay);
                return Err(format!(
                    "ChatGPT rate-limited this check. Retry in {} minutes.",
                    delay.div_ceil(60)
                ));
            }
            code => {
                return Err(format!(
                    "ChatGPT limit endpoint returned HTTP {code}. Local usage is still tracked."
                ))
            }
        }
        let mut body = Vec::new();
        response
            .take(1_048_577)
            .read_to_end(&mut body)
            .map_err(|_| "ChatGPT limit response was interrupted.")?;
        if body.len() > 1_048_576 {
            return Err("ChatGPT limit response exceeded its expected size.".into());
        }
        let raw: Value = serde_json::from_slice(&body)
            .map_err(|_| "ChatGPT returned an unrecognized limit response.")?;
        parse_limits(&raw, Utc::now())
    }
}
