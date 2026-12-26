use chrono::{DateTime, Duration, Local, NaiveDate, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap},
    fs::{self, File},
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::SystemTime,
};

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
pub struct Tokens {
    pub input: u64,
    pub output: u64,
    pub cache_write: u64,
    pub cache_read: u64,
    pub cache_write_1h: u64,
}
impl Tokens {
    pub fn total(&self) -> u64 {
        self.input + self.output + self.cache_write + self.cache_read
    }
    pub fn add(&mut self, other: &Self) {
        self.input += other.input;
        self.output += other.output;
        self.cache_write += other.cache_write;
        self.cache_read += other.cache_read;
        self.cache_write_1h += other.cache_write_1h;
    }
}
#[derive(Debug, Clone)]
pub struct UsagePart {
    pub model: String,
    pub tokens: Tokens,
    pub billable: bool,
    pub cost_unavailable: bool,
}

#[derive(Debug, Clone)]
pub struct Entry {
    pub parts: Vec<UsagePart>,
    pub key: (String, String),
    pub at: DateTime<Utc>,
    pub model: String,
    pub tokens: Tokens,
}

pub fn local_day<T: TimeZone>(at: DateTime<Utc>, zone: &T) -> NaiveDate {
    at.with_timezone(zone).date_naive()
}

pub const HISTORY_DAYS: i64 = 90;

pub fn history_start(now: DateTime<Utc>) -> NaiveDate {
    local_day(now, &Local) - Duration::days(HISTORY_DAYS - 1)
}

#[derive(Default)]
pub(crate) struct FileState<S> {
    pub context: S,
    offset: u64,
    size: u64,
    modified: Option<SystemTime>,
    created: Option<SystemTime>,
    tail: Vec<u8>,
    pub entries: HashMap<(String, String), Entry>,
    malformed: u64,
}

#[derive(Default)]
pub struct LogCache<S = ()> {
    pub(crate) files: HashMap<PathBuf, FileState<S>>,
    pub source_updated_at: Option<DateTime<Utc>>,
}
type Parser = fn(&[u8]) -> Result<Option<Entry>, String>;

pub(crate) fn keep_max(entries: &mut HashMap<(String, String), Entry>, entry: Entry) {
    match entries.get_mut(&entry.key) {
        Some(old) => {
            let first = old.at.min(entry.at);
            if entry.tokens.total() > old.tokens.total() {
                *old = entry;
            }
            old.at = first;
        }
        None => {
            entries.insert(entry.key.clone(), entry);
        }
    }
}

