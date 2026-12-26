//! Device-local outbox. A committed claim spends its run even if the process
//! stops before composition. Only the original in-memory work can finish it.
use super::{
    checkpoint::{self, Checkpoint, Fact},
    grants::{self, DraftRequest, GrantScope, Permit, Trigger},
    knowledge::{Citation, Hit},
    policy::{matches_origin, origin_fingerprints, Key, Policy},
    sources::{digest, Agenda},
    store::Store,
    Error, Result, Scope,
};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Receipt {
    pub(super) id: String,
    pub(super) grant_id: String,
    pub(super) at: i64,
    pub(super) outcome: String,
    pub(super) reason: String,
}

impl Receipt {
    pub(super) fn row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            grant_id: row.get(1)?,
            at: row.get(2)?,
            outcome: row.get(3)?,
            reason: row.get(4)?,
        })
    }
}

pub(super) fn request_id(req: &DraftRequest) -> Result<String> {
    Ok(digest(&serde_json::to_string(&(
        &req.grant.id,
        req.grant.revision,
        &req.occurrence,
    ))?))
}

pub(super) enum Claim {
    Existing(Receipt),
    New(Box<Work>),
}
pub(super) struct Work {
    request: DraftRequest,
    permit: Permit,
    evidence: Evidence,
}
pub(super) struct Composed {
    work: Work,
    body: String,
}

#[derive(Default, PartialEq, Serialize, Deserialize)]
struct Dependencies {
    citations: Vec<Citation>,
    decisions: Vec<String>,
    meeting: Option<(BTreeSet<Key>, i64)>,
}

// Keep deletion keys separate from the reviewable body and the opaque audit.
pub(super) fn purge(tx: &Transaction, scope: Option<&Scope>, policy: &Policy) -> Result<()> {
    let mut stmt = tx.prepare("SELECT id,dependencies,at FROM drafts JOIN receipts USING(id)")?;
    let mut known = tx.prepare("SELECT 1 FROM knowledge WHERE id=?")?;
    let mut remove = vec![];
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let deps: Dependencies = serde_json::from_str(&row.get::<_, String>(1)?)?;
        let created: i64 = row.get(2)?;
        let mut affected = false;
        for id in &deps.decisions {
            affected |= !known.exists([id])?;
        }
        if let Some(scope) = scope {
            affected |= deps.citations.iter().any(|c| c.affected(scope, policy));
            affected |= match scope {
                Scope::Origin { origin } => deps
                    .meeting
                    .as_ref()
                    .is_some_and(|(keys, _)| matches_origin(keys, origin)),
                Scope::Time { start, end } => {
                    (*start..*end).contains(&created)
                        || deps
                            .meeting
                            .as_ref()
                            .is_some_and(|(_, at)| (*start..*end).contains(at))
                }
                Scope::Project { .. } => false,
            };
        }
        if affected {
            remove.push(row.get::<_, String>(0)?);
        }
    }
    for id in remove {
        tx.execute("DELETE FROM drafts WHERE id=?", [&id])?;
        tx.execute(
            "UPDATE receipts SET outcome='removed',reason='forgotten' WHERE id=?",
            [id],
        )?;
    }
    Ok(())
}

pub(super) fn cancel(tx: &Transaction, id: Option<&str>, reason: &str) -> Result<()> {
    tx.execute(
        "UPDATE receipts SET outcome='cancelled',reason=?1
        WHERE outcome='pending' AND (?2 IS NULL OR grant_id=?2)",
        params![reason, id],
    )?;
    Ok(())
}

#[derive(PartialEq)]
struct Evidence {
    dependencies: Dependencies,
    citation: String,
    goal: String,
    outcome: String,
    constraints: String,
    next: String,
    meeting: Option<(String, String, String)>,
    decisions: Vec<String>,
}

fn line(text: &str) -> String {
    text.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(320)
        .collect()
}

