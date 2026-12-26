use crate::usage::{history_start, local_day, Entry, Tokens, UsagePart};
use chrono::{DateTime, Duration, Local, NaiveDate, Utc};
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    time::SystemTime,
};

// PokeTokenBar/Core/LocalAdditionalUsageProvider.swift::parseCursorBubble and cursorRowQuery.
// Sample of the local schema: tests/fixtures/cursor/local-bubbles.json.
fn count(value: Option<&Value>) -> Result<u64, String> {
    match value {
        None | Some(Value::Null) => Ok(0),
        Some(v) => v
            .as_u64()
            .or_else(|| v.as_str()?.replace(',', "").parse().ok())
            .filter(|n| *n <= 1_000_000_000_000)
            .ok_or_else(|| "Invalid Cursor token counter.".into()),
    }
}
fn date(value: &Value) -> Option<DateTime<Utc>> {
    if let Some(s) = value.as_str() {
        if let Ok(d) = DateTime::parse_from_rfc3339(s) {
            return Some(d.with_timezone(&Utc));
        }
    }
    let n = value.as_i64().or_else(|| value.as_str()?.parse().ok())?;
    if n >= 1_000_000_000_000 {
        DateTime::from_timestamp_millis(n)
    } else if n >= 1_000_000_000 {
        DateTime::from_timestamp(n, 0)
    } else {
        None
    }
}
fn entry(key: String, at: DateTime<Utc>, model: String, tokens: Tokens, unpriced: bool) -> Entry {
    Entry {
        key: ("cursor".into(), key),
        at,
        model: model.clone(),
        tokens: tokens.clone(),
        parts: vec![UsagePart {
            model,
            tokens,
            billable: true,
            cost_unavailable: unpriced,
        }],
    }
}
pub fn parse_bubble(key: &str, value: &Value) -> Result<Option<Entry>, String> {
    if !key.starts_with("bubbleId:") {
        return Ok(None);
    }
    let usage = value
        .get("tokenCount")
        .and_then(Value::as_object)
        .ok_or("Cursor bubble has no tokenCount object.")?;
    let tokens = Tokens {
        input: count(usage.get("inputTokens"))?,
        output: count(usage.get("outputTokens"))?,
        ..Tokens::default()
    };
    let at = date(&value["createdAt"]).ok_or("Cursor bubble has no valid timestamp.")?;
    if tokens.total() == 0 {
        return Ok(None);
    }
    let model = value["modelType"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("unknown")
        .to_owned();
    // Local counters do not expose cache categories; preserve counts but do not invent a cost.
    Ok(Some(entry(key.to_owned(), at, model, tokens, true)))
}

#[derive(Clone)]
struct LocalRow {
    at: Option<DateTime<Utc>>,
    entry: Option<Entry>,
    malformed: bool,
}
type Fingerprint = (u64, Option<SystemTime>, Option<SystemTime>);
fn fingerprint(path: &Path) -> Option<Fingerprint> {
    fs::metadata(path)
        .ok()
        .map(|m| (m.len(), m.modified().ok(), m.created().ok()))
}
#[derive(Default)]
pub struct DatabaseCache {
    rows: HashMap<String, LocalRow>,
    high_water: i64,
    source_updated_at: Option<DateTime<Utc>>,
    database: Option<Fingerprint>,
    wal: Option<Fingerprint>,
}
impl DatabaseCache {
    pub fn entries(&self) -> impl Iterator<Item = &Entry> {
        self.rows.values().filter_map(|r| r.entry.as_ref())
    }
    pub fn incomplete(&self, now: DateTime<Utc>) -> bool {
        self.incomplete_day(local_day(now, &Local))
    }
    fn incomplete_day(&self, day: NaiveDate) -> bool {
        self.rows.values().any(|r| {
            (r.malformed || r.entry.is_none()) && r.at.is_none_or(|at| local_day(at, &Local) == day)
        })
    }
    fn prune(&mut self, now: DateTime<Utc>) {
        self.rows.retain(|_, row| {
            row.at
                .is_none_or(|at| local_day(at, &Local) >= history_start(now))
        });
    }
    pub fn malformed(&self) -> usize {
        self.rows.values().filter(|r| r.malformed).count()
    }
    pub fn update(
        &mut self,
        path: &Path,
        now: DateTime<Utc>,
        force: bool,
    ) -> Result<usize, String> {
        let database = fingerprint(path);
        if database.is_none() {
            if path
                .try_exists()
                .map_err(|_| "Cannot inspect the Cursor database.")?
            {
                return Err("Cannot read the Cursor database metadata.".into());
            }
            *self = Self::default();
            return Ok(0);
        }
        let wal = fingerprint(&PathBuf::from(format!("{}-wal", path.display())));
        if !force && self.database == database && self.wal == wal {
            return Ok(0);
        }
        let mut connection=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_ONLY|OpenFlags::SQLITE_OPEN_NO_MUTEX)
            .map_err(|_|"Cursor database is locked or unreadable. Local totals will retry on the next change or Refresh.")?;
        connection
            .busy_timeout(std::time::Duration::from_millis(100))
            .map_err(|_| "Cannot configure the Cursor reader.")?;
        connection
            .execute_batch("PRAGMA query_only=ON; PRAGMA cache_size=-1024; PRAGMA mmap_size=0;")
            .map_err(|_| "Cannot configure the read-only Cursor database.")?;
        let transaction = connection
            .transaction()
            .map_err(|_| "Cursor database is busy.")?;
        let maximum: i64 = transaction
            .query_row("SELECT COALESCE(MAX(rowid),0) FROM cursorDiskKV", [], |r| {
                r.get(0)
            })
            .map_err(|_| "Cursor database schema changed: cursorDiskKV is unavailable.")?;
        let reset = force
            || self.database.as_ref().map(|m| m.2) != database.as_ref().map(|m| m.2)
            || maximum < self.high_water;
        let after = if reset { 0 } else { self.high_water };
        // Project metadata inside SQLite so message content never enters the Rust cache.
        let projection="SELECT key,CASE WHEN length(value)<=8388608 THEN CASE WHEN json_valid(CAST(value AS TEXT)) THEN json_object('createdAt',json_extract(CAST(value AS TEXT),'$.createdAt'),'modelType',json_extract(CAST(value AS TEXT),'$.modelType'),'tokenCount',json_extract(CAST(value AS TEXT),'$.tokenCount')) END END FROM cursorDiskKV";
        let sql = if after == 0 {
            format!("{projection} WHERE key GLOB 'bubbleId:*'")
        } else {
            format!("{projection} NOT INDEXED WHERE rowid>?1 AND key GLOB 'bubbleId:*'")
        };
        let mut statement = transaction
            .prepare(&sql)
            .map_err(|_| "Cursor bubble schema could not be read.")?;
        let mut query = if after == 0 {
            statement.query([])
        } else {
            statement.query([after])
        }
        .map_err(|_| "Cursor database query failed.")?;
        let mut changed = vec![];
        while let Some(row) = query
            .next()
            .map_err(|_| "Cursor database read was interrupted.")?
        {
            let key: String = row.get(0).map_err(|_| "Cursor bubble key is invalid.")?;
            let value: Option<String> = row
                .get(1)
                .map_err(|_| "Cursor bubble metadata is invalid.")?;
            let parsed = value.and_then(|s| serde_json::from_str::<Value>(&s).ok());
            let at = parsed.as_ref().and_then(|v| date(&v["createdAt"]));
            let result = parsed
                .as_ref()
                .ok_or("invalid JSON")
                .map_err(str::to_string)
                .and_then(|v| parse_bubble(&key, v));
            let malformed = result.is_err();
            changed.push((
                key,
                LocalRow {
                    at,
                    entry: result.ok().flatten(),
                    malformed,
                },
            ));
        }
        drop(query);
        drop(statement);
        // Keys are a small covering-index read. This removes deletions without rereading bubble payloads.
        let mut keys = transaction
            .prepare("SELECT key FROM cursorDiskKV WHERE key GLOB 'bubbleId:*'")
            .map_err(|_| "Cursor key index is unavailable.")?;
        let live = keys
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|_| "Cursor key index read failed.")?
            .collect::<Result<HashSet<_>, _>>()
            .map_err(|_| "Cursor key index read failed.")?;
        let count = changed.len();
        if reset {
            self.rows.clear();
        }
        for (key, row) in changed {
            self.rows.insert(key, row);
        }
        self.rows.retain(|key, _| live.contains(key));
        self.prune(now);
        self.source_updated_at = Some(now);
        self.high_water = maximum;
        self.database = database;
        self.wal = wal;
        // ponytail: Cursor's REPLACE writes get new rowids; a future in-place UPDATE writer needs
        // change tracking beyond rowids. Manual Refresh currently performs that reconciliation.
        Ok(count)
    }
}

