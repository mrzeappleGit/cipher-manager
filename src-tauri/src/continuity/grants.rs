//! A grant is created only by native confirmation in the main desktop window.
//! No IPC caller supplies a device, revision, run balance or execution request.
use super::{
    checkpoint,
    policy::Policy,
    sources::{digest, Agenda, SOURCES},
    store::Store,
    Error, Result,
};
use chrono::{Local, TimeZone, Timelike};
use rusqlite::{params, Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, path::Path};

// The binding must survive a restart but not copying the entire database.
// Missing machine identity disables grants without blocking private recall.
pub(super) fn device(root: &Path) -> Option<String> {
    #[cfg(test)]
    let machine = "synthetic".to_string();
    #[cfg(all(windows, not(test)))]
    let machine: String = winreg::RegKey::predef(winreg::enums::HKEY_LOCAL_MACHINE)
        .open_subkey(r"SOFTWARE\Microsoft\Cryptography")
        .ok()?
        .get_value("MachineGuid")
        .ok()?;
    #[cfg(all(not(windows), not(test)))]
    let machine = String::new();
    if machine.trim().is_empty() {
        return None;
    }
    Some(digest(&format!("{}\0{}", machine, root.to_str()?)))
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Operation {
    Handoff,
    MeetingBrief,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Trigger {
    Daily { minute: u16 },
    Meeting { occurrence: String, at: i64 },
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct GrantScope {
    pub(super) project_id: String,
    pub(super) operation: Operation,
    pub(super) sources: BTreeSet<String>,
    pub(super) folder_id: String,
    pub(super) trigger: Trigger,
    pub(super) run_limit: u32,
    pub(super) expires_at: i64,
}

#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Grant {
    pub(super) id: String,
    pub(super) revision: u64,
    pub(super) scope: GrantScope,
    pub(super) created_at: i64,
    pub(super) remaining: u32,
}

#[derive(Clone)]
pub(super) struct DraftRequest {
    pub(super) grant: Grant,
    pub(super) occurrence: String,
}

pub(super) struct Permit {
    pub(super) generation: u64,
    pub(super) policy_revision: u64,
}

#[derive(Serialize)]
pub(super) struct Meeting {
    #[serde(skip)]
    pub(super) origin: String,
    pub(super) occurrence: String,
    pub(super) at: i64,
    pub(super) title: String,
    pub(super) who: String,
}

// Deck has no provider UID. Bind exactly one matching occurrence and fail
// closed on ambiguous duplicates, changes to the invitation, or stale data.
pub(super) fn meetings(agenda: &Agenda, now: i64) -> Vec<Meeting> {
    let mut seen = BTreeSet::new();
    let mut ambiguous = BTreeSet::new();
    let mut items = Vec::new();
    for item in &agenda.items {
        if item.source != "calendar"
            || item.at <= now
            || !(0..=600_000).contains(&now.saturating_sub(item.fetched_at))
        {
            continue;
        }
        let Ok(identity) =
            serde_json::to_string(&(&item.id, item.at, item.end_at, &item.title, &item.who))
        else {
            continue;
        };
        let occurrence = digest(&identity);
        if !seen.insert(occurrence.clone()) {
            ambiguous.insert(occurrence);
            continue;
        }
        items.push(Meeting {
            origin: format!("calendar/{}", item.id),
            occurrence,
            at: item.at,
            title: item.title.clone(),
            who: item.who.clone(),
        });
    }
    items.retain(|m| !ambiguous.contains(&m.occurrence));
    items
}

fn acting() -> Result<()> {
    crate::commands::require_acting_mode().map_err(|_| Error::InvalidControl)
}

impl GrantScope {
    fn validate(&self, db: &Connection, policy: &Policy, now: i64) -> Result<()> {
        acting()?;
        let calendar = self.sources.contains("calendar");
        let valid = match (&self.operation, &self.trigger) {
            (Operation::Handoff, Trigger::Daily { minute }) => *minute < 1440 && !calendar,
            (Operation::MeetingBrief, Trigger::Meeting { at, occurrence }) => {
                calendar
                    && self.run_limit == 1
                    && occurrence.len() == 64
                    && at.saturating_sub(900_000) < self.expires_at
            }
            _ => false,
        };
        let allowed = checkpoint::project_sources(db, &self.project_id)?;
        if !valid
            || self.project_id.chars().any(char::is_control)
            || self.folder_id != "private-review"
            || self.run_limit == 0
            || now >= self.expires_at
            || self.sources.len() <= usize::from(calendar)
            || self.sources.iter().any(|s| {
                !SOURCES.contains(&s.as_str())
                    || !policy.enabled(s)
                    || (s != "calendar" && !allowed.contains(s))
            })
        {
            return Err(Error::InvalidControl);
        }
        let mut current = db.prepare(
            "SELECT 1 FROM statuses JOIN cursors USING(source)
             WHERE source=? AND status='fresh' AND cursor BETWEEN ? AND ?",
        )?;
        for source in &self.sources {
            if !current.exists(params![source, now.saturating_sub(600_000), now])? {
                return Err(Error::Conflict);
            }
        }
        Ok(())
    }

    pub(super) fn confirmation(
        &self,
        db: &Connection,
        agenda: &Agenda,
        generation: u64,
        now: i64,
    ) -> Result<String> {
        let policy = Policy::read(db, now)?;
        if policy.generation != generation {
            return Err(Error::Conflict);
        }
        self.validate(db, &policy, now)?;
        let when = match &self.trigger {
            Trigger::Daily { minute } => format!(
                "Handoff daily at {:02}:{:02} local time",
                minute / 60,
                minute % 60
            ),
            Trigger::Meeting { occurrence, at } => {
                if at.saturating_sub(900_000) <= now {
                    return Err(Error::InvalidControl);
                }
                let m = meetings(agenda, now)
                    .into_iter()
                    .find(|m| &m.occurrence == occurrence && m.at == *at)
                    .ok_or(Error::Conflict)?;
                let title = m
                    .title
                    .chars()
                    .filter(|c| !c.is_control())
                    .take(100)
                    .collect::<String>();
                format!("Meeting brief 15 minutes before {} ({title})", local(*at)?)
            }
        };
        let sources = self.sources.iter().cloned().collect::<Vec<_>>().join(", ");
        Ok(format!(
            "Allow unattended drafts on this device?\nProject ID: {}\nRead: {sources}\n\
             Create in private review only. No sending.\nTotal runs: {}\nExpires: {}\n{when}",
            self.project_id,
            self.run_limit,
            local(self.expires_at)?
        ))
    }
}

fn local(at: i64) -> Result<chrono::DateTime<Local>> {
    Local
        .timestamp_millis_opt(at)
        .single()
        .ok_or(Error::InvalidControl)
}

impl Grant {
    pub(super) fn eligible(&self, occurrence: &str, now: i64) -> bool {
        let valid_time =
            |at: i64| self.created_at < at && (0..=90_000).contains(&now.saturating_sub(at));
        match &self.scope.trigger {
            Trigger::Meeting {
                occurrence: key,
                at,
            } => key == occurrence && valid_time(at.saturating_sub(900_000)),
            Trigger::Daily { minute } => {
                // Check actual local instants across midnight and DST. A repeated
                // hour still has just one request key (the local date).
                let minute_start = now.saturating_sub(now.rem_euclid(60_000));
                [minute_start, minute_start.saturating_sub(60_000)]
                    .into_iter()
                    .any(|at| {
                        valid_time(at)
                            && local(at).is_ok_and(|d| {
                                d.date_naive().to_string() == occurrence
                                    && d.hour() * 60 + d.minute() == u32::from(*minute)
                            })
                    })
            }
        }
    }
}

fn records(db: &Connection, device: &str, id: Option<&str>) -> Result<Vec<Grant>> {
    let mut query = db.prepare(
        "SELECT id,revision,scope,created_at,remaining FROM grants
        WHERE device=?1 AND (?2 IS NULL OR id=?2) ORDER BY revision DESC",
    )?;
    let mut rows = query.query(params![device, id])?;
    let mut grants = Vec::new();
    while let Some(row) = rows.next()? {
        grants.push(Grant {
            id: row.get(0)?,
            revision: row.get(1)?,
            scope: serde_json::from_str(&row.get::<_, String>(2)?)?,
            created_at: row.get(3)?,
            remaining: row.get(4)?,
        });
    }
    Ok(grants)
}

// At commit a *verified* pending receipt owns the already debited run.
// The caller must verify that receipt inside the same transaction.
pub(super) fn authorize(
    db: &Connection,
    device: &str,
    grant: &Grant,
    request: &DraftRequest,
    now: i64,
    reserved: bool,
) -> Result<Permit> {
    let policy = Policy::read(db, now)?;
    let mut saved = records(db, device, Some(&grant.id))?
        .pop()
        .ok_or(Error::Conflict)?;
    saved.remaining = saved
        .remaining
        .checked_add(u32::from(reserved))
        .ok_or(Error::Conflict)?;
    if &saved != grant
        || &request.grant != grant
        || saved.remaining == 0
        || saved.remaining > saved.scope.run_limit
        || !saved.eligible(&request.occurrence, now)
    {
        return Err(Error::Conflict);
    }
    saved.scope.validate(db, &policy, now)?;
    Ok(Permit {
        generation: policy.generation,
        policy_revision: policy.revision,
    })
}

impl Store {
    pub(super) fn grants(&self) -> Result<Vec<Grant>> {
        match &self.device {
            Some(device) => records(&self.db, device, None),
            None => Ok(Vec::new()),
        }
    }

    #[cfg(test)]
    pub(super) fn authorize(
        &self,
        grant: &Grant,
        request: &DraftRequest,
        now: i64,
    ) -> Result<Permit> {
        authorize(
            &self.db,
            self.device.as_deref().ok_or(Error::Unavailable)?,
            grant,
            request,
            now,
            false,
        )
    }

    pub(super) fn enable_grant(
        &mut self,
        scope: GrantScope,
        generation: u64,
        agenda: &Agenda,
        now: i64,
    ) -> Result<Grant> {
        let device = self.device.as_deref().ok_or(Error::Unavailable)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        scope.confirmation(&tx, agenda, generation, now)?;
        // Revoke first to change a daily permission or relink an occurrence.
        if records(&tx, device, None)?
            .iter()
            .any(|g| match (&g.scope.trigger, &scope.trigger) {
                (Trigger::Daily { .. }, Trigger::Daily { .. }) => {
                    g.scope.project_id == scope.project_id
                }
                (
                    Trigger::Meeting {
                        occurrence: left, ..
                    },
                    Trigger::Meeting {
                        occurrence: right, ..
                    },
                ) => left == right,
                _ => false,
            })
        {
            return Err(Error::Conflict);
        }
        let revision = tx.query_row(
            "UPDATE meta SET generation=generation+1 RETURNING generation",
            [],
            |r| r.get(0),
        )?;
        let id = tx.query_row(
            "INSERT INTO grants VALUES(lower(hex(randomblob(16))),?,?,?,?,?) RETURNING id",
            params![
                device,
                revision,
                now,
                scope.run_limit,
                serde_json::to_string(&scope)?
            ],
            |r| r.get(0),
        )?;
        tx.commit()?;
        Ok(Grant {
            id,
            revision,
            created_at: now,
            remaining: scope.run_limit,
            scope,
        })
    }

    pub(super) fn revoke(&mut self, id: &str) -> Result<u64> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if tx.execute(
            "DELETE FROM grants WHERE id=? AND device=?",
            params![id, self.device],
        )? != 1
        {
            return Err(Error::Conflict);
        }
        super::drafts::cancel(&tx, Some(id), "revoked")?;
        let generation = tx.query_row(
            "UPDATE meta SET generation=generation+1 RETURNING generation",
            [],
            |r| r.get(0),
        )?;
        tx.commit()?;
        Ok(generation)
    }
}
#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::{
        commands::{state_env_lock, TestProfile},
        continuity::{sources::AgendaItem, Batch, Change, Control, Event},
    };
    use chrono::{Local, TimeZone, Timelike};
    pub(in crate::continuity) const NOW: i64 = 1_800_000_000_000;

    pub(in crate::continuity) fn setup() -> (tempfile::TempDir, Store, GrantScope) {
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::open(root.path()).unwrap();
        for name in ["codex", "calendar", "missions"] {
            let generation = store.policy(NOW).unwrap().generation;
            store
                .apply_control(
                    Control {
                        generation,
                        change: Change::Source {
                            source: name.into(),
                            enabled: true,
                            import_days: None,
                        },
                    },
                    NOW - 120_000,
                )
                .unwrap();
        }
        store
            .commit_batch(Batch {
                expected_policy_revision: store.policy(NOW).unwrap().revision,
                collected_at: NOW - 60_000,
                events: vec![Event {
                    source: "codex".into(),
                    native_id: "session".into(),
                    revision: "v1".into(),
                    at: NOW - 90_000,
                    origins: ["codex/session".into()].into(),
                    project_hints: vec!["studio".into()],
                    kind: "user".into(),
                    local_ref: "/sessions/synthetic".into(),
                    evidence: "Next: Check the timeline".into(),
                    indivisible: false,
                }],
                statuses: ["codex", "calendar"]
                    .map(|s| (s.into(), "fresh".into()))
                    .into(),
                cursors: ["codex", "calendar"]
                    .map(|s| (s.into(), NOW - 60_000))
                    .into(),
                ..Default::default()
            })
            .unwrap();
        let local = Local.timestamp_millis_opt(NOW).unwrap();
        let scope = GrantScope {
            project_id: "studio".into(),
            operation: Operation::Handoff,
            sources: ["codex".into()].into(),
            folder_id: "private-review".into(),
            trigger: Trigger::Daily {
                minute: (local.hour() * 60 + local.minute()) as u16,
            },
            run_limit: 1,
            expires_at: NOW + 60_000,
        };
        (root, store, scope)
    }

    fn enable(store: &mut Store, scope: GrantScope) -> Result<Grant> {
        store.enable_grant(
            scope,
            store.policy(NOW)?.generation,
            &Agenda::default(),
            NOW - 60_000,
        )
    }

    #[test]
    fn invalid_scope() {
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _profile = TestProfile::new("synthetic-grant", true);
        let (root, mut store, scope) = setup();
        let grant = enable(&mut store, scope.clone()).unwrap();
        let occurrence = Local
            .timestamp_millis_opt(NOW)
            .unwrap()
            .date_naive()
            .to_string();
        let request = DraftRequest {
            grant: grant.clone(),
            occurrence,
        };
        let permit = store.authorize(&grant, &request, NOW).unwrap();
        assert_eq!(permit.generation, grant.revision);
        assert_eq!(permit.policy_revision, store.policy(NOW).unwrap().revision);
        let mut forged = request.clone();
        forged.grant.scope.project_id = "other".into();
        let cross_project = store.authorize(&forged.grant, &forged, NOW);
        assert!(cross_project.is_err());
        let copy = tempfile::tempdir().unwrap();
        std::fs::copy(
            root.path().join("continuity.sqlite3"),
            copy.path().join("continuity.sqlite3"),
        )
        .unwrap();
        let other_device = Store::open(copy.path())
            .unwrap()
            .authorize(&grant, &request, NOW);
        assert!(other_device.is_err());
        let expired = store.authorize(&grant, &request, scope.expires_at);
        assert!(expired.is_err());
        let mut wrong = request.clone();
        wrong.occurrence = "another-day".into();
        assert!(store.authorize(&grant, &wrong, NOW).is_err());
        assert!(enable(
            &mut store,
            GrantScope {
                sources: ["missions".into()].into(),
                ..scope.clone()
            }
        )
        .is_err());
        assert!(enable(
            &mut store,
            GrantScope {
                folder_id: "../shared".into(),
                ..scope.clone()
            }
        )
        .is_err());
        drop(store);
        let mut store = Store::open(root.path()).unwrap();
        assert!(store.authorize(&grant, &request, NOW).is_ok());
        assert!(enable(&mut store, scope.clone()).is_err());
        store.revoke(&grant.id).unwrap();
        let replacement = enable(&mut store, scope).unwrap();
        assert!(replacement.revision > grant.revision);
        assert!(store.authorize(&grant, &request, NOW).is_err());
    }

    #[test]
    fn denied_by_default() {
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _profile = TestProfile::new("synthetic-grant", true);
        let (_root, mut store, scope) = setup();
        assert!(store.grants().unwrap().is_empty());
        let zero_budget = enable(
            &mut store,
            GrantScope {
                run_limit: 0,
                ..scope.clone()
            },
        );
        assert!(zero_budget.is_err());
        let unknown_operation = serde_json::from_str::<Operation>(r#""publish""#);
        assert!(unknown_operation.is_err());
        let grant = enable(&mut store, scope.clone()).unwrap();
        let _off = TestProfile::new("synthetic-disabled", false);
        let acting_off = enable(&mut store, scope);
        assert!(acting_off.is_err());
        assert!(store
            .authorize(
                &grant,
                &DraftRequest {
                    grant: grant.clone(),
                    occurrence: Local
                        .timestamp_millis_opt(NOW)
                        .unwrap()
                        .date_naive()
                        .to_string()
                },
                NOW
            )
            .is_err());
        store.revoke(&grant.id).unwrap();
        assert!(store.grants().unwrap().is_empty());
        assert!(enable(&mut store, grant.scope).is_err());
    }

    #[test]
    fn stale_and_forgotten() {
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _profile = TestProfile::new("synthetic-grant", true);
        let (_root, mut store, scope) = setup();
        assert!(enable(
            &mut store,
            GrantScope {
                project_id: "unknown".into(),
                ..scope.clone()
            }
        )
        .is_err());
        assert!(enable(
            &mut store,
            GrantScope {
                sources: ["missions".into()].into(),
                ..scope.clone()
            }
        )
        .is_err());
        let grant = enable(&mut store, scope).unwrap();
        store
            .db
            .execute(
                "UPDATE statuses SET status='disconnected' WHERE source='codex'",
                [],
            )
            .unwrap();
        let request = DraftRequest {
            grant: grant.clone(),
            occurrence: local(NOW).unwrap().date_naive().to_string(),
        };
        assert!(store.authorize(&grant, &request, NOW).is_err());
        store
            .apply_control(
                Control {
                    generation: grant.revision,
                    change: Change::Forget {
                        scope: crate::continuity::Scope::Project {
                            id: "studio".into(),
                        },
                    },
                },
                NOW,
            )
            .unwrap();
        assert!(store.grants().unwrap().is_empty());
    }

    #[test]
    fn explicit_meeting_link() {
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _profile = TestProfile::new("synthetic-grant", true);
        let (_root, mut store, mut scope) = setup();
        let at = NOW + 900_000;
        let mut agenda = Agenda {
            items: vec![AgendaItem {
                source: "calendar".into(),
                id: "fixture".into(),
                title: "Review".into(),
                who: "2 attendees".into(),
                at,
                end_at: Some(at + 60_000),
                duration_minutes: None,
                fetched_at: NOW - 60_000,
            }],
        };
        let occurrence = meetings(&agenda, NOW)[0].occurrence.clone();
        scope.operation = Operation::MeetingBrief;
        scope.trigger = Trigger::Meeting {
            occurrence: occurrence.clone(),
            at,
        };
        scope.sources.insert("calendar".into());
        assert!(enable(&mut store, scope.clone()).is_err());
        let generation = store.policy(NOW).unwrap().generation;
        let grant = store
            .enable_grant(scope, generation, &agenda, NOW - 60_000)
            .unwrap();
        assert!(store
            .authorize(
                &grant,
                &DraftRequest {
                    grant: grant.clone(),
                    occurrence
                },
                NOW
            )
            .is_ok());
        agenda.items.push(agenda.items[0].clone());
        assert!(meetings(&agenda, NOW).is_empty());
    }
}