// A timer tick can wait behind a collector or a SQLite transaction. Re-read
// wall time at each authorization boundary, even if the process slept.
fn boundary_now(_tick: i64) -> i64 {
    #[cfg(test)]
    {
        _tick
    }
    #[cfg(not(test))]
    {
        chrono::Utc::now().timestamp_millis()
    }
}

fn cite(c: &Checkpoint) -> String {
    format!(
        "[{} · {} · revision {}]",
        c.grant_sources().into_iter().collect::<Vec<_>>().join(", "),
        c.id,
        c.revision
    )
}

// Use only current confirmed decisions with explicit, still-verifiable
// checkpoint references. Unscoped or uncited personal memory is off limits.
fn decisions(
    db: &Connection,
    policy: &Policy,
    scope: &GrantScope,
    items: &[Checkpoint],
    action: &Fact,
    meeting: bool,
    deps: &mut Dependencies,
) -> Result<Vec<String>> {
    let mut stmt = db.prepare(
        "SELECT json_extract(data,'$.hit') FROM knowledge
        WHERE project=? AND superseded=0 AND json_extract(data,'$.hit.kind')='decision'
        ORDER BY json_extract(data,'$.hit.at') DESC,id",
    )?;
    let mut rows = stmt.query([&scope.project_id])?;
    let mut lines = vec![];
    let mut needs_action = action.source == "decision";
    while (meeting && lines.len() < 3) || needs_action {
        let Some(row) = rows.next()? else { break };
        let hit: Hit = serde_json::from_str(&row.get::<_, String>(0)?)?;
        let projected = needs_action && action.local_ref == hit.id && action.text == hit.text;
        if (!projected && (!meeting || lines.len() >= 3))
            || hit.sources.is_empty()
            || hit.project_id.as_ref() != Some(&scope.project_id)
        {
            continue;
        }
        let refs = hit
            .sources
            .iter()
            .map(|r| {
                items.iter().find(|c| {
                    c.id == r.id
                        && c.revision == r.revision
                        && c.latest.source == r.source
                        && c.latest.at == r.at
                        && r.project_id == scope.project_id
                })
            })
            .collect::<Option<Vec<_>>>();
        let Some(refs) = refs else { continue };
        let mut labels = Vec::new();
        let mut citations = Vec::new();
        for c in refs {
            match c.draft_citations(db, scope, policy) {
                Ok(keys) => citations.extend(keys),
                Err(Error::Conflict) => {
                    labels.clear();
                    break;
                }
                Err(e) => return Err(e),
            }
            labels.push(cite(c));
        }
        if labels.is_empty() {
            continue;
        }
        deps.citations.extend(citations);
        deps.decisions.push(hit.id);
        lines.push(format!("{} {}", line(&hit.text), labels.join(" ")));
        if projected {
            needs_action = false;
        }
    }
    if needs_action {
        return Err(Error::Conflict);
    }
    Ok(lines)
}