use crate::usage::{LimitWindow, Limits};
pub struct DashboardPage {
    pub entries: Vec<Entry>,
    pub has_next: bool,
}
pub fn parse_dashboard(value: &Value, page: usize) -> Result<DashboardPage, String> {
    // PokeTokenBar/Core/CursorUsageAPI.swift::parseUsageEvent, hasNextPage.
    let events = ["usageEventsDisplay", "usageEvents", "events"]
        .into_iter()
        .find_map(|k| value[k].as_array())
        .ok_or("Cursor dashboard schema changed: usage events are missing.")?;
    let mut entries = HashMap::new();
    let mut occurrences: HashMap<String, u64> = HashMap::new();
    for event in events {
        let at =
            date(&event["timestamp"]).ok_or("Cursor dashboard event has no valid timestamp.")?;
        let usage = event["tokenUsage"]
            .as_object()
            .ok_or("Cursor dashboard event has no token breakdown.")?;
        let tokens = Tokens {
            input: count(usage.get("inputTokens"))?,
            output: count(usage.get("outputTokens"))?,
            cache_write: count(usage.get("cacheWriteTokens"))?,
            cache_read: count(usage.get("cacheReadTokens"))?,
            ..Tokens::default()
        };
        let model = event["model"]
            .as_str()
            .filter(|m| !m.is_empty())
            .unwrap_or("unknown")
            .to_owned();
        let id = ["id", "eventId", "requestId"]
            .into_iter()
            .find_map(|k| {
                event[k]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
            })
            .unwrap_or_else(|| {
                // Without server IDs, identical events may be distinct requests. Retain their multiplicity.
                let identity = serde_json::json!([
                    at.timestamp_millis(),
                    model,
                    tokens.input,
                    tokens.output,
                    tokens.cache_write,
                    tokens.cache_read
                ])
                .to_string();
                let n = occurrences.entry(identity.clone()).or_default();
                *n += 1;
                format!("{identity}|{page}|{n}")
            });
        crate::usage::keep_max(
            &mut entries,
            entry(format!("api|{id}"), at, model, tokens, false),
        );
    }
    let pagination = &value["pagination"];
    let has_next = if let Some(next) = pagination["hasNextPage"].as_bool() {
        next
    } else if let Some(pages) = pagination["numPages"].as_u64() {
        (page as u64) < pages
    } else if let Some(total) = value["totalUsageEventsCount"].as_u64() {
        (page as u64) * 100 < total
    } else {
        events.len() >= 100
    };
    if has_next && events.is_empty() {
        return Err("Cursor dashboard pagination is incomplete.".into());
    }
    Ok(DashboardPage {
        entries: entries.into_values().collect(),
        has_next,
    })
}
fn percent(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|n| n.is_finite() && *n >= 0.)
        .map(|n| n.min(100.))
}
pub fn parse_monthly_limits(value: &Value, now: DateTime<Utc>) -> Result<Option<Limits>, String> {
    // Cursor's monthly usage response: GetCurrentPeriodUsageResponse, PlanUsage.
    if value["enabled"].as_bool() == Some(false) {
        return Ok(None);
    }
    let plan = value["planUsage"]
        .as_object()
        .ok_or("Cursor monthly usage schema changed.")?;
    let reset = date(&value["billingCycleEnd"]);
    let mut windows = vec![];
    for (field, label) in [
        ("autoPercentUsed", "Auto usage (monthly)"),
        ("apiPercentUsed", "API usage (monthly)"),
    ] {
        if let Some(p) = plan.get(field) {
            windows.push(LimitWindow {
                label: label.into(),
                percent: percent(p).ok_or("Invalid Cursor monthly percentage.")?,
                resets_at: reset,
            });
        }
    }
    if windows.is_empty() {
        let reported = plan.get("totalPercentUsed").and_then(percent);
        let ratio = || {
            let used = plan.get("totalSpend")?.as_f64()?;
            let cap = plan.get("limit")?.as_f64()?;
            (used.is_finite() && used >= 0. && cap.is_finite() && cap > 0.)
                .then_some((100. * used / cap).min(100.))
        };
        let p = reported
            .or_else(ratio)
            .ok_or("Cursor did not report a measurable monthly allowance.")?;
        windows.push(LimitWindow {
            label: "Plan usage (monthly)".into(),
            percent: p,
            resets_at: reset,
        });
    }
    Ok(Some(Limits {
        session: None,
        weekly: None,
        scoped: windows,
        fetched_at: now,
    }))
}

