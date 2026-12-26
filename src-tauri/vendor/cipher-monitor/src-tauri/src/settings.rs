use crate::usage::Limits;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Settings {
    pub notifications: bool,
    pub warning: u8,
    pub critical: u8,
    pub launch_at_login: bool,
    pub start_minimized: bool,
    pub providers: Vec<String>,
    pub extra_roots: BTreeMap<String, Vec<PathBuf>>,
    pub refresh_minutes: u8,
    pub tray_style: String,
    pub avatar_size: u32,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            notifications: true,
            warning: 75,
            critical: 90,
            launch_at_login: false,
            start_minimized: false,
            providers: ["claude", "chatgpt", "cursor"].map(String::from).to_vec(),
            extra_roots: BTreeMap::new(),
            refresh_minutes: 5,
            tray_style: "tokens".into(),
            avatar_size: 100,
        }
    }
}
impl Settings {
    pub fn validate(&self) -> Result<(), String> {
        if self.warning == 0 || self.warning >= self.critical || self.critical > 100 {
            return Err("Thresholds must satisfy 1 <= warning < critical <= 100.".into());
        }
        let known = |id: &str| ["claude", "chatgpt", "cursor"].contains(&id);
        if self.providers.is_empty()
            || self.providers.len() > 3
            || self.providers.iter().any(|p| !known(p))
            || self
                .providers
                .iter()
                .collect::<std::collections::HashSet<_>>()
                .len()
                != self.providers.len()
        {
            return Err("Choose at least one supported provider.".into());
        }
        if !(1..=15).contains(&self.refresh_minutes)
            || ![50, 75, 100].contains(&self.avatar_size)
            || !["tokens", "limits", "icon"].contains(&self.tray_style.as_str())
        {
            return Err("Choose a valid refresh interval, avatar size and tray style.".into());
        }
        if self.extra_roots.len() > 3
            || self.extra_roots.iter().any(|(id, roots)| {
                !known(id)
                    || roots.len() > 8
                    || roots
                        .iter()
                        .any(|p| !p.is_absolute() || p.as_os_str().len() > 1024)
            })
        {
            return Err("Scan folders must be absolute directories (up to 8 per provider).".into());
        }
        Ok(())
    }
    pub fn validate_new_roots(&self, previous: &Self) -> Result<(), String> {
        self.validate()?;
        for (id, roots) in &self.extra_roots {
            for root in roots {
                if !previous
                    .extra_roots
                    .get(id)
                    .is_some_and(|old| old.contains(root))
                    && !root.is_dir()
                {
                    return Err("New scan folders must be existing directories.".into());
                }
            }
        }
        Ok(())
    }
    pub fn load(path: &Path) -> Result<Self, String> {
        match fs::read(path) {
            Ok(bytes) => {
                let value: Self = serde_json::from_slice(&bytes).map_err(|_| "Settings could not be read; defaults are active. Save settings to repair the file.")?;
                // Folders may be temporarily unavailable at startup; retain them for the watcher.
                value.validate()?;
                Ok(value)
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(_) => Err("Settings file is unreadable. Check its permissions.".into()),
        }
    }
    pub fn save(&self, path: &Path) -> Result<(), String> {
        self.validate()?;
        write_json(path, self)
    }
}
pub fn write_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|_| "Cannot encode settings.")?;
    let temp = path.with_extension("tmp");
    let mut file =
        fs::File::create(&temp).map_err(|_| "Cannot write settings. Check folder permissions.")?;
    file.write_all(&bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| "Settings write failed; previous settings retained.")?;
    drop(file);
    fs::rename(&temp, path)
        .map_err(|_| "Cannot replace settings; previous settings retained.".into())
}
#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Alerts {
    marks: Vec<AlertMark>,
    #[serde(skip)]
    retry: Option<(DateTime<Utc>, String)>,
    #[serde(skip)]
    dirty: bool,
    #[serde(skip)]
    persist_retry: Option<(DateTime<Utc>, String)>,
}
#[derive(Clone, Serialize, Deserialize)]
struct AlertMark {
    provider: String,
    label: String,
    reset: DateTime<Utc>,
    level: u8,
}
impl Alerts {
    pub fn check(
        &mut self,
        provider: &str,
        limits: &Limits,
        settings: &Settings,
        now: DateTime<Utc>,
        mut notify: impl FnMut(String) -> Result<(), String>,
    ) -> Result<(), String> {
        let previous_len = self.marks.len();
        self.marks.retain(|m| m.reset > now);
        self.dirty |= self.marks.len() != previous_len;
        if !settings.notifications || !settings.providers.iter().any(|p| p == provider) {
            return Ok(());
        }
        for window in limits.current_windows(now) {
            let Some(reset) = window.resets_at else {
                continue;
            };
            let level = if window.percent >= settings.critical as f64 {
                2
            } else if window.percent >= settings.warning as f64 {
                1
            } else {
                0
            };
            if level == 0 {
                continue;
            }
            let old = self
                .marks
                .iter_mut()
                .find(|m| m.provider == provider && m.label == window.label && m.reset == reset);
            if old.as_ref().is_some_and(|m| m.level >= level) {
                continue;
            }
            if let Some((at, error)) = &self.retry {
                if now < *at {
                    return Err(error.clone());
                }
            }
            let message = format!(
                "{}: {:.0}% used. Resets {}.",
                window.label,
                window.percent,
                reset.with_timezone(&chrono::Local).format("%b %d %H:%M")
            );
            if let Err(error) = notify(message) {
                self.retry = Some((now + chrono::Duration::seconds(60), error.clone()));
                return Err(error);
            }
            self.retry = None;
            if let Some(old) = old {
                old.level = level;
            } else {
                self.marks.push(AlertMark {
                    provider: provider.into(),
                    label: window.label.clone(),
                    reset,
                    level,
                });
            }
            self.dirty = true;
        }
        Ok(())
    }
    pub fn persist(&mut self, path: &Path, now: DateTime<Utc>) -> Result<(), String> {
        if self.dirty {
            if let Some((at, error)) = &self.persist_retry {
                if now < *at {
                    return Err(error.clone());
                }
            }
            if let Err(error) = write_json(path, self) {
                self.persist_retry = Some((now + chrono::Duration::seconds(60), error.clone()));
                return Err(error);
            }
            self.persist_retry = None;
            self.dirty = false;
        }
        Ok(())
    }
}