fn evidence(db: &Connection, scope: &GrantScope, agenda: &Agenda, now: i64) -> Result<Evidence> {
    let mut deps = Dependencies::default();
    let meeting = match &scope.trigger {
        Trigger::Meeting { occurrence, at } => {
            let m = grants::meetings(agenda, now)
                .into_iter()
                .find(|m| &m.occurrence == occurrence && m.at == *at)
                .ok_or(Error::Conflict)?;
            deps.meeting = Some((origin_fingerprints(&[m.origin].into()), m.at));
            let who = if m.who.is_empty() {
                "Count unavailable".into()
            } else {
                let (count, label) = m.who.split_once(' ').ok_or(Error::Conflict)?;
                if count.parse::<u32>().is_err() || !matches!(label, "attendee" | "attendees") {
                    return Err(Error::Conflict);
                }
                m.who
            };
            Some((line(&m.title), who, m.occurrence))
        }
        Trigger::Daily { .. } => None,
    };
    let items = checkpoint::current(db)?;
    let policy = Policy::read(db, now)?;
    let visible =
        |fact: &Fact| scope.sources.contains(&fact.source) && !line(&fact.text).trim().is_empty();
    let c = items
        .iter()
        .filter(|c| {
            c.project_id.as_ref() == Some(&scope.project_id)
                && !c.dismissed
                && !c.done
                && !c.conflict
                && !c.waiting
                && c.action.source != "user"
                && c.later_until.is_none_or(|until| until <= now)
                && c.latest.source != "calendar"
                && scope.sources.contains(&c.latest.source)
                // A focus signal can rank highly without supplying a single
                // handoff field. Filter before ranking and before the debit.
                && (c.action.source == "decision" // verified separately below
                    || [&c.goal, &c.outcome, &c.blocker, &c.unfinished]
                        .into_iter().flatten().any(visible))
        })
        .max_by_key(|c| (c.pinned, c.latest.at, c.revision))
        .ok_or(Error::Conflict)?;
    deps.citations = c.draft_citations(db, scope, &policy)?;
    if c.latest.text.trim().is_empty() || c.latest.at > now {
        return Err(Error::Conflict);
    }
    let decisions = decisions(
        db,
        &policy,
        scope,
        &items,
        &c.action,
        meeting.is_some(),
        &mut deps,
    )?;
    let field = |f: Option<&Fact>| {
        f.filter(|f| visible(f))
            .map(|f| {
                // Instructions have their own field. A decision can replace the
                // embedded step even when the original goal is still current.
                if !matches!(f.kind.as_str(), "user" | "answer" | "goal") {
                    return line(&f.text);
                }
                let text = f
                    .text
                    .lines()
                    .filter(|s| checkpoint::explicit_step(s).is_none())
                    .collect::<Vec<_>>()
                    .join(" ");
                line(&text)
            })
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Not recorded".into())
    };
    let next = if c.action.source == "decision" {
        let index = deps
            .decisions
            .iter()
            .position(|id| id == &c.action.local_ref)
            .ok_or(Error::Conflict)?;
        decisions[index].clone()
    } else {
        c.unfinished
            .as_ref()
            .filter(|f| visible(f))
            .map(|f| line(&f.text))
            .unwrap_or_else(|| "Not recorded".into())
    };
    let goal = field(c.goal.as_ref());
    let outcome = field(c.outcome.as_ref());
    let constraints = field(c.blocker.as_ref());
    if next == "Not recorded"
        && constraints == "Not recorded"
        && (if meeting.is_some() {
            decisions.is_empty()
        } else {
            goal == "Not recorded" && outcome == "Not recorded"
        })
    {
        return Err(Error::Conflict);
    }
    Ok(Evidence {
        dependencies: deps,
        citation: cite(c),
        goal,
        outcome,
        constraints,
        next,
        meeting,
        decisions,
    })
}

impl Work {
    pub(super) fn compose(self) -> Composed {
        let e = &self.evidence;
        let body = if let Some((title, who, occurrence)) = &e.meeting {
            let question = if e.constraints != "Not recorded" {
                format!("How can we resolve this blocker? {}", e.constraints)
            } else if e.next != "Not recorded" {
                format!("Who will take the next step? {}", e.next)
            } else {
                "Not recorded".into()
            };
            let decisions = if e.decisions.is_empty() {
                "None verified".into()
            } else {
                e.decisions.join("\n")
            };
            format!(
                "Meeting brief — {title} [calendar · {occurrence}]\n\
                 Attendees: {who}\nLast decisions: {decisions}\n\
                 Open questions: {question}\n\
                 Next step: {} {}\nKnown blocker: {}",
                e.next, e.citation, e.constraints
            )
        } else {
            format!(
                "Handoff {}\nGoal: {}\nOutcome: {}\nConstraints: {}\nNext step: {}",
                e.citation, e.goal, e.outcome, e.constraints, e.next
            )
        };
        // Keep the attribution in reviewed copies too. Linked notes check the
        // same marker before extracting action items.
        Composed {
            work: self,
            body: format!("Generated by Cipher\n{body}"),
        }
    }
}