use serde::{Deserialize, Serialize};
use std::io::Read;
#[derive(Default, Serialize, Deserialize)]
struct Settings {
    enabled: bool,
    cookie: String,
}
#[derive(Serialize)]
pub struct SettingsInfo {
    pub enabled: bool,
    pub cookie_set: bool,
}
pub fn normalize_cookie(raw: &str) -> Result<String, String> {
    let raw = raw
        .trim()
        .strip_prefix("WorkosCursorSessionToken=")
        .unwrap_or(raw.trim());
    let value = percent_encoding::percent_decode_str(raw)
        .decode_utf8()
        .map_err(|_| "Cookie must be valid text.")?;
    if value.len() > 8192
        || !value
            .bytes()
            .all(|b| (33..127).contains(&b) && !b";,\"\\\\".contains(&b))
    {
        return Err("Paste only the Cursor session-cookie value; spaces, header separators and control characters are not allowed.".into());
    }
    Ok(value.into_owned())
}
#[cfg(windows)]
fn protect(bytes: &[u8], encrypt: bool) -> Result<Vec<u8>, String> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};
    if bytes.len() > 65536 {
        return Err("Cursor settings file is too large.".into());
    }
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len() as u32,
        pbData: bytes.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // Current-user DPAPI, no machine-wide encryption and no credential prompts.
    // https://learn.microsoft.com/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 {
            return Err("Windows could not unlock Cursor settings. Re-enter the cookie or choose Forget cookie.".into());
        }
        let result = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        if !encrypt {
            std::ptr::write_bytes(output.pbData, 0, output.cbData as usize);
        }
        LocalFree(output.pbData.cast());
        Ok(result)
    }
}
#[cfg(not(windows))]
fn protect(_: &[u8], _: bool) -> Result<Vec<u8>, String> {
    Err("Encrypted Cursor settings require Windows.".into())
}
fn read_settings(dir: &Path) -> Result<Settings, String> {
    let file = match fs::File::open(dir.join("cursor-settings.bin")) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Settings::default()),
        Err(_) => return Err("Cursor settings cannot be read.".into()),
    };
    let mut bytes = vec![];
    file.take(65537)
        .read_to_end(&mut bytes)
        .map_err(|_| "Cursor settings cannot be read.")?;
    let mut plain = protect(&bytes, false)?;
    let result = serde_json::from_slice(&plain).map_err(|_| "Cursor settings are invalid.".into());
    plain.fill(0);
    result
}
pub fn settings_info(dir: &Path) -> Result<SettingsInfo, String> {
    let value = read_settings(dir)?;
    Ok(SettingsInfo {
        enabled: value.enabled,
        cookie_set: !value.cookie.is_empty(),
    })
}
pub fn save_settings(
    dir: &Path,
    enabled: bool,
    cookie: Option<String>,
    clear_cookie: bool,
) -> Result<(), String> {
    let cookie = if clear_cookie {
        String::new()
    } else if let Some(raw) = cookie {
        normalize_cookie(&raw)?
    } else {
        read_settings(dir)?.cookie
    };
    let mut plain = serde_json::to_vec(&Settings { enabled, cookie })
        .map_err(|_| "Cannot encode Cursor settings.")?;
    let result = protect(&plain, true);
    plain.fill(0);
    let bytes = result?;
    fs::create_dir_all(dir).map_err(|_| "Cannot create the settings folder.")?;
    let temp = dir.join("cursor-settings.bin.tmp");
    fs::write(&temp, bytes).map_err(|_| "Cannot save Cursor settings.")?;
    fs::rename(temp, dir.join("cursor-settings.bin"))
        .map_err(|_| "Cannot replace Cursor settings.")?;
    Ok(())
}

