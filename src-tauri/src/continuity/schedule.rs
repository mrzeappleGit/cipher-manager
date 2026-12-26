//! Only the desktop timer advances this clock. A restart observes missed
//! occurrences but cannot turn them into new work, even within 90 seconds.
use super::{
    drafts::{self, Receipt},
    grants::{DraftRequest, Grant, Trigger},
    store::Store,
    Error, Result,
};
use chrono::{Local, TimeZone};
use rusqlite::{params, OptionalExtension};

const MAX_TICK_MS: i64 = 90_000;

struct Occurrence {
    at: i64,
    skipped: bool,
    request: DraftRequest,
}

fn occurrences(now: i64, last: i64, grants: &[Grant]) -> Vec<Occurrence> {
    let mut result = Vec::new();
    for grant in grants {
        let start = last.max(grant.created_at);
        let end = now.min(grant.scope.expires_at.saturating_sub(1));
        if grant.remaining == 0 || end <= start {
            continue;
        }
        let mut add = |at, occurrence, skipped| {
            if start < at && at <= end {
                result.push(Occurrence {
                    at,
                    skipped,
                    request: DraftRequest {
                        grant: grant.clone(),
                        occurrence,
                    },
                });
            }
        };
        match &grant.scope.trigger {
            Trigger::Meeting { occurrence, at } => {
                add(at.saturating_sub(900_000), occurrence.clone(), false)
            }
            Trigger::Daily { minute } => {
                let date = |at| {
                    Local
                        .timestamp_millis_opt(at)
                        .single()
                        .map(|t| t.date_naive())
                };
                let (Some(first), Some(last)) = (date(start), date(end)) else {
                    continue;
                };
                for day in first.iter_days().take_while(|d| *d <= last) {
                    let Some(time) =
                        day.and_hms_opt(u32::from(minute / 60), u32::from(minute % 60), 0)
                    else {
                        continue;
                    };
                    // Always take the first instance of a repeated hour. In a
                    // spring gap, report at the first valid minute, never run.
                    for offset in 0..=1440 {
                        let Some(local) =
                            time.checked_add_signed(chrono::Duration::minutes(offset))
                        else {
                            break;
                        };
                        if let Some(t) = Local.from_local_datetime(&local).earliest() {
                            add(t.timestamp_millis(), day.to_string(), offset != 0);
                            break;
                        }
                    }
                }
            }
        }
    }
    result
}

pub(super) fn due(now: i64, last_tick: i64, grants: &[Grant]) -> Vec<DraftRequest> {
    if !(1..=MAX_TICK_MS).contains(&now.saturating_sub(last_tick)) {
        return vec![];
    }
    occurrences(now, last_tick, grants)
        .into_iter()
        .filter(|event| !event.skipped && now < event.request.grant.scope.expires_at)
        .map(|event| event.request)
        .collect()
}

#[derive(Default)]
pub(super) struct Clock {
    last: Option<i64>,
    retry: Option<(DraftRequest, i64, &'static str)>,
}

impl Clock {
    pub(super) fn failed(
        &mut self,
        store: &mut Store,
        request: DraftRequest,
        at: i64,
        reason: &'static str,
    ) -> Result<()> {
        self.retry = Some((request, at, reason));
        self.flush_failure(store)
    }

    fn flush_failure(&mut self, store: &mut Store) -> Result<()> {
        if let Some((request, at, reason)) = &self.retry {
            store.record_skip(request, *at, "failed", reason)?;
            self.retry = None;
        }
        Ok(())
    }

    pub(super) fn tick(&mut self, store: &mut Store, now: i64) -> Result<Vec<DraftRequest>> {
        // A failed write after a debit must be retried even for spent grants.
        self.flush_failure(store)?;
        let grants = store.grants()?;
        let restart = self.last.is_none();
        let last = match self.last {
            Some(at) => at,
            None => store
                .db
                .query_row(
                    "SELECT last_tick FROM schedule WHERE device=?",
                    [&store.device],
                    |r| r.get(0),
                )
                .optional()?
                .or_else(|| grants.iter().map(|g| g.created_at).min())
                .unwrap_or(now),
        };
        // A rollback creates a new observation interval. Receipt IDs still
        // protect previously processed occurrences on the repeated timeline.
        if now < last && store.device.is_some() {
            self.advance(store, now)?;
            return Ok(vec![]);
        }
        if now == last
            || !grants
                .iter()
                .any(|g| g.remaining > 0 && g.scope.expires_at > last)
        {
            self.last = Some(now);
            return Ok(vec![]);
        }
        let mut requests = vec![];
        if !restart {
            let mut existing = store.db.prepare("SELECT 1 FROM receipts WHERE id=?")?;
            for request in due(now, last, &grants) {
                if !existing.exists([drafts::request_id(&request)?])? {
                    requests.push(request);
                }
            }
        }
        for event in occurrences(now, last, &grants) {
            let reason = if restart {
                "restart"
            } else if now.saturating_sub(last) > MAX_TICK_MS {
                "gap"
            } else if event.skipped {
                "clock"
            } else if now >= event.request.grant.scope.expires_at {
                "expired"
            } else {
                continue;
            };
            store.record_skip(&event.request, event.at, "missed", reason)?;
        }
        // Delay advancing over due work until every occurrence has a receipt.
        // A crash before claim will then be reported on the next startup.
        if requests.is_empty() {
            self.advance(store, now)?;
        }
        Ok(requests)
    }