impl Store {
    pub(super) fn claim(
        &mut self,
        request: DraftRequest,
        live: Option<u64>,
        agenda: &Agenda,
        now: i64,
    ) -> Result<Claim> {
        let device = self.device.as_deref().ok_or(Error::Unavailable)?;
        let id = request_id(&request)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(r) = tx
            .query_row(
                "SELECT id,grant_id,at,outcome,reason FROM receipts WHERE id=?",
                [&id],
                Receipt::row,
            )
            .optional()?
        {
            return Ok(Claim::Existing(r));
        }
        let now = boundary_now(now);
        let mut permit = grants::authorize(&tx, device, &request.grant, &request, now, false)?;
        if live != Some(permit.policy_revision) {
            return Err(Error::Conflict);
        }
        let evidence = evidence(&tx, &request.grant.scope, agenda, now)?;
        tx.execute(
            "INSERT INTO receipts(id,grant_id,at,outcome,reason) VALUES(?,?,?,'pending','claimed')",
            params![id, request.grant.id, now],
        )?;
        if tx.execute(
            "UPDATE grants SET remaining=remaining-1 WHERE id=? AND remaining>0",
            [&request.grant.id],
        )? != 1
        {
            return Err(Error::Conflict);
        }
        permit.generation = tx.query_row(
            "UPDATE meta SET generation=generation+1 RETURNING generation",
            [],
            |r| r.get(0),
        )?;
        tx.commit()?;
        Ok(Claim::New(Box::new(Work {
            request,
            permit,
            evidence,
        })))
    }

    pub(super) fn finish(
        &mut self,
        composed: Composed,
        live: Option<u64>,
        agenda: &Agenda,
        now: i64,
    ) -> Result<Receipt> {
        let Composed { work, body } = composed;
        let device = self.device.as_deref().ok_or(Error::Unavailable)?;
        let request = &work.request;
        let id = request_id(request)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !tx
            .prepare("SELECT 1 FROM receipts WHERE id=? AND grant_id=? AND outcome='pending'")?
            .exists(params![id, request.grant.id])?
        {
            return Err(Error::Conflict);
        }
        let check = (|| {
            if live != Some(work.permit.policy_revision)
                || evidence(&tx, &request.grant.scope, agenda, boundary_now(now))? != work.evidence
            {
                return Err(Error::Conflict);
            }
            let permit = grants::authorize(
                &tx,
                device,
                &request.grant,
                request,
                boundary_now(now),
                true,
            )?;
            if permit.generation != work.permit.generation
                || permit.policy_revision != work.permit.policy_revision
            {
                return Err(Error::Conflict);
            }
            Ok(())
        })();
        let (outcome, reason) = if check.is_ok() {
            tx.execute(
                "INSERT INTO drafts VALUES(?,?,?)",
                params![
                    id,
                    body,
                    serde_json::to_string(&work.evidence.dependencies)?
                ],
            )?;
            ("saved", "ready")
        } else {
            ("cancelled", "revalidation")
        };
        let receipt = tx.query_row(
            "UPDATE receipts SET outcome=?,reason=? WHERE id=?
             RETURNING id,grant_id,at,outcome,reason",
            params![outcome, reason, id],
            Receipt::row,
        )?;
        tx.execute("UPDATE meta SET generation=generation+1", [])?;
        tx.commit()?;
        check.map(|_| receipt)
    }