use super::Provider;
use crate::usage::{summarize, Pricing, ProviderSnapshot};
use base64::Engine;
use std::time::{Duration as Wait, Instant};

const EVENTS_URL: &str = "https://cursor.com/api/dashboard/get-filtered-usage-events";
const LIMITS_URL: &str =
    "https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage";

pub struct Cursor {
    databases: Vec<PathBuf>,
    roots: Vec<PathBuf>,
    config_dir: PathBuf,
    caches: HashMap<PathBuf, DatabaseCache>,
    errors: HashMap<PathBuf, String>,
    api_entries: Option<Vec<Entry>>,
    api_fetched: Option<DateTime<Utc>>,
    local_fetched: Option<DateTime<Utc>>,
    api_history_failed: bool,
    limits: Option<Limits>,
    message: Option<String>,
    last_credential: String,
    next_request: Instant,
    settings_fingerprint: Option<Fingerprint>,
    client: Result<reqwest::blocking::Client, reqwest::Error>,
}
impl Cursor {
    pub fn new(home: PathBuf) -> Self {
        let roaming = dirs::config_dir().unwrap_or_else(|| home.join("AppData/Roaming"));
        let root = std::env::var_os("CURSOR_DATA_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| roaming.join("Cursor/User/globalStorage"));
        Self::with_paths(
            vec![root.join("state.vscdb")],
            roaming.join("cipherManager/monitor"),
        )
    }
    pub fn with_paths(databases: Vec<PathBuf>, config_dir: PathBuf) -> Self {
        let mut roots: Vec<_> = databases
            .iter()
            .filter_map(|p| p.parent().map(Path::to_path_buf))
            .collect();
        roots.push(config_dir.clone());
        Self {
            databases,
            roots,
            config_dir,
            caches: HashMap::new(),
            errors: HashMap::new(),
            api_entries: None,
            api_fetched: None,
            local_fetched: None,
            api_history_failed: false,
            limits: None,
            message: None,
            last_credential: String::new(),
            next_request: Instant::now(),
            settings_fingerprint: None,
            client: reqwest::blocking::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Wait::from_secs(10))
                .build(),
        }
    }
    fn credential(&self, settings: &Settings) -> Result<String, String> {
        if !settings.cookie.is_empty() {
            return normalize_cookie(&settings.cookie);
        }
        if let Ok(token) = std::env::var("CURSOR_SESSION_TOKEN") {
            if !token.trim().is_empty() {
                return normalize_cookie(&token);
            }
        }
        for path in &self.databases {
            if !path.exists() {
                continue;
            }
            let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
                .map_err(|_| "Cursor login database is busy.")?;
            db.busy_timeout(Wait::from_millis(100))
                .map_err(|_| "Cannot read Cursor login.")?;
            let raw = db.query_row(
                "SELECT CAST(value AS TEXT) FROM ItemTable WHERE key='cursorAuth/accessToken'",
                [],
                |row| row.get::<_, String>(0),
            );
            if let Ok(raw) = raw {
                if !raw.trim().is_empty() {
                    return normalize_cookie(&raw);
                }
            }
        }
        Err("Sign in to Cursor, or paste its session cookie in Settings > Cursor.".into())
    }
    fn response(&mut self, request: reqwest::blocking::RequestBuilder) -> Result<Value, String> {
        let response = request
            .send()
            .map_err(|_| "Cursor dashboard is unavailable offline or on this network.")?;
        match response.status().as_u16(){
            200=>{},
            401|403=>return Err("Cursor login expired or was rejected. Sign in to Cursor again or update the cookie in Settings > Cursor.".into()),
            429=>{
                let wait=response.headers().get("retry-after").and_then(|h|h.to_str().ok()).and_then(|s|s.parse::<u64>().ok()).unwrap_or(300).clamp(60,86400);
                self.next_request=Instant::now()+Wait::from_secs(wait);
                return Err(format!("Cursor rate-limited this check. Retry in {} minutes.",wait.div_ceil(60)));
            }
            code=>return Err(format!("Cursor dashboard returned HTTP {code}. Local tracking continues.")),
        }
        let mut body = vec![];
        response
            .take(1_048_577)
            .read_to_end(&mut body)
            .map_err(|_| "Cursor response was interrupted.")?;
        if body.len() > 1_048_576 {
            return Err("Cursor response was larger than expected.".into());
        }
        serde_json::from_slice(&body)
            .map_err(|_| "Cursor dashboard returned an unrecognized response.".into())
    }
    fn fetch_dashboard(&mut self, cookie: &str, now: DateTime<Utc>) -> Result<Vec<Entry>, String> {
        // PokeTokenBar/Core/CursorUsageAPI.swift::fetchFilteredEvents: bounded pages, epoch-ms strings.
        // Replace the complete 90-day snapshot atomically; never add API totals to SQLite totals.
        let start = history_start(now)
            .and_hms_opt(0, 0, 0)
            .unwrap()
            .and_local_timezone(Local)
            .earliest()
            .ok_or("Cannot determine local day boundary.")?;
        let deadline = Instant::now() + Wait::from_secs(45);
        let mut entries = HashMap::new();
        for page in 1..=100 {
            if Instant::now() >= deadline {
                return Err("Cursor history fetch timed out before all pages arrived.".into());
            }
            if !read_settings(&self.config_dir)?.enabled {
                return Err("Cursor dashboard connection was disabled.".into());
            }
            let request=self.client.as_ref().map_err(|_|"Cannot initialize secure Cursor requests.")?
                .post(EVENTS_URL).header("Cookie",format!("WorkosCursorSessionToken={cookie}"))
                .header("Origin","https://cursor.com").header("Referer","https://cursor.com/dashboard/usage").header("User-Agent","Mozilla/5.0")
                .json(&serde_json::json!({"teamId":0,"startDate":start.timestamp_millis().to_string(),"endDate":now.timestamp_millis().to_string(),"page":page,"pageSize":100}));
            let parsed = parse_dashboard(&self.response(request)?, page)?;
            for entry in parsed.entries {
                crate::usage::keep_max(&mut entries, entry);
            }
            if !parsed.has_next {
                return Ok(entries
                    .into_values()
                    .filter(|e| e.at >= start && e.at <= now)
                    .collect());
            }
        }
        Err("Cursor history exceeds the supported 10,000-event fetch. Previous totals are retained.".into())
    }
}
fn workos_cookie(token: &str) -> String {
    // CursorUsageAPI.swift::workosSessionCookie: local accessToken becomes sub::JWT.
    if token.contains("::") {
        return token.into();
    }
    let subject = token
        .split('.')
        .nth(1)
        .and_then(|s| {
            base64::engine::general_purpose::URL_SAFE_NO_PAD
                .decode(s.trim_end_matches('='))
                .ok()
        })
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|value| value["sub"].as_str().map(str::to_owned));
    subject
        .map(|sub| format!("{sub}::{token}"))
        .unwrap_or_else(|| token.into())
}
impl Provider for Cursor {
    fn roots(&self) -> &[PathBuf] {
        &self.roots
    }
    fn set_extra_roots(&mut self, roots: Vec<PathBuf>) {
        for root in roots {
            if !self.roots.contains(&root) {
                self.roots.push(root.clone());
            }
            let database = root.join("state.vscdb");
            if !self.databases.contains(&database) {
                self.databases.push(database);
            }
        }
    }
    fn is_installed(&self) -> bool {
        self.databases.iter().any(|p| p.is_file())
    }
    fn update_files(&mut self, paths: Option<&[PathBuf]>, now: DateTime<Utc>) {
        for path in &self.databases {
            if paths.is_some_and(|paths| {
                !paths.iter().any(|changed| {
                    changed == path
                        || changed.parent() == path.parent()
                        || path.starts_with(changed)
                })
            }) {
                continue;
            }
            match self
                .caches
                .entry(path.clone())
                .or_default()
                .update(path, now, paths.is_none())
            {
                Ok(_) => {
                    self.errors.remove(path);
                    self.local_fetched =
                        self.local_fetched.max(self.caches[path].source_updated_at);
                }
                Err(error) => {
                    self.errors.insert(path.clone(), error);
                }
            }
        }
    }
    fn scan_today(&mut self, now: DateTime<Utc>, pricing: &Pricing) -> ProviderSnapshot {
        for cache in self.caches.values_mut() {
            cache.prune(now);
        }
        let settings = read_settings(&self.config_dir);
        let enabled = settings.as_ref().is_ok_and(|s| s.enabled);
        if !enabled {
            self.api_entries = None;
            self.api_fetched = None;
            self.limits = None;
            self.last_credential.clear();
        }
        let dashboard = enabled
            && self
                .api_fetched
                .is_some_and(|at| at <= now && now - at < Duration::hours(6));
        let entries = if dashboard {
            self.api_entries.clone().unwrap_or_default()
        } else {
            let mut local = HashMap::new();
            for entry in self.caches.values().flat_map(DatabaseCache::entries) {
                crate::usage::keep_max(&mut local, entry.clone());
            }
            local.into_values().collect()
        };
        let mut snapshot = summarize(entries, pricing, now);
        snapshot.id = "cursor".into();
        snapshot.name = "Cursor".into();
        snapshot.subtitle = if dashboard {
            "Dashboard"
        } else {
            "Local database"
        }
        .into();
        snapshot.installed = self.is_installed() || dashboard;
        snapshot.source = if dashboard {
            "Dashboard"
        } else {
            "Local database"
        }
        .into();
        snapshot.source_updated_at = if dashboard {
            self.api_fetched
        } else {
            self.local_fetched
        };
        snapshot.files = self.databases.iter().filter(|p| p.is_file()).count();
        if dashboard {
            if self.api_history_failed
                || self
                    .api_fetched
                    .is_some_and(|at| now - at > Duration::minutes(15))
            {
                snapshot.mark_incomplete();
            }
        } else if !snapshot.installed || !self.errors.is_empty() {
            snapshot.mark_incomplete();
        } else {
            for day in &mut snapshot.history {
                if self.caches.values().any(|c| c.incomplete_day(day.day)) {
                    day.mark_incomplete();
                }
            }
            if snapshot
                .history
                .last()
                .is_some_and(|day| !day.tokens_complete)
            {
                snapshot.tokens_complete = false;
                snapshot.cost = None;
            }
        }
        snapshot.limits = self.limits.clone();
        snapshot.limits_message = if !enabled {
            Some(
                "Enable Cursor dashboard usage in Settings > Cursor to read monthly plan limits."
                    .into(),
            )
        } else {
            self.message.clone().or_else(|| {
                (self.api_fetched.is_none() && self.limits.is_none())
                    .then(|| "Checking Cursor dashboard usage and monthly limits.".into())
            })
        };
        if !snapshot.installed {
            snapshot
                .messages
                .push("Cursor database not found. Start Cursor to create local history.".into());
        }
        snapshot.messages.extend(self.errors.values().cloned());
        if let Err(error) = settings {
            snapshot.messages.push(error);
        }
        if !dashboard && self.caches.values().any(|c| c.incomplete(now)) {
            snapshot.messages.push("Cursor's local records contain zero or unavailable token counters. These are not evidence of zero usage; connect the dashboard for a complete total.".into());
        }
        let malformed: usize = self.caches.values().map(DatabaseCache::malformed).sum();
        if !dashboard && malformed > 0 {
            snapshot.messages.push(format!(
                "{malformed} Cursor records could not be read; local totals may be incomplete."
            ));
        }
        if dashboard {
            snapshot.messages.push("Dashboard token history replaces local bubble totals. Cache tokens are counted once.".into());
            if let Some(at) = self
                .api_fetched
                .filter(|at| now - *at > Duration::minutes(15))
            {
                snapshot.tokens_complete = false;
                snapshot.cost = None;
                snapshot.messages.push(format!(
                    "Last dashboard history is from {}. Totals may be incomplete while offline.",
                    at.with_timezone(&Local).format("%H:%M")
                ));
            }
        }
        if snapshot.cost.is_none() && snapshot.total > 0 {
            snapshot.messages.push("Some model rates or cache details are unavailable; their estimated cost is unpriced.".into());
        }
        snapshot
    }
    fn refresh_limits(&mut self) {
        let stamp = fingerprint(&self.config_dir.join("cursor-settings.bin"));
        if self.settings_fingerprint != stamp {
            self.settings_fingerprint = stamp;
            self.next_request = Instant::now();
        }
        if Instant::now() < self.next_request {
            return;
        }
        match self.official_limits() {
            Ok(limits) => {
                self.limits = limits;
            }
            Err(error) => {
                self.message = Some(error);
            }
        }
    }
    fn official_limits(&mut self) -> Result<Option<Limits>, String> {
        self.api_history_failed = true;
        let settings = read_settings(&self.config_dir)?;
        if !settings.enabled {
            self.message = Some("Enable Cursor dashboard usage in Settings > Cursor.".into());
            return Ok(None);
        }
        self.next_request = Instant::now() + Wait::from_secs(60);
        let token = self.credential(&settings)?;
        let cookie = normalize_cookie(&workos_cookie(&token))?;
        if self.last_credential != cookie {
            self.api_entries = None;
            self.api_fetched = None;
            self.limits = None;
            self.last_credential = cookie.clone();
        }
        let now = Utc::now();
        // History and limits fail independently: an unsupported event must not hide a valid allowance.
        let history_error = match self.fetch_dashboard(&cookie, now) {
            Ok(entries) => {
                self.api_entries = Some(entries);
                self.api_fetched = Some(Utc::now());
                self.api_history_failed = false;
                None
            }
            Err(error) => Some(error),
        };
        if !read_settings(&self.config_dir)?.enabled {
            return Err("Cursor dashboard connection was disabled.".into());
        }
        // GetCurrentPeriodUsage is the DashboardService RPC the Cursor client uses.
        let bearer = token.split_once("::").map(|(_, jwt)| jwt).unwrap_or(&token);
        let request = self
            .client
            .as_ref()
            .map_err(|_| "Cannot initialize secure Cursor requests.")?
            .post(LIMITS_URL)
            .bearer_auth(bearer)
            .header("Connect-Protocol-Version", "1")
            .json(&serde_json::json!({}));
        let limits = parse_monthly_limits(&self.response(request)?, Utc::now())?;
        self.message = history_error.or_else(|| {
            limits
                .is_none()
                .then(|| "Cursor did not expose a monthly allowance for this account.".into())
        });
        Ok(limits)
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn successful_dashboard_stops_checking_and_failed_refresh_invalidates_coverage() {
        let dir = tempfile::tempdir().unwrap();
        save_settings(dir.path(), true, None, false).unwrap();
        let now = Utc::now();
        let mut provider = Cursor::with_paths(vec![], dir.path().to_path_buf());
        provider.api_entries = Some(vec![]);
        provider.api_fetched = Some(now);
        provider.limits = Some(Limits {
            session: None,
            weekly: None,
            scoped: vec![],
            fetched_at: now,
        });
        let pricing = Pricing::parse(include_str!("../../../pricing.json")).unwrap();
        let snapshot = provider.scan_today(now, &pricing);
        assert!(snapshot.limits_message.is_none());
        assert!(snapshot.tokens_complete);
        assert_eq!(snapshot.source_updated_at, Some(now));

        provider.api_history_failed = true;
        provider.message = Some("Cursor history exceeds the supported fetch.".into());
        let snapshot = provider.scan_today(now, &pricing);
        assert!(!snapshot.tokens_complete);
        assert!(snapshot
            .history
            .iter()
            .all(|day| !day.tokens_complete && day.cost.is_none()));
        assert!(snapshot.limits_message.unwrap().contains("exceeds"));
        assert_eq!(snapshot.source_updated_at, Some(now));
    }
}