    pub(super) fn advance(&mut self, store: &Store, now: i64) -> Result<()> {
        store.db.execute(
            "INSERT INTO schedule VALUES(?,?) ON CONFLICT(device) DO UPDATE
             SET last_tick=excluded.last_tick",
            params![store.device, now],
        )?;
        self.last = Some(now);
        Ok(())
    }
}

impl Store {
    pub(super) fn record_skip(
        &mut self,
        request: &DraftRequest,
        at: i64,
        outcome: &str,
        reason: &str,
    ) -> Result<()> {
        let tx = self.db.transaction()?;
        if tx.execute(
            "INSERT INTO receipts(id,grant_id,at,outcome,reason) VALUES(?,?,?,?,?)
             ON CONFLICT(id) DO UPDATE SET outcome='uncertain', reason='interrupted'
             WHERE excluded.outcome='failed' AND receipts.outcome='pending'
               AND receipts.grant_id=excluded.grant_id",
            params![
                drafts::request_id(request)?,
                request.grant.id,
                at,
                outcome,
                reason
            ],
        )? != 0
        {
            tx.execute("UPDATE meta SET generation=generation+1", [])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub(super) fn away(&self) -> Result<Vec<Receipt>> {
        let mut query = self.db.prepare(
            "SELECT id,grant_id,at,outcome,reason FROM receipts
             WHERE outcome NOT IN ('removed','pending') AND dismissed=0
             ORDER BY at DESC,id LIMIT 50",
        )?;
        let receipts = query
            .query_map([], Receipt::row)?
            .collect::<rusqlite::Result<_>>()?;
        Ok(receipts)
    }

    pub(super) fn dismiss_receipt(&mut self, id: &str) -> Result<()> {
        let tx = self.db.transaction()?;
        if tx.execute(
            "UPDATE receipts SET dismissed=1 WHERE id=? AND outcome!='pending' AND dismissed=0",
            [id],
        )? != 1
        {
            return Err(Error::Conflict);
        }
        tx.execute("DELETE FROM drafts WHERE id=?", [id])?;
        tx.execute("UPDATE meta SET generation=generation+1", [])?;
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        commands::{state_env_lock, TestProfile},
        continuity::{
            drafts::tests::fixture,
            grants::tests::NOW,
            sources::{Agenda, AgendaItem},
        },
    };

    #[test]
    fn linked_occurrence_only() {
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _profile = TestProfile::new("synthetic-meeting", true);
        let agenda = Agenda {
            items: vec![AgendaItem {
                source: "calendar".into(),
                id: "scheduled".into(),
                title: "Review".into(),
                who: "2".into(),
                at: NOW + 900_000,
                end_at: None,
                duration_minutes: None,
                fetched_at: NOW - 60_000,
            }],
        };
        let (_root, store, req) = fixture(&agenda);
        let grants = store.grants().unwrap();
        assert!(due(NOW - 1, NOW - 30_000, &grants).is_empty());
        let requests = due(NOW, NOW - 30_000, &grants);
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].occurrence, req.occurrence);
        assert!(due(NOW + 30_000, NOW, &grants).is_empty());
    }

    #[test]
    fn new_grant_after_rollback() {
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _profile = TestProfile::new("synthetic-rollback", true);
        for restart in [false, true] {
            let (root, mut store, scope) = crate::continuity::grants::tests::setup();
            let mut clock = Clock::default();
            clock.advance(&store, NOW + 3_600_000).unwrap();
            clock.tick(&mut store, NOW - 3_600_000).unwrap();
            let grant = store
                .enable_grant(
                    scope,
                    store.policy(NOW).unwrap().generation,
                    &Agenda::default(),
                    NOW - 60_000,
                )
                .unwrap();
            clock.tick(&mut store, NOW - 30_000).unwrap();
            if restart {
                drop(store);
                store = Store::open(root.path()).unwrap();
                clock = Clock::default();
            }
            let due = clock.tick(&mut store, NOW).unwrap();
            if restart {
                assert!(due.is_empty());
                let receipts = store.away().unwrap();
                assert_eq!(receipts.len(), 1);
                assert_eq!(receipts[0].grant_id, grant.id);
                assert_eq!(receipts[0].outcome, "missed");
            } else {
                assert_eq!(due.len(), 1);
                assert_eq!(due[0].grant.id, grant.id);
            }
        }
    }

    #[test]
    fn clock_and_sleep() {
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _profile = TestProfile::new("synthetic-clock", true);
        let (_root, mut store, req) = fixture(&Agenda::default());
        let grants = store.grants().unwrap();
        assert_eq!(due(NOW, NOW - 30_000, &grants).len(), 1);
        assert!(due(NOW, NOW, &grants).is_empty());
        assert!(due(NOW - 30_000, NOW, &grants).is_empty());
        assert!(due(NOW + 40_000, NOW - 60_000, &grants).is_empty());
        let mut clock = Clock::default();
        assert!(clock.tick(&mut store, NOW - 60_000).unwrap().is_empty());
        let catchup_runs = clock.tick(&mut store, NOW + 40_000).unwrap().len();
        assert_eq!(catchup_runs, 0);
        assert!(clock.tick(&mut store, NOW - 10_000).unwrap().is_empty());
        let duplicate_drafts = clock.tick(&mut store, NOW).unwrap().len();
        assert_eq!(duplicate_drafts, 0);
        let receipts = store.away().unwrap();
        let missed_events = receipts.iter().filter(|r| r.outcome == "missed").count();
        assert_eq!(missed_events, 1);
        assert_eq!(receipts[0].id, drafts::request_id(&req).unwrap());
        assert_eq!(store.grants().unwrap()[0].remaining, 1);
    }
}
