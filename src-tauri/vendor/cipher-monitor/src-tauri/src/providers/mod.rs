pub mod claude;

use crate::usage::{Limits, Pricing, ProviderSnapshot};
use chrono::{DateTime, Utc};
use std::path::PathBuf;

pub trait Provider: Send {
    fn scan_today(&mut self, now: DateTime<Utc>, pricing: &Pricing) -> ProviderSnapshot;
    fn refresh_limits(&mut self);
    fn official_limits(&mut self) -> Result<Option<Limits>, String>;
    fn is_installed(&self) -> bool;
    fn roots(&self) -> &[PathBuf];
    fn set_extra_roots(&mut self, roots: Vec<PathBuf>);
    fn update_files(&mut self, paths: Option<&[PathBuf]>, now: DateTime<Utc>);
}

pub mod codex;

pub fn installed_providers(home: PathBuf) -> Vec<Box<dyn Provider>> {
    vec![
        Box::new(claude::Claude::new(home.clone())),
        Box::new(codex::Codex::new(home.clone())),
        Box::new(cursor::Cursor::new(home)),
    ]
}

pub mod cursor;
