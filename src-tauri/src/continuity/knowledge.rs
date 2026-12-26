//! Only user-confirmed entries are searchable. The private table is the
//! search corpus, so a transactional purge cannot leave a stale index.
use super::{
    checkpoint,
    policy::{matches_origin, Key, Policy},
    store::Store,
    Error, Result, Scope as Forget,
};
use rusqlite::{params, Transaction};
use serde::{Deserialize, Serialize};
use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet},
};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Kind {
    Decision,
    Preference,
    Solution,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Reference {
    pub(super) id: String,
    pub(super) revision: u64,
    #[serde(default)]
    goal: Option<checkpoint::GoalRef>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Source {
    pub(super) id: String,
    pub(super) revision: u64,
    pub(super) project_id: String,
    pub(super) source: String,
    pub(super) at: i64,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Entry {
    id: String,
    project_id: Option<String>,
    kind: Kind,
    text: String,
    evidence: String,
    sources: Vec<Reference>,
    confirmed: bool,
}

// These keys survive both raw expiry and checkpoint revision pruning.
// Never send origin fingerprints or event keys over the desktop bridge.
#[derive(Serialize, Deserialize, PartialEq)]
pub(super) struct Citation {
    pub(super) key: Key,
    pub(super) stream: String,
    pub(super) origins: BTreeSet<Key>,
    pub(super) projects: Vec<String>,
    pub(super) project_id: String,
    pub(super) mapped_at: Option<i64>,
    pub(super) source: String,
    pub(super) at: i64,
    pub(super) indivisible: bool,
}

impl Citation {
    pub(super) fn affected(&self, scope: &Forget, policy: &Policy) -> bool {
        policy.forgotten.contains(&self.key)
            || policy.forgotten_stream(&self.stream, self.at)
            || match scope {
                Forget::Project { id } => &self.project_id == id || self.projects.contains(id),
                Forget::Time { start, end } => {
                    self.at >= *start && (self.at < *end || self.indivisible)
                        || self
                            .mapped_at
                            .is_some_and(|at| (*start..*end).contains(&at))
                }
                Forget::Origin { origin } => matches_origin(&self.origins, origin),
            }
    }
}

#[derive(Serialize, Deserialize)]
struct Record {
    hit: Hit,
    citations: Vec<Citation>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    action_citations: BTreeMap<String, Citation>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Scope {
    pub(super) project_id: Option<String>,
    pub(super) cross_project: bool,
    pub(super) history: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Hit {
    pub(super) id: String,
    pub(super) project_id: Option<String>,
    pub(super) kind: Kind,
    pub(super) text: String,
    pub(super) evidence: String,
    pub(super) sources: Vec<Source>,
    pub(super) at: i64,
    pub(super) replaces: Option<String>,
    pub(super) last_known: bool,
}

pub(super) fn insert(
    tx: &Transaction,
    entry: Entry,
    replaces: Option<String>,
    now: i64,
) -> Result<()> {
    let redactor = crate::secrets::Redactor::load();
    let valid = |id: &str| !id.trim().is_empty() && id.len() <= 256 && redactor.text(id) == id;
    if !entry.confirmed
        || !valid(&entry.id)
        || entry.project_id.as_deref().is_some_and(|p| !valid(p))
        || entry.text.trim().is_empty()
        || entry.text.chars().count() > 2048
        || entry.evidence.trim().is_empty()
        || entry.evidence.chars().count() > 512
        || entry.sources.len() > 6
    {
        return Err(Error::InvalidControl);
    }
    // Only new IDs can replace a current entry. This prevents both cycles
    // and competing successors when a stale editor retries a confirmation.
    if tx
        .prepare("SELECT 1 FROM knowledge WHERE id=?")?
        .exists([&entry.id])?
    {
        return Err(Error::Conflict);
    }
    if let Some(old) = &replaces {
        if tx.execute(
            "UPDATE knowledge SET superseded=1 WHERE id=? AND project IS ? AND superseded=0",
            params![old, entry.project_id],
        )? != 1
        {
            return Err(Error::Conflict);
        }
    }
    let text = redactor.text(entry.text.trim());
    let decision = (entry.project_id.is_some() && matches!(entry.kind, Kind::Decision))
        .then_some(text.as_str());
    let mut action_citations = BTreeMap::new();
    let citations = entry
        .sources
        .iter()
        .map(|r| {
            let (latest, action) =
                checkpoint::citation(tx, &r.id, r.revision, decision, r.goal.as_ref(), now)?;
            if let Some(action) = action {
                action_citations.insert(r.id.clone(), action);
            }
            Ok(latest)
        })
        .collect::<Result<Vec<_>>>()?;
    if citations.iter().any(|c| {
        entry
            .project_id
            .as_ref()
            .is_some_and(|p| p != &c.project_id)
    }) {
        return Err(Error::InvalidControl);
    }
    let hit = Hit {
        id: entry.id,
        project_id: entry.project_id,
        kind: entry.kind,
        text,
        evidence: redactor.text(entry.evidence.trim()),
        sources: entry
            .sources
            .into_iter()
            .zip(&citations)
            .map(|(r, c)| Source {
                id: r.id,
                revision: r.revision,
                source: c.source.clone(),
                at: c.at,
                project_id: c.project_id.clone(),
            })
            .collect(),
        at: now,
        replaces,
        last_known: false,
    };
    let record = Record {
        hit,
        citations,
        action_citations,
    };
    tx.execute(
        "INSERT INTO knowledge(id,project,replaces,data) VALUES(?,?,?,?)",
        params![
            record.hit.id,
            record.hit.project_id,
            record.hit.replaces,
            serde_json::to_string(&record)?
        ],
    )?;
    Ok(())
}

impl Store {
    // Follow only explicit decision chains backwards from a live successor.
    // The projection is never saved in revision history or raw observations.
    pub(super) fn project_decisions(
        db: &rusqlite::Connection,
        items: &mut [checkpoint::Checkpoint],
    ) -> Result<()> {
        let mut stmt = db.prepare(
            "SELECT superseded,data FROM knowledge WHERE project IS NOT NULL
             AND (superseded=1 OR replaces IS NOT NULL)",
        )?;
        let mut history = BTreeMap::new();
        let mut current = vec![];
        for row in stmt.query_map([], |r| Ok((r.get::<_, bool>(0)?, r.get::<_, String>(1)?)))? {
            let (superseded, data) = row?;
            let record: Record = serde_json::from_str(&data)?;
            if !matches!(record.hit.kind, Kind::Decision) {
                continue;
            }
            if superseded {
                history.insert(record.hit.id.clone(), record);
            } else {
                current.push(record.hit);
            }
        }
        if current.is_empty() {
            return Ok(());
        }
        let eligible: BTreeMap<_, _> = items
            .iter()
            .enumerate()
            .filter(|(_, c)| {
                !c.waiting && c.unfinished.is_some() && c.action.provenance == "observed"
            })
            .map(|(i, c)| (c.id.as_str(), i))
            .collect();
        let mut changes = BTreeMap::new();
        for head in &current {
            let mut prior = head.replaces.as_ref();
            while let Some(old) = prior.and_then(|id| history.get(id)) {
                if old.hit.project_id != head.project_id {
                    break;
                }
                for (source, citation) in old.hit.sources.iter().zip(&old.citations) {
                    let Some(&i) = eligible.get(source.id.as_str()) else {
                        continue;
                    };
                    let c = &items[i];
                    let action = old.action_citations.get(&source.id).unwrap_or(citation);
                    if c.project_id == head.project_id
                        && c.action.text == old.hit.text
                        && (c.revision == source.revision || c.action_from(action.key))
                    {
                        // Independent chains claiming the same step are ambiguous.
                        let choice = changes.entry(i).or_insert(Some(head));
                        if choice.is_some_and(|h| h.id != head.id) {
                            *choice = None;
                        }
                    }
                }
                prior = old.hit.replaces.as_ref();
            }
        }
        for (i, change) in changes {
            let Some(head) = change else { continue };
            let action = checkpoint::Fact {
                text: head.text.clone(),
                source: "decision".into(),
                kind: "decision".into(),
                local_ref: head.id.clone(),
                at: head.at,
                provenance: "userConfirmed".into(),
                confidence: "high".into(),
            };
            items[i].unfinished = Some(action.clone());
            items[i].action = action;
        }
        Ok(())
    }

    pub(super) fn knowledge_projects(&self) -> Result<Vec<String>> {
        let mut stmt = self.db.prepare(
            "SELECT DISTINCT project FROM knowledge WHERE project IS NOT NULL ORDER BY project",
        )?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub(super) fn lookup(&self, query: &str, scope: Scope, now: i64) -> Result<Vec<Hit>> {
        let policy = self.policy(now)?;
        if policy.paused || query.chars().count() > 512 {
            return Err(Error::InvalidControl);
        }
        let query = query.to_lowercase();
        let terms: BTreeSet<_> = query.split_whitespace().collect();
        let mut stmt = self.db.prepare(
            "SELECT data FROM knowledge WHERE superseded=? AND (project IS NULL OR project=? OR ?)",
        )?;
        let rows = stmt.query_map(
            params![scope.history, scope.project_id, scope.cross_project],
            |r| r.get::<_, String>(0),
        )?;
        let mut raw = self.db.prepare("SELECT 1 FROM events WHERE event_key=?")?;
        let mut hits = vec![];
        for row in rows {
            let Record {
                mut hit,
                citations,
                action_citations,
            } = serde_json::from_str(&row?)?;
            let haystack = format!("{} {}", hit.text, hit.evidence).to_lowercase();
            let count = terms
                .iter()
                .filter(|term| haystack.contains(**term))
                .count();
            if count == 0 && !terms.is_empty() {
                continue;
            }
            let old = |at: i64| !(0..86_400_000).contains(&now.saturating_sub(at));
            hit.last_known = old(hit.at);
            for c in citations.into_iter().chain(action_citations.into_values()) {
                hit.last_known |=
                    old(c.at) || !policy.enabled(&c.source) || !raw.exists([c.key])?;
            }
            hits.push((hit.project_id == scope.project_id, count, hit));
        }
        hits.sort_by_cached_key(|(exact, count, h)| {
            (
                Reverse(*exact),
                Reverse(*count),
                Reverse(h.at),
                h.id.clone(),
            )
        });
        Ok(hits.into_iter().map(|(_, _, h)| h).collect())
    }
}

// A replacement can carry forward content from its predecessor. Erase
// dependent successors too. Older history must never become current again.
fn remove_chain(tx: &Transaction, id: &str) -> Result<usize> {
    Ok(tx.execute(
        "WITH RECURSIVE chain(id) AS (
        SELECT ? UNION SELECT k.id FROM knowledge k JOIN chain ON k.replaces=chain.id
    ) DELETE FROM knowledge WHERE id IN chain",
        [id],
    )?)
}

pub(super) fn forget(tx: &Transaction, id: &str) -> Result<()> {
    if remove_chain(tx, id)? == 0 {
        return Err(Error::Conflict);
    }
    Ok(())
}

pub(super) fn purge(tx: &Transaction, scope: &Forget, policy: &Policy) -> Result<()> {
    let mut stmt = tx.prepare("SELECT data FROM knowledge")?;
    let mut remove = vec![];
    for row in stmt.query_map([], |r| r.get::<_, String>(0))? {
        let Record {
            hit,
            mut citations,
            action_citations,
        } = serde_json::from_str(&row?)?;
        citations.extend(action_citations.into_values());
        if matches!(scope, Forget::Project { id } if hit.project_id.as_ref() == Some(id))
            || matches!(scope, Forget::Time { start, end } if (*start..*end).contains(&hit.at))
            || citations.iter().any(|c| c.affected(scope, policy))
        {
            remove.push(hit.id);
        }
    }
    for id in remove {
        remove_chain(tx, &id)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::continuity::{Batch, Change, Control, Event};

    const T: i64 = 1_800_000_000_000;
    const LATE: i64 = T + 183 * 86_400_000;

    fn apply(store: &mut Store, change: Change, now: i64) -> Result<u64> {
        let generation = store.policy(now)?.generation;
        store.apply_control(Control { generation, change }, now)
    }

    fn fixture() -> (tempfile::TempDir, Store, Entry) {
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::open(root.path()).unwrap();
        apply(
            &mut store,
            Change::Source {
                source: "codex".into(),
                enabled: true,
                import_days: None,
            },
            T,
        )
        .unwrap();
        store
            .commit_batch(Batch {
                expected_policy_revision: 1,
                collected_at: T + 1,
                events: vec![Event {
                    at: T + 1,
                    source: "codex".into(),
                    native_id: "a".into(),
                    revision: "one".into(),
                    project_hints: vec!["studio".into()],
                    origins: ["test/render".into()].into(),
                    kind: "user".into(),
                    local_ref: "a".into(),
                    evidence: "Render on CPU".into(),
                    indivisible: false,
                }],
                ..Default::default()
            })
            .unwrap();
        let c = store.checkpoints().unwrap().pop().unwrap();
        let entry = Entry {
            id: "v1".into(),
            project_id: Some("studio".into()),
            kind: Kind::Decision,
            text: "CPU render".into(),
            evidence: "Review meeting".into(),
            confirmed: true,
            sources: vec![Reference {
                id: c.id,
                revision: c.revision,
                goal: None,
            }],
        };
        (root, store, entry)
    }

    fn scope() -> Scope {
        Scope {
            project_id: Some("studio".into()),
            ..Default::default()
        }
    }

    fn save(store: &mut Store, entry: Entry, replaces: Option<&str>, now: i64) -> Result<u64> {
        apply(
            store,
            Change::ConfirmKnowledge {
                entry,
                replaces: replaces.map(str::to_owned),
            },
            now,
        )
    }

    #[test]
    fn learning_cites_the_user_goal_through_restart_and_forgetting() {
        let (root, mut store, mut entry) = fixture();
        let goals = checkpoint::memory_goals(&store, Some("studio"), 1, T + 1).unwrap();
        assert_eq!(goals.len(), 1);
        entry.sources[0].goal = Some(goals[0].goal.clone());
        assert!(checkpoint::memory_goals(&store, Some("other"), 1, T + 1)
            .unwrap()
            .is_empty());
        assert!(checkpoint::memory_goals(&store, None, 2, T + 1).is_err());
        store
            .commit_batch(Batch {
                expected_policy_revision: 1,
                collected_at: T + 3,
                events: vec![Event {
                    at: T + 2,
                    source: "codex".into(),
                    native_id: "answer".into(),
                    revision: "two".into(),
                    project_hints: vec!["studio".into()],
                    origins: ["test/render".into()].into(),
                    kind: "user".into(),
                    local_ref: "a".into(),
                    evidence: "Go ahead".into(),
                    indivisible: false,
                }],
                ..Default::default()
            })
            .unwrap();
        assert!(save(&mut store, entry.clone(), None, T + 4).is_err());
        let retained = checkpoint::memory_goals(&store, Some("studio"), 1, T + 4).unwrap();
        assert_eq!(retained.len(), 2);
        assert_eq!(retained[1].goal.proof, goals[0].goal.proof);
        entry.sources[0].revision = store.checkpoints().unwrap()[0].revision;
        let mut forged = entry.clone();
        forged.sources[0].goal.as_mut().unwrap().proof.clear();
        assert!(save(&mut store, forged, None, T + 4).is_err());
        save(&mut store, entry, None, T + 5).unwrap();
        drop(store);
        let mut store = Store::open(root.path()).unwrap();
        let hits = store.lookup("", scope(), T + 6).unwrap();
        assert_eq!(hits[0].sources[0].at, T + 1);
        apply(
            &mut store,
            Change::Forget {
                scope: Forget::Time {
                    start: T + 1,
                    end: T + 2,
                },
            },
            T + 7,
        )
        .unwrap();
        assert!(store.lookup("", scope(), T + 8).unwrap().is_empty());
    }

    fn replaced_plan(
        background_exit: bool,
    ) -> (tempfile::TempDir, Store, Entry, checkpoint::Checkpoint) {
        let (_root, mut store, mut entry) = fixture();
        apply(
            &mut store,
            Change::Source {
                source: "missions".into(),
                enabled: true,
                import_days: None,
            },
            T + 1,
        )
        .unwrap();
        let event = |id: &str, project: &str| Event {
            at: T + 2,
            source: "missions".into(),
            native_id: id.into(),
            revision: "two".into(),
            project_hints: vec![project.into()],
            origins: ["test/render".into()].into(),
            kind: "plan".into(),
            local_ref: format!("/missions/{id}"),
            evidence: "CPU render".into(),
            indivisible: false,
        };
        let mut events = vec![
            event("a", "studio"),
            event("b", "studio"),
            event("c", "home"),
        ];
        if background_exit {
            events.push(Event {
                at: T + 3,
                kind: "exit".into(),
                revision: "three".into(),
                evidence: "Background exit".into(),
                origins: ["test/exit".into()].into(),
                ..event("a", "studio")
            });
        }
        store
            .commit_batch(Batch {
                events,
                expected_policy_revision: store.policy(T + 3).unwrap().revision,
                collected_at: T + 3,
                ..Default::default()
            })
            .unwrap();
        let original = mission(&store);
        entry.sources[0].id = original.id.clone();
        entry.sources[0].revision = original.revision;
        save(&mut store, entry.clone(), None, T + 3).unwrap();
        entry.sources.clear();
        entry.id = "v2".into();
        entry.text = "GPU render".into();
        save(&mut store, entry.clone(), Some("v1"), T + 4).unwrap();
        (_root, store, entry, original)
    }

    fn mission(store: &Store) -> checkpoint::Checkpoint {
        store
            .checkpoints()
            .unwrap()
            .into_iter()
            .find(|c| c.latest.local_ref == "/missions/a")
            .unwrap()
    }

    #[test]
    fn pin_keeps_replaced_plan_after_exit_but_new_plan_has_its_own_identity() {
        use crate::continuity::{export, rank::rank};
        let (_root, mut store, _, original) = replaced_plan(true);
        assert_eq!(original.latest.kind, "exit");
        assert_eq!(mission(&store).action.text, "GPU render");
        apply(
            &mut store,
            Change::Correct {
                id: original.id,
                edit: checkpoint::Correction::Pin { pinned: true },
            },
            T + 5,
        )
        .unwrap();
        let c = mission(&store);
        assert!(c.pinned && c.latest == original.latest);
        assert_eq!(c.action.text, "GPU render");
        let ranked = rank(&store.checkpoints().unwrap(), &Default::default(), T + 5);
        assert_eq!(
            serde_json::to_value(ranked).unwrap()["suggested"]["label"],
            "GPU render"
        );
        let preview = export::Pending::default()
            .preview_export(
                &store,
                export::Selection::Checkpoint {
                    id: c.id,
                    revision: c.revision,
                    policy_revision: store.policy(T + 5).unwrap().revision,
                },
                export::Target::Private,
                T + 5,
            )
            .unwrap();
        let preview = serde_json::to_value(preview).unwrap();
        let text = preview["payload"]["text"].as_str().unwrap();
        assert!(text.contains("GPU render") && !text.contains("CPU render"));
        let mut event = store
            .events()
            .unwrap()
            .into_iter()
            .find(|e| e.local_ref == "/missions/a" && e.kind == "plan")
            .unwrap();
        // Replace the action and prune the cited revision before raw expiry.
        for n in 6..18 {
            event.at = T + n;
            event.revision = n.to_string();
            event.origins = ["test/repeated".into()].into();
            store
                .commit_batch(Batch {
                    expected_policy_revision: store.policy(event.at).unwrap().revision,
                    collected_at: event.at,
                    events: vec![event.clone()],
                    ..Default::default()
                })
                .unwrap();
            assert_eq!(mission(&store).action.text, "CPU render");
        }
        store
            .commit_batch(Batch {
                expected_policy_revision: store.policy(LATE).unwrap().revision,
                collected_at: LATE,
                ..Default::default()
            })
            .unwrap();
        assert!(store.events().unwrap().is_empty());
        apply(
            &mut store,
            Change::Forget {
                scope: Forget::Time {
                    start: T + 2,
                    end: T + 3,
                },
            },
            LATE + 1,
        )
        .unwrap();
        assert!(!store
            .db
            .prepare("SELECT 1 FROM knowledge")
            .unwrap()
            .exists([])
            .unwrap());
        assert_eq!(mission(&store).action.text, "CPU render");
    }

    #[test]
    fn replacement_projects_only_the_cited_step_and_disappears_on_forget() {
        use crate::continuity::{checkpoint::Correction, export};
        let (_root, mut store, mut entry, original) = replaced_plan(false);
        let id = original.id.clone();
        let correct = |store: &mut Store, at, edit| {
            apply(
                store,
                Change::Correct {
                    id: id.clone(),
                    edit,
                },
                at,
            )
            .unwrap();
        };
        correct(
            &mut store,
            T + 4,
            Correction::Waiting {
                text: "Approval".into(),
            },
        );
        entry.id = "v3".into();
        entry.text = "Farm render".into();
        save(&mut store, entry, Some("v2"), T + 5).unwrap();
        assert_eq!(mission(&store).action.text, "CPU render");
        correct(
            &mut store,
            T + 5,
            Correction::Waiting {
                text: String::new(),
            },
        );
        correct(
            &mut store,
            T + 6,
            Correction::Replace {
                text: "CPU render".into(),
            },
        );
        assert_eq!(mission(&store).action.kind, "correction");
        correct(
            &mut store,
            T + 6,
            Correction::Replace {
                text: String::new(),
            },
        );
        let c = mission(&store);
        assert!(c.latest == original.latest);
        assert_eq!(c.action.text, "Farm render");
        assert!(c.unfinished.as_ref() == Some(&c.action));
        assert_eq!(c.action.provenance, "userConfirmed");
        assert_eq!(c.action.local_ref, "v3");
        assert_eq!(c.action.at, T + 5);
        let others = store
            .checkpoints()
            .unwrap()
            .into_iter()
            .filter(|c| c.id != id && c.latest.source == "missions")
            .collect::<Vec<_>>();
        assert_eq!(others.len(), 2);
        for other in others {
            assert_eq!(other.action.text, "CPU render");
        }
        let mut pending = export::Pending::default();
        let preview = pending
            .preview_export(
                &store,
                export::Selection::Checkpoint {
                    id: id.clone(),
                    revision: c.revision,
                    policy_revision: store.policy(T + 6).unwrap().revision,
                },
                export::Target::Private,
                T + 6,
            )
            .unwrap();
        let payload = serde_json::to_value(preview).unwrap();
        let text = payload["payload"]["text"].as_str().unwrap();
        assert!(text.contains("Farm render") && !text.contains("CPU render"));
        apply(
            &mut store,
            Change::ForgetKnowledge { id: "v3".into() },
            T + 7,
        )
        .unwrap();
        assert!(mission(&store).action == original.action);
        assert!(pending
            .confirm_export(
                &store,
                payload["token"].as_str().unwrap(),
                &export::Target::Private,
                T + 7
            )
            .is_err());
        assert!(!store
            .db
            .prepare("SELECT 1 FROM checkpoints WHERE data LIKE '%Farm render%'")
            .unwrap()
            .exists([])
            .unwrap());
    }

    #[test]
    fn return_after_six_months() {
        let (root, mut store, entry) = fixture();
        save(&mut store, entry, None, T + 2).unwrap();
        assert!(!store.lookup("render", scope(), T + 2).unwrap()[0].last_known);
        drop(store);
        let mut store = Store::open(root.path()).unwrap();
        store
            .commit_batch(Batch {
                expected_policy_revision: store.policy(LATE).unwrap().revision,
                collected_at: LATE,
                ..Default::default()
            })
            .unwrap();
        let old = store
            .lookup("render", scope(), LATE)
            .unwrap()
            .pop()
            .unwrap();
        assert!(old.last_known);
        assert!(store.events().unwrap().is_empty());
        assert!(store
            .checkpoints()
            .unwrap()
            .iter()
            .any(|c| c.id == old.sources[0].id));
        assert_eq!(old.evidence, "Review meeting");
        apply(
            &mut store,
            Change::Exclusion {
                origin: "test".into(),
                excluded: true,
            },
            LATE + 1,
        )
        .unwrap();
        assert!(store.lookup("", scope(), LATE + 1).unwrap().is_empty());
    }

    #[test]
    fn supersede_and_forget() {
        let (_root, mut store, mut entry) = fixture();
        save(&mut store, entry.clone(), None, T + 2).unwrap();
        entry.id = "v2".into();
        entry.text = "GPU render".into();
        entry.sources.clear();
        save(&mut store, entry.clone(), Some("v1"), T + 3).unwrap();
        let hits = store.lookup("render", scope(), T + 4).unwrap();
        assert_eq!(
            hits.iter().map(|h| h.id.as_str()).collect::<Vec<_>>(),
            ["v2"]
        );
        assert_eq!(hits[0].replaces.as_deref(), Some("v1"));
        assert!(store.lookup("CPU", scope(), T + 4).unwrap().is_empty());
        let history = || Scope {
            history: true,
            ..scope()
        };
        assert_eq!(store.lookup("", history(), T + 4).unwrap()[0].id, "v1");
        entry.id = "v1".into();
        assert!(save(&mut store, entry.clone(), Some("v2"), T + 4).is_err());
        entry.id = "v3".into();
        assert!(save(&mut store, entry.clone(), Some("v1"), T + 4).is_err());
        entry.project_id = None;
        assert!(save(&mut store, entry.clone(), Some("v2"), T + 4).is_err());
        entry.confirmed = false;
        assert!(save(&mut store, entry, None, T + 4).is_err());
        apply(
            &mut store,
            Change::Forget {
                scope: super::super::Scope::Origin {
                    origin: "test/render".into(),
                },
            },
            T + 5,
        )
        .unwrap();
        assert!(store.lookup("", scope(), T + 5).unwrap().is_empty());
        assert!(store.lookup("", history(), T + 5).unwrap().is_empty());
    }

    #[test]
    fn forget_relinked_stream_after_revision_pruning() {
        let (_root, mut store, entry) = fixture();
        let id = entry.sources[0].id.clone();
        save(&mut store, entry, None, T + 2).unwrap();
        let mut event = store.events().unwrap().pop().unwrap();
        for n in 3..15 {
            event.at = T + n;
            event.revision = n.to_string();
            store
                .commit_batch(Batch {
                    expected_policy_revision: store.policy(event.at).unwrap().revision,
                    collected_at: event.at,
                    events: vec![event.clone()],
                    ..Default::default()
                })
                .unwrap();
        }
        apply(
            &mut store,
            Change::Correct {
                id,
                edit: checkpoint::Correction::Relink {
                    project_id: "moved".into(),
                },
            },
            LATE,
        )
        .unwrap();
        assert!(store.events().unwrap().is_empty());
        apply(
            &mut store,
            Change::Forget {
                scope: Forget::Project { id: "moved".into() },
            },
            LATE + 1,
        )
        .unwrap();
        assert!(store.lookup("", scope(), LATE + 1).unwrap().is_empty());
    }

    #[test]
    fn migration_and_stale_citation_roll_back() {
        let (root, store, mut entry) = fixture();
        store
            .db
            .execute_batch("DROP TABLE schedule; DROP TABLE drafts; DROP TABLE receipts; DROP TABLE grants; DROP TABLE knowledge; PRAGMA user_version=1;")
            .unwrap();
        drop(store);
        let mut store = Store::open(root.path()).unwrap();
        save(&mut store, entry.clone(), None, T + 2).unwrap();
        entry.id = "new".into();
        entry.sources[0].revision += 1;
        assert!(save(&mut store, entry, Some("v1"), T + 3).is_err());
        assert_eq!(store.lookup("", scope(), T + 4).unwrap()[0].id, "v1");
        store.db.execute("DELETE FROM events", []).unwrap();
        assert!(store.lookup("", scope(), T + 4).unwrap()[0].last_known);
    }

    #[test]
    fn forget_affected_only_and_never_revive_history() {
        for scope_to_erase in [
            Forget::Project {
                id: "studio".into(),
            },
            Forget::Time {
                start: T + 1,
                end: T + 2,
            },
        ] {
            let (_root, mut store, mut entry) = fixture();
            entry.project_id = None;
            save(&mut store, entry.clone(), None, T + 2).unwrap();
            entry.id = "keep".into();
            entry.sources.clear();
            save(&mut store, entry.clone(), None, T + 3).unwrap();
            apply(
                &mut store,
                Change::Forget {
                    scope: scope_to_erase,
                },
                LATE,
            )
            .unwrap();
            let hits = store.lookup("", scope(), LATE).unwrap();
            assert_eq!(hits.len(), 1);
            assert_eq!(hits[0].id, "keep");
            entry.id = "v2".into();
            save(&mut store, entry, Some("keep"), LATE + 1).unwrap();
            apply(
                &mut store,
                Change::ForgetKnowledge { id: "v2".into() },
                LATE + 2,
            )
            .unwrap();
            assert!(store.lookup("", scope(), LATE + 2).unwrap().is_empty());
            assert_eq!(
                store
                    .lookup(
                        "",
                        Scope {
                            history: true,
                            ..scope()
                        },
                        LATE + 2
                    )
                    .unwrap()[0]
                    .id,
                "keep"
            );
        }
    }

    #[test]
    fn explicit_scope_and_ordering() {
        let (_root, mut store, mut entry) = fixture();
        entry.sources.clear();
        for (i, (id, project, text)) in [
            ("all", None, "GPU render"),
            ("here", Some("studio"), "render"),
            ("more", Some("studio"), "GPU render"),
            ("new", Some("studio"), "render"),
            ("other", Some("home"), "GPU render"),
        ]
        .into_iter()
        .enumerate()
        {
            entry.id = id.into();
            entry.project_id = project.map(str::to_owned);
            entry.text = text.into();
            save(&mut store, entry.clone(), None, T + 2 + i as i64).unwrap();
        }
        let ids = |scope| {
            store
                .lookup("Render gpu", scope, T + 9)
                .unwrap()
                .into_iter()
                .map(|h| h.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(ids(scope()), ["more", "new", "here", "all"]);
        assert_eq!(
            ids(Scope {
                cross_project: true,
                ..scope()
            }),
            ["more", "new", "here", "other", "all"]
        );
    }
}