impl LogCache<()> {
    pub fn update(
        &mut self,
        path: &Path,
        now: DateTime<Utc>,
        parser: Parser,
    ) -> Result<u64, String> {
        self.update_with(path, now, |_, line| parser(line), |_| false)
    }
}
impl<S: Default> LogCache<S> {
    pub fn update_with(
        &mut self,
        path: &Path,
        now: DateTime<Utc>,
        mut parser: impl FnMut(&mut S, &[u8]) -> Result<Option<Entry>, String>,
        ignore_oversized: fn(&[u8]) -> bool,
    ) -> Result<u64, String> {
        let metadata = match fs::metadata(path) {
            Ok(m) => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                self.files.retain(|p, _| !p.starts_with(path));
                return Ok(0);
            }
            Err(_) => return Err("A transcript cannot be read. Check folder permissions.".into()),
        };
        if !metadata.is_file() {
            return Ok(0);
        }
        let mut file = File::open(path).map_err(|_| {
            "A transcript is locked or unreadable. Retry after the writer releases it."
        })?;
        let state = self.files.entry(path.to_path_buf()).or_default();
        if state.size == metadata.len()
            && state.modified == metadata.modified().ok()
            && state.created == metadata.created().ok()
        {
            return Ok(0);
        }
        // Same-size rewrites, truncation, replacement and changed resume fingerprints restart this file only.
        let mut tail = vec![0; state.tail.len()];
        let same_tail = state.offset >= tail.len() as u64
            && file
                .seek(SeekFrom::Start(state.offset - tail.len() as u64))
                .is_ok()
            && file.read_exact(&mut tail).is_ok()
            && tail == state.tail;
        if metadata.len() <= state.size || state.created != metadata.created().ok() || !same_tail {
            *state = FileState::default();
        }
        file.seek(SeekFrom::Start(state.offset))
            .map_err(|_| "Cannot seek in a transcript.")?;
        let mut reader = BufReader::new(file);
        let start = state.offset;
        let cutoff = history_start(now);
        let mut line = Vec::new();
        loop {
            line.clear();
            // ponytail: cap a single JSONL record at 8 MiB; use a streaming JSON parser if larger records become common.
            let mut consumed = 0usize;
            let mut complete = false;
            loop {
                let chunk = reader
                    .fill_buf()
                    .map_err(|_| "Transcript read interrupted; cached totals retained.")?;
                if chunk.is_empty() {
                    break;
                }
                let n = chunk
                    .iter()
                    .position(|&c| c == b'\n')
                    .map_or(chunk.len(), |p| {
                        complete = true;
                        p + 1
                    });
                if line.len() + n <= 8 * 1024 * 1024 {
                    line.extend_from_slice(&chunk[..n]);
                }
                consumed += n;
                reader.consume(n);
                if complete {
                    break;
                }
            }
            if !complete {
                break;
            } // Do not advance past a writer's partial final line.
            state.offset += consumed as u64;
            if consumed != line.len() {
                if !ignore_oversized(&line) {
                    state.malformed += 1;
                }
                continue;
            }
            if line.iter().all(u8::is_ascii_whitespace) {
                continue;
            }
            match parser(&mut state.context, &line) {
                Ok(Some(entry)) if local_day(entry.at, &Local) >= cutoff => {
                    keep_max(&mut state.entries, entry)
                }
                Ok(_) => {}
                Err(_) => state.malformed += 1,
            }
        }
        state.size = metadata.len();
        state.modified = metadata.modified().ok();
        state.created = metadata.created().ok();
        state.tail.resize(state.offset.min(64) as usize, 0);
        reader
            .seek(SeekFrom::Start(state.offset - state.tail.len() as u64))
            .map_err(|_| "Cannot fingerprint a transcript.")?;
        reader
            .read_exact(&mut state.tail)
            .map_err(|_| "Transcript changed during reading; retry refresh.")?;
        self.source_updated_at = Some(now);
        Ok(state.offset - start)
    }

    pub fn merged(&self) -> HashMap<(String, String), Entry> {
        let mut entries = HashMap::new();
        for file in self.files.values() {
            for entry in file.entries.values() {
                keep_max(&mut entries, entry.clone());
            }
        }
        entries
    }
    pub fn malformed_lines(&self) -> u64 {
        self.files.values().map(|f| f.malformed).sum()
    }
    pub fn file_count(&self) -> usize {
        self.files.len()
    }
    pub fn retain_files(&mut self, paths: &[PathBuf]) {
        self.files.retain(|p, _| paths.contains(p));
    }
    pub fn prune(&mut self, now: DateTime<Utc>) {
        let cutoff = history_start(now);
        for file in self.files.values_mut() {
            file.entries
                .retain(|_, entry| local_day(entry.at, &Local) >= cutoff);
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Rate {
    pub input: f64,
    pub output: f64,
    pub cache_write: f64,
    pub cache_read: f64,
    pub cache_write_1h: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Pricing {
    pub updated: String,
    pub source: String,
    pub models: BTreeMap<String, Rate>,
}
impl Pricing {
    pub fn parse(text: &str) -> Result<Self, String> {
        let pricing: Self = serde_json::from_str(text)
            .map_err(|_| "Pricing JSON is invalid; bundled rates are in use.")?;
        if pricing.models.is_empty()
            || pricing.models.iter().any(|(key, r)| {
                key.is_empty()
                    || [
                        r.input,
                        r.output,
                        r.cache_write,
                        r.cache_read,
                        r.cache_write_1h,
                    ]
                    .iter()
                    .any(|v| !v.is_finite() || *v < 0. || *v > 1_000_000.)
            })
        {
            return Err("Pricing must contain model IDs and nonnegative finite rates.".into());
        }
        Ok(pricing)
    }
    pub fn with_overrides(&self, overrides: Self) -> Self {
        let mut combined = self.clone();
        combined.models.extend(overrides.models);
        combined
    }
    pub fn cost(&self, model: &str, tokens: &Tokens) -> Option<f64> {
        let rate = self
            .models
            .iter()
            .filter(|(key, _)| {
                model == key.as_str()
                    || model.strip_prefix(key.as_str()).is_some_and(|tail| {
                        tail.strip_prefix('-').is_some_and(|date| {
                            date.len() == 8 && date.bytes().all(|c| c.is_ascii_digit())
                        })
                    })
            })
            .max_by_key(|(key, _)| key.len())?
            .1;
        Some(
            (tokens.input as f64 * rate.input
                + tokens.output as f64 * rate.output
                + tokens.cache_write.saturating_sub(tokens.cache_write_1h) as f64
                    * rate.cache_write
                + tokens.cache_write_1h as f64 * rate.cache_write_1h
                + tokens.cache_read as f64 * rate.cache_read)
                / 1_000_000.,
        )
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LimitWindow {
    pub label: String,
    pub percent: f64,
    pub resets_at: Option<DateTime<Utc>>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Limits {
    pub session: Option<LimitWindow>,
    pub weekly: Option<LimitWindow>,
    pub scoped: Vec<LimitWindow>,
    pub fetched_at: DateTime<Utc>,
}
impl Limits {
    pub fn current_windows(&self, now: DateTime<Utc>) -> impl Iterator<Item = &LimitWindow> {
        let fresh = self.fetched_at <= now && now - self.fetched_at < Duration::minutes(15);
        self.windows()
            .filter(move |w| fresh && w.resets_at.is_none_or(|reset| reset > now))
    }
    pub fn windows(&self) -> impl Iterator<Item = &LimitWindow> {
        self.session
            .iter()
            .chain(self.weekly.iter())
            .chain(self.scoped.iter())
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelUsage {
    pub model: String,
    pub tokens: Tokens,
    pub total: u64,
    pub cost: Option<f64>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DailyUsage {
    pub day: NaiveDate,
    pub total: u64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryDay {
    pub day: NaiveDate,
    pub total: u64,
    pub tokens: Tokens,
    pub cost: Option<f64>,
    pub models: Vec<ModelUsage>,
    pub tokens_complete: bool,
}
impl HistoryDay {
    pub fn mark_incomplete(&mut self) {
        self.tokens_complete = false;
        self.cost = None;
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Forecast {
    pub state: String,
    pub hits_at: Option<DateTime<Utc>>,
    pub tokens_per_minute: f64,
}

pub fn forecast(entries: &[Entry], limits: Option<&Limits>, now: DateTime<Utc>) -> Forecast {
    let recent: u64 = entries
        .iter()
        .filter(|e| e.at > now - Duration::minutes(30) && e.at <= now)
        .map(|e| e.tokens.total())
        .sum();
    let rate = recent as f64 / 30.;
    let result = |state: &str, hits_at| Forecast {
        state: state.into(),
        hits_at,
        tokens_per_minute: rate,
    };
    let Some(limits) = limits.filter(|l| now - l.fetched_at < Duration::minutes(15)) else {
        return result("unavailable", None);
    };
    let Some(window) = &limits.session else {
        return result("unavailable", None);
    };
    let Some(reset) = window.resets_at.filter(|r| *r > now) else {
        return result("unavailable", None);
    };
    if window.percent >= 100. {
        return result("reached", Some(now));
    }
    if rate == 0. {
        return result("not_on_pace", None);
    }
    let start = reset - Duration::hours(5);
    let block: u64 = entries
        .iter()
        .filter(|e| e.at >= start && e.at <= limits.fetched_at)
        .map(|e| e.tokens.total())
        .sum();
    if block == 0 || window.percent < 5. {
        return result("unavailable", None);
    }
    // PokeTokenBar/Core/UsageStore.swift::forecastDepletion. Token capacity is inferred, not an official plan allowance.
    // ponytail: token-weighted projection cannot see use on other devices or model quota weights; replace with sampled quota deltas if calibration becomes available.
    let minutes = (100. - window.percent) * block as f64 / window.percent / rate;
    if !minutes.is_finite() || minutes >= (reset - now).num_seconds() as f64 / 60. {
        return result("not_on_pace", None);
    }
    result(
        "hits_limit",
        Some(now + Duration::seconds((minutes * 60.).ceil() as i64)),
    )
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderSnapshot {
    pub id: String,
    pub name: String,
    pub subtitle: String,
    pub installed: bool,
    pub tokens_complete: bool,
    pub total: u64,
    pub tokens: Tokens,
    pub cost: Option<f64>,
    pub models: Vec<ModelUsage>,
    pub days: Vec<DailyUsage>,
    pub history: Vec<HistoryDay>,
    pub history_start: NaiveDate,
    pub history_end: NaiveDate,
    pub source: String,
    pub source_updated_at: Option<DateTime<Utc>>,
    pub limits: Option<Limits>,
    pub forecast: Forecast,
    pub messages: Vec<String>,
    pub limits_message: Option<String>,
    pub files: usize,
    pub updated_at: DateTime<Utc>,
}

impl ProviderSnapshot {
    pub fn mark_incomplete(&mut self) {
        self.tokens_complete = false;
        self.cost = None;
        for day in &mut self.history {
            day.mark_incomplete();
        }
    }
}

pub fn summarize(entries: Vec<Entry>, pricing: &Pricing, now: DateTime<Utc>) -> ProviderSnapshot {
    let today = local_day(now, &Local);
    let mut buckets: BTreeMap<NaiveDate, BTreeMap<String, ModelUsage>> = (0..HISTORY_DAYS)
        .rev()
        .map(|n| (today - Duration::days(n), BTreeMap::new()))
        .collect();
    for e in &entries {
        if e.at > now {
            continue;
        }
        let day = local_day(e.at, &Local);
        if let Some(models) = buckets.get_mut(&day) {
            for part in &e.parts {
                let model = models
                    .entry(part.model.clone())
                    .or_insert_with(|| ModelUsage {
                        model: part.model.clone(),
                        tokens: Tokens::default(),
                        total: 0,
                        cost: Some(0.),
                    });
                model.tokens.add(&part.tokens);
                model.total += part.tokens.total();
                let cost = if part.cost_unavailable {
                    None
                } else if part.billable {
                    pricing.cost(&part.model, &part.tokens)
                } else {
                    Some(0.)
                };
                model.cost = model.cost.zip(cost).map(|(sum, cost)| sum + cost);
            }
        }
    }
    let history: Vec<_> = buckets
        .into_iter()
        .map(|(day, models)| {
            let mut tokens = Tokens::default();
            let mut models: Vec<_> = models.into_values().collect();
            for model in &models {
                tokens.add(&model.tokens);
            }
            models.sort_by_key(|m| std::cmp::Reverse(m.total));
            let cost = models
                .iter()
                .try_fold(0., |sum, m| m.cost.map(|cost| sum + cost));
            HistoryDay {
                day,
                total: tokens.total(),
                tokens,
                cost,
                models,
                tokens_complete: true,
            }
        })
        .collect();
    let current = history.last().expect("history includes today");
    let days = history
        .iter()
        .skip(history.len() - 7)
        .map(|day| DailyUsage {
            day: day.day,
            total: day.total,
        })
        .collect();
    ProviderSnapshot {
        id: String::new(),
        name: String::new(),
        subtitle: String::new(),
        installed: false,
        tokens_complete: true,
        total: current.total,
        tokens: current.tokens.clone(),
        cost: current.cost,
        models: current.models.clone(),
        days,
        history,
        history_start: history_start(now),
        history_end: today,
        source: String::new(),
        source_updated_at: None,
        limits: None,
        forecast: forecast(&entries, None, now),
        messages: vec![],
        limits_message: None,
        files: 0,
        updated_at: now,
    }
}

pub fn history_csv(
    providers: &[ProviderSnapshot],
    start: NaiveDate,
    end: NaiveDate,
    provider: Option<&str>,
) -> Result<String, String> {
    let selected: Vec<_> = providers
        .iter()
        .filter(|p| provider.is_none_or(|id| p.id == id))
        .collect();
    if selected.is_empty() {
        return Err("No matching provider history is available.".into());
    }
    if start > end
        || selected
            .iter()
            .any(|p| start < p.history_start || end > p.history_end)
    {
        return Err("Choose dates within the available 90-day history.".into());
    }
    fn cell(value: &str) -> String {
        let formula =
            value.starts_with(['\t', '\r']) || value.trim_start().starts_with(['=', '+', '-', '@']);
        format!(
            "\"{}{}\"",
            if formula { "'" } else { "" },
            value.replace('"', "\"\"")
        )
    }
    let mut csv = String::from(
        "day,provider,model,total,input,output,cache_write,cache_read,cost_usd,tokens_complete\r\n",
    );
    for provider in selected {
        for day in provider
            .history
            .iter()
            .filter(|d| d.day >= start && d.day <= end)
        {
            let empty = ModelUsage {
                model: String::new(),
                tokens: Tokens::default(),
                total: 0,
                cost: day.cost,
            };
            let models = if day.models.is_empty() {
                std::slice::from_ref(&empty)
            } else {
                &day.models
            };
            for model in models {
                csv.push_str(&format!(
                    "{},{},{},{},{},{},{},{},{},{}\r\n",
                    day.day,
                    cell(&provider.id),
                    cell(&model.model),
                    model.total,
                    model.tokens.input,
                    model.tokens.output,
                    model.tokens.cache_write,
                    model.tokens.cache_read,
                    if day.tokens_complete {
                        model.cost.map(|v| v.to_string()).unwrap_or_default()
                    } else {
                        String::new()
                    },
                    day.tokens_complete
                ));
            }
        }
    }
    Ok(csv)
}