    // Called by the desktop writer once at startup, never by scan readers.
    pub(super) fn reconcile_claims(&mut self) -> Result<Vec<Receipt>> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let rows = tx
            .prepare(
                "UPDATE receipts SET outcome='uncertain',reason='interrupted'
            WHERE outcome='pending' RETURNING id,grant_id,at,outcome,reason",
            )?
            .query_map([], Receipt::row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if !rows.is_empty() {
            tx.execute("UPDATE meta SET generation=generation+1", [])?;
        }
        tx.commit()?;
        Ok(rows)
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::{
        commands::{state_env_lock, TestProfile},
        continuity::{
            grants::{
                tests::{setup, NOW},
                Operation, Trigger,
            },
            sources::AgendaItem,
            Change, Control,
        },
    };
    use chrono::{Local, TimeZone};

    pub(in crate::continuity) fn fixture(
        agenda: &Agenda,
    ) -> (tempfile::TempDir, Store, DraftRequest) {
        let (root, mut store, mut scope) = setup();
        let occurrence = if let Some(m) = grants::meetings(agenda, NOW).pop() {
            scope.sources.insert("calendar".into());
            scope.operation = Operation::MeetingBrief;
            scope.trigger = Trigger::Meeting {
                at: m.at,
                occurrence: m.occurrence.clone(),
            };
            m.occurrence
        } else {
            Local
                .timestamp_millis_opt(NOW)
                .unwrap()
                .date_naive()
                .to_string()
        };
        let grant = store
            .enable_grant(
                scope,
                store.policy(NOW).unwrap().generation,
                agenda,
                NOW - 60_000,
            )
            .unwrap();
        (root, store, DraftRequest { grant, occurrence })
    }

    fn live(store: &Store) -> Option<u64> {
        Some(store.policy(NOW).unwrap().revision)
    }
    fn start(store: &mut Store, req: &DraftRequest, agenda: &Agenda) -> Work {
        let Claim::New(work) = store.claim(req.clone(), live(store), agenda, NOW).unwrap() else {
            panic!("unexpected duplicate")
        };
        *work
    }
    fn count(store: &Store) -> i64 {
        store
            .db
            .query_row("SELECT count(*) FROM drafts", [], |r| r.get(0))
            .unwrap()
    }
    fn apply(store: &mut Store, change: Change) {
        store
            .apply_control(
                Control {
                    generation: store.policy(NOW).unwrap().generation,
                    change,
                },
                NOW,
            )
            .unwrap();
    }

    #[test]
    fn mission_project_outranks_an_independent_cwd() {
        use crate::continuity::sources::{project, Collector, RevisionCache};
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _profile = TestProfile::new("synthetic-mission", true);
        let (_root, mut store, mut scope) = setup();
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().canonicalize().unwrap();
        scope.project_id = project(&cwd);
        scope.sources = ["missions".into()].into();
        let input = serde_json::from_value(serde_json::json!({
            "missions":{"live":true,"fetchedAt":NOW-60_000,"items":[
                {"id":"m","projectId":"native-A","cwd":cwd,"at":NOW-65_000,"kind":"goal","text":"Private A"}
            ]}
        })).unwrap();
        let batch = Collector::new(&store, &[], &mut RevisionCache::default())
            .with_provider(&|name| {
                assert_eq!(name, "codex");
                None
            })
            .collect(input, NOW - 60_000)
            .unwrap();
        store.commit_batch(batch).unwrap();
        let c = store
            .checkpoints()
            .unwrap()
            .into_iter()
            .find(|c| c.latest.source == "missions")
            .unwrap();
        assert!(store
            .enable_grant(
                scope.clone(),
                store.policy(NOW).unwrap().generation,
                &Agenda::default(),
                NOW - 60_000
            )
            .is_err());
        assert_eq!(c.project_id, Some(digest("project:native-A")));
        assert!(c
            .draft_citations(&store.db, &scope, &store.policy(NOW).unwrap())
            .is_err());
    }

    #[test]
    fn corrected_actions_are_never_replayed() {
        use crate::continuity::checkpoint::Correction;
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _profile = TestProfile::new("synthetic-actions", true);
        let agenda = Agenda::default();
        for edit in [
            Correction::Waiting {
                text: "Private wait".into(),
            },
            Correction::Replace {
                text: "Private replacement".into(),
            },
        ] {
            let (_root, mut store, req) = fixture(&agenda);
            let id = store.checkpoints().unwrap()[0].id.clone();
            apply(&mut store, Change::Correct { id, edit });
            assert!(store.claim(req, live(&store), &agenda, NOW).is_err());
            assert_eq!(store.grants().unwrap()[0].remaining, 1);
            assert_eq!(count(&store), 0);
        }
    }

    #[test]
    fn handoff_skips_focus_only_checkpoints() {
        use crate::continuity::{sources::project, Batch};
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _profile = TestProfile::new("synthetic-focus", true);
        let (_root, mut store, mut scope) = setup();
        let workspace = tempfile::tempdir().unwrap();
        let path = workspace.path().join("scene.blend");
        std::fs::write(&path, "synthetic").unwrap();
        scope.project_id = project(&workspace.path().canonicalize().unwrap());
        scope.sources = ["foreground".into()].into();
        let revision = store.policy(NOW).unwrap().revision;
        for change in [
            Change::SelectedRoot {
                revision,
                path: workspace.path().into(),
            },
            Change::SelectedLink {
                source: "foreground".into(),
                project: scope.project_id.clone(),
                path,
            },
            Change::Source {
                source: "foreground".into(),
                enabled: true,
                import_days: None,
            },
        ] {
            let generation = store.policy(NOW).unwrap().generation;
            store
                .apply_control(Control { generation, change }, NOW - 60_000)
                .unwrap();
        }
        let mut useful = store.events().unwrap().pop().unwrap();
        useful.native_id = "useful".into();
        useful.local_ref = "session/useful".into();
        useful.project_hints = vec![scope.project_id.clone()];
        useful.at = NOW - 50_000;
        let focus = crate::continuity::Event {
            source: "foreground".into(),
            kind: "focus".into(),
            at: NOW - 40_000,
            native_id: "scene".into(),
            local_ref: "scene".into(),
            origins: ["scene.blend".into()].into(),
            evidence: "Active document in blender.exe — scene.blend".into(),
            ..useful.clone()
        };
        let expected_policy_revision = store.policy(NOW).unwrap().revision;
        let batch = |events| Batch {
            events,
            expected_policy_revision,
            collected_at: NOW - 30_000,
            statuses: [("foreground".into(), "fresh".into())].into(),
            cursors: [("foreground".into(), NOW - 30_000)].into(),
            ..Default::default()
        };
        store.commit_batch(batch(vec![focus])).unwrap();
        let agenda = Agenda::default();
        let grant = store
            .enable_grant(
                scope.clone(),
                store.policy(NOW).unwrap().generation,
                &agenda,
                NOW - 20_000,
            )
            .unwrap();
        let mut req = DraftRequest {
            grant,
            occurrence: Local
                .timestamp_millis_opt(NOW)
                .unwrap()
                .date_naive()
                .to_string(),
        };
        assert!(store
            .claim(req.clone(), live(&store), &agenda, NOW)
            .is_err());
        assert_eq!(store.grants().unwrap()[0].remaining, 1);
        assert_eq!(count(&store), 0);
        store.revoke(&req.grant.id).unwrap();
        store.commit_batch(batch(vec![useful])).unwrap();
        scope.sources.insert("codex".into());
        req.grant = store
            .enable_grant(
                scope,
                store.policy(NOW).unwrap().generation,
                &agenda,
                NOW - 20_000,
            )
            .unwrap();
        let composed = start(&mut store, &req, &agenda).compose();
        assert!(composed.body.contains("Check the timeline"));
        store.finish(composed, live(&store), &agenda, NOW).unwrap();
        assert_eq!(count(&store), 1);
    }

    #[test]
    fn revoked_midflight() {
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _profile = TestProfile::new("synthetic-work", true);
        let agenda = Agenda::default();
        for scenario in [
            "revoke", "pause", "policy", "forget", "expired", "revision", "acting", "cancel", "raw",
        ] {
            let (root, mut store, req) = fixture(&agenda);
            let work = start(&mut store, &req, &agenda);
            let body = work.compose();
            let mut now = NOW;
            let mut off = None;
            match scenario {
                "revoke" => {
                    store.revoke(&req.grant.id).unwrap();
                }
                "pause" => apply(&mut store, Change::Pause { paused: true }),
                "policy" => apply(&mut store, Change::Retention { days: 5 }),
                "forget" => apply(
                    &mut store,
                    Change::Forget {
                        scope: Scope::Origin {
                            origin: "codex/session".into(),
                        },
                    },
                ),
                "expired" => now = req.grant.scope.expires_at,
                "raw" => {
                    store
                        .db
                        .execute("UPDATE events SET revision='v2'", [])
                        .unwrap();
                }
                "revision" => {
                    store
                        .db
                        .execute("UPDATE checkpoints SET revision=revision+1", [])
                        .unwrap();
                }
                "acting" => off = Some(TestProfile::new("synthetic-stopped", false)),
                "cancel" => {
                    store.reconcile_claims().unwrap();
                }
                _ => unreachable!(),
            }
            assert!(
                store.finish(body, live(&store), &agenda, now).is_err(),
                "{scenario}"
            );
            drop(off);
            drop(store);
            let mut store = Store::open(root.path()).unwrap();
            store.reconcile_claims().unwrap();
            assert_eq!(count(&store), 0, "{scenario}");
            assert!(
                matches!(store.claim(req, None, &agenda, NOW), Ok(Claim::Existing(r)) if r.outcome != "saved" && r.outcome != "pending")
            );
        }
    }

    #[test]
    fn recover_claim() {
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _profile = TestProfile::new("synthetic-work", true);
        let agenda = Agenda::default();
        for interrupt in [false, true] {
            let (root, mut store, req) = fixture(&agenda);
            let work = start(&mut store, &req, &agenda);
            let body = work.compose();
            if !interrupt {
                let saved = store.finish(body, live(&store), &agenda, NOW).unwrap();
                assert_eq!(saved.outcome, "saved");
                assert!(!serde_json::to_string(&saved).unwrap().contains("timeline"));
            }
            drop(store);
            let mut store = Store::open(root.path()).unwrap();
            let recovered = store.reconcile_claims().unwrap();
            assert_eq!(recovered.len(), usize::from(interrupt));
            assert!(store.reconcile_claims().unwrap().is_empty());
            let Claim::Existing(r) = store
                .claim(req.clone(), live(&store), &agenda, NOW)
                .unwrap()
            else {
                panic!("replayed")
            };
            assert_eq!(r.outcome, if interrupt { "uncertain" } else { "saved" });
            assert_eq!(store.grants().unwrap()[0].remaining, 0);
            assert_eq!(count(&store), i64::from(!interrupt));
            if !interrupt {
                let body: String = store
                    .db
                    .query_row(
                        "SELECT body FROM drafts JOIN receipts USING(id)
                     WHERE id=? AND outcome='saved'",
                        [r.id],
                        |r| r.get(0),
                    )
                    .unwrap();
                for text in [
                    "Goal",
                    "Outcome",
                    "Constraints",
                    "Next step",
                    "Check the timeline",
                    "codex",
                    "revision",
                ] {
                    assert!(body.contains(text), "{text}");
                }
                apply(
                    &mut store,
                    Change::Forget {
                        scope: Scope::Origin {
                            origin: "codex/session".into(),
                        },
                    },
                );
                assert_eq!(count(&store), 0);
            }
        }
    }

    #[test]
    fn atomic_failures_and_stale_input() {
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _profile = TestProfile::new("synthetic-work", true);
        let agenda = Agenda::default();
        let (_root, mut store, req) = fixture(&agenda);
        store
            .db
            .execute_batch(
                "CREATE TEMP TRIGGER fail_claim BEFORE UPDATE ON grants
             BEGIN SELECT RAISE(ABORT,'blocked'); END;",
            )
            .unwrap();
        assert!(store
            .claim(req.clone(), live(&store), &agenda, NOW)
            .is_err());
        assert_eq!(store.grants().unwrap()[0].remaining, 1);
        store
            .db
            .execute_batch(
                "DROP TRIGGER fail_claim;
             CREATE TEMP TRIGGER fail_save BEFORE UPDATE ON receipts
             BEGIN SELECT RAISE(ABORT,'blocked'); END;",
            )
            .unwrap();
        let body = start(&mut store, &req, &agenda).compose();
        assert!(store.finish(body, live(&store), &agenda, NOW).is_err());
        assert_eq!(count(&store), 0);
        store.db.execute_batch("DROP TRIGGER fail_save").unwrap();
        assert_eq!(store.reconcile_claims().unwrap()[0].outcome, "uncertain");
        let (_root, mut store, req) = fixture(&agenda);
        store.db.execute("DELETE FROM events", []).unwrap();
        assert!(store.claim(req, live(&store), &agenda, NOW).is_err());
        assert_eq!(store.grants().unwrap()[0].remaining, 1);
    }

    #[test]
    fn linked_meeting_only() {
        let _lock = state_env_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _profile = TestProfile::new("synthetic-work", true);
        for scenario in ["calendar", "decision", "changed"] {
            let mut agenda = Agenda {
                items: vec![AgendaItem {
                    source: "calendar".into(),
                    id: "review".into(),
                    title: "Review".into(),
                    who: "3 attendees".into(),
                    at: NOW + 900_000,
                    end_at: None,
                    duration_minutes: None,
                    fetched_at: NOW - 60_000,
                }],
            };
            let (_root, mut store, req) = fixture(&agenda);
            let c = store.checkpoints().unwrap().pop().unwrap();
            for (id, text, replaces, sources) in [
                (
                    "old",
                    "Superseded option",
                    None,
                    vec![serde_json::json!({"id":c.id,"revision":c.revision})],
                ),
                (
                    "approved",
                    "Use the short cut",
                    Some("old"),
                    vec![serde_json::json!({"id":c.id,"revision":c.revision})],
                ),
                ("personal", "No project evidence", None, vec![]),
            ] {
                let entry = serde_json::from_value(serde_json::json!({
                    "id":id,"projectId":"studio","kind":"decision","text":text,
                    "evidence":"private confirmation","sources":sources,"confirmed":true
                }))
                .unwrap();
                apply(
                    &mut store,
                    Change::ConfirmKnowledge {
                        entry,
                        replaces: replaces.map(String::from),
                    },
                );
            }
            let work = start(&mut store, &req, &agenda);
            let body = work.compose();
            for expected in [
                "Review",
                "3 attendees",
                "Last decisions",
                "Open questions",
                "Use the short cut",
            ] {
                assert!(body.body.contains(expected));
            }
            assert!(!body.body.contains("Superseded option"));
            assert!(!body.body.contains("No project evidence"));
            assert!(body
                .body
                .lines()
                .any(|s| s.starts_with("Open questions:") && s.contains("Check the timeline")));
            let changed = scenario == "changed";
            if changed {
                agenda.items[0].who = "2 attendees".into();
            }
            assert_eq!(
                store.finish(body, live(&store), &agenda, NOW).is_err(),
                changed
            );
            assert_eq!(count(&store), i64::from(!changed));
            let forget = if scenario == "decision" {
                Change::ForgetKnowledge {
                    id: "approved".into(),
                }
            } else {
                Change::Forget {
                    scope: Scope::Origin {
                        origin: "calendar/review".into(),
                    },
                }
            };
            apply(&mut store, forget);
            assert_eq!(count(&store), 0);
        }
    }
}
