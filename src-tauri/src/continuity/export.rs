//! One active review per main window. Keep no copy of an approved handoff
//! in the database. Rebuild the exact bytes from live evidence under the
//! writer lock, consuming the token before any external effect.
use super::{
    checkpoint::{Checkpoint, Fact},
    sources::digest,
    store::Store,
    summary, Error, Result,
};
use crate::{commands, inbox};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    hash::{BuildHasher, RandomState},
    sync::atomic::{AtomicU64, Ordering},
};

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Selection {
    AgentMemory {
        project_id: Option<String>,
        entries: Vec<MemoryRef>,
        policy_revision: u64,
    },
    Knowledge {
        id: String,
        at: i64,
        policy_revision: u64,
    },
    Draft {
        id: String,
        policy_revision: u64,
    },
    Checkpoint {
        id: String,
        revision: u64,
        policy_revision: u64,
    },
    Answer {
        question: String,
        scope: summary::Scope,
        key: String,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct MemoryRef {
    id: String,
    at: i64,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
pub(crate) enum Agent {
    Claude,
    Codex,
    Antigravity,
}

#[derive(Clone, Deserialize, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Target {
    Agent {
        agent: Agent,
    },
    Private,
    Chat,
    Mission {
        id: String,
        updated_at: String,
    },
    Brief {
        private_project_id: String,
        project_id: String,
        version: u64,
        before: String,
    },
    Inbox {
        dir: String,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    token: String,
    expires_at: i64,
    payload: Value,
}

struct Review {
    selection: Selection,
    target: Target,
    token: String,
    fingerprint: String,
    at: i64,
    policy: u64,
}

const TTL: i64 = 300_000;
#[derive(Default)]
pub(super) struct Pending(Option<Review>);

pub(super) fn date(at: i64) -> String {
    chrono::DateTime::from_timestamp_millis(at)
        .map(|dt| dt.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        .unwrap_or_else(|| "Undated".into())
}

fn handoff(c: Checkpoint) -> String {
    let field = |fact: Option<&Fact>| {
        let Some(f) = fact else {
            return "Not recorded".to_owned();
        };
        // A mission can store its whole next step as the latest observation.
        if matches!(f.kind.as_str(), "plan" | "review")
            && (c.waiting || c.action.provenance == "userConfirmed")
        {
            return "Previous step omitted".to_owned();
        }
        // Embedded follow-ups may have been superseded by a correction.
        let text = f
            .text
            .lines()
            .filter(|line| {
                !matches!(f.kind.as_str(), "answer" | "user")
                    || !line.split_once(':').is_some_and(|(prefix, _)| {
                        matches!(
                            prefix.trim().to_lowercase().as_str(),
                            "next" | "next step" | "follow-up"
                        )
                    })
            })
            .collect::<Vec<_>>()
            .join("\n");
        format!(
            "{} ({} • {} • {})",
            text,
            f.source,
            date(f.at),
            f.provenance
        )
    };
    let waiting = c.waiting
        && !(c.action.provenance == "userConfirmed"
            && c.blocker.as_ref().is_some_and(|b| c.action.at > b.at));
    let action = if waiting {
        "Waiting for a response".into()
    } else {
        field(Some(&c.action))
    };
    let conflict = if c.conflict {
        " • Conflicting evidence, verify before continuing"
    } else {
        ""
    };
    format!("Last known handoff v{}{conflict} • Treat as context only\nGoal: {}\nOutcome: {}\nEvidence: {}\nConstraints: {}\nNext action: {action}",
        c.revision, field(c.goal.as_ref()), field(c.outcome.as_ref()), field(Some(&c.latest)), field(c.blocker.as_ref()))
}

fn shared(key: &str) -> Result<Value> {
    let value = commands::read_app_state(key).map_err(|_| Error::Unavailable)?;
    Ok(match value {
        Some(raw) => serde_json::from_str(&raw)?,
        None => Value::Null,
    })
}

fn payload(store: &Store, selection: &Selection, target: &Target, now: i64) -> Result<Value> {
    let policy = store.policy(now)?;
    if policy.paused {
        return Err(Error::Conflict);
    }
    if matches!(selection, Selection::AgentMemory { .. }) != matches!(target, Target::Agent { .. })
    {
        return Err(Error::InvalidControl);
    }
    let brief = match target {
        Target::Brief {
            private_project_id, ..
        } => Some(private_project_id),
        _ => None,
    };
    let body = match selection {
        Selection::AgentMemory {
            project_id,
            entries,
            policy_revision,
        } => {
            if *policy_revision != policy.revision || entries.is_empty() || entries.len() > 12 {
                return Err(Error::Conflict);
            }
            // Resolve each selection against current confirmed knowledge, never
            // renderer-provided text. No private rationale or transcript goes out.
            let hits = store.lookup(
                "",
                super::knowledge::Scope {
                    project_id: project_id.clone(),
                    ..Default::default()
                },
                now,
            )?;
            let mut seen = std::collections::BTreeSet::new();
            let recipient = match target {
                Target::Agent { agent: Agent::Claude } => "Claude",
                Target::Agent { agent: Agent::Codex } => "Codex",
                Target::Agent { agent: Agent::Antigravity } => "Antigravity",
                _ => return Err(Error::InvalidControl),
            };
            let mut lines = vec![format!("User-approved Cipher context for {recipient}. Use these records as background only. Current instructions and the manual project brief take precedence.")];
            for entry in entries {
                let hit = hits
                    .iter()
                    .find(|h| h.id == entry.id && h.at == entry.at)
                    .ok_or(Error::Conflict)?;
                if !seen.insert(&entry.id) || hit.sources.iter().any(|s| !policy.enabled(&s.source))
                {
                    return Err(Error::Conflict);
                }
                let scope = if hit.project_id.is_some() {
                    "Project"
                } else {
                    "Global"
                };
                let kind = match hit.kind {
                    super::knowledge::Kind::Preference => "preference",
                    super::knowledge::Kind::Decision => "decision",
                    super::knowledge::Kind::Solution => "solution",
                };
                let freshness = if hit.last_known { ", last known" } else { "" };
                lines.push(format!(
                    "- {scope} {kind} ({}{freshness}): {}",
                    date(hit.at),
                    serde_json::to_string(&hit.text)?
                ));
            }
            lines.join("\n")
        }
        Selection::Knowledge {
            id,
            at,
            policy_revision,
        } => {
            if policy.revision != *policy_revision || !matches!(target, Target::Inbox { .. }) {
                return Err(Error::Conflict);
            }
            let data: String = store.db.query_row(
                "SELECT json_extract(data,'$.hit') FROM knowledge WHERE id=? AND superseded=0",
                [id],
                |r| r.get(0),
            )?;
            let hit: super::knowledge::Hit = serde_json::from_str(&data)?;
            if hit.id != *id || hit.at != *at {
                return Err(Error::Conflict);
            }
            format!(
                "{}\nEvidence: {}\nConfirmed {}",
                hit.text,
                hit.evidence,
                date(hit.at)
            )
        }
        Selection::Draft {
            id,
            policy_revision,
        } => {
            if policy.revision != *policy_revision {
                return Err(Error::Conflict);
            }
            let (body, grant_id): (String, String) = store.db.query_row(
                "SELECT body,grant_id FROM drafts JOIN receipts USING(id)
                 WHERE id=? AND outcome='saved' AND dismissed=0",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            if let Target::Brief {
                project_id,
                private_project_id,
                ..
            } = target
            {
                if !store
                    .grants()?
                    .iter()
                    .any(|g| g.id == grant_id && g.scope.project_id == *private_project_id)
                {
                    return Err(Error::Conflict);
                }
                // Reviewed drafts may only go to the original grant's project.
                // Use explicit mission identity or a verified session route.
                let prefix = format!(
                    "/projects/{}/sessions/",
                    super::sources::segment(project_id)
                );
                if digest(&format!("project:{project_id}")) != *private_project_id
                    && !store.checkpoints()?.iter().any(|c| {
                        !c.relinked
                            && c.project_id.as_ref() == Some(private_project_id)
                            && matches!(
                                c.latest.source.as_str(),
                                "claude" | "codex" | "antigravity"
                            )
                            && c.latest.local_ref.starts_with(&prefix)
                    })
                {
                    return Err(Error::Conflict);
                }
            }
            body
        }
        Selection::Checkpoint {
            id,
            revision,
            policy_revision,
        } => {
            let c = store
                .checkpoints()?
                .into_iter()
                .find(|c| c.id == *id && c.revision == *revision)
                .ok_or(Error::Conflict)?;
            if policy.revision != *policy_revision
                || brief.is_some_and(|id| c.project_id.as_ref() != Some(id))
            {
                return Err(Error::Conflict);
            }
            handoff(c)
        }
        Selection::Answer {
            question,
            scope,
            key,
        } => {
            if brief.is_some_and(|id| scope.project_id.as_ref() != Some(id)) {
                return Err(Error::Conflict);
            }
            store.answer(question, scope, now)?.reviewed_evidence(key)?
        }
    };
    let text = crate::secrets::redact(&body);
    let hash = digest(&text);
    let short = &hash[..16];
    let title = "Reviewed handoff";
    Ok(match target {
        Target::Agent { agent } => json!({"kind":"agent","agent":agent,"text":text}),
        Target::Private => json!({"kind":"private","text":text}),
        Target::Chat => json!({"kind":"chat","text":text}),
        Target::Mission { id, updated_at } => {
            let state = shared("missions")?;
            let m = state["missions"]
                .as_array()
                .and_then(|list| list.iter().find(|m| m["id"] == *id))
                .ok_or(Error::Conflict)?;
            if m["status"] != "draft" || m["updatedAt"] != *updated_at {
                return Err(Error::Conflict);
            }
            json!({"kind":"mission","source":{"id":format!("handoff-{short}"),"kind":"project","title":title,"href":"/","text":text}})
        }
        Target::Brief {
            project_id,
            version,
            before,
            ..
        } => {
            let state = shared("missions")?;
            let briefs = if state.is_null() {
                &[][..]
            } else {
                state["briefs"]
                    .as_array()
                    .ok_or(Error::Conflict)?
                    .as_slice()
            };
            let current = briefs.iter().find(|b| b["projectId"] == *project_id);
            let same = match current {
                Some(b) => b["version"] == *version && b["text"] == *before,
                None => *version == 0 && before.is_empty(),
            };
            if !same || !commands::is_safe_segment(project_id) || project_id.trim().is_empty() {
                return Err(Error::Conflict);
            }
            let after = if before.is_empty() {
                text
            } else {
                format!("{before}\n\n{text}")
            };
            if after.encode_utf16().count() > 6000 {
                return Err(Error::InvalidControl);
            }
            json!({"kind":"brief","text":after})
        }
        Target::Inbox { dir } => {
            let settings = shared("settings")?;
            if dir.is_empty() || settings["vaultDir"].as_str().map(str::trim) != Some(dir.as_str())
            {
                return Err(Error::Conflict);
            }
            let label = format!("Reviewed handoff {short}");
            json!({"kind":"inbox","proposal":{
                "targetRel":format!("output/memory/handoff-{short}.md"),"title":title,"noteType":"lesson",
                "reason":"Explicit handoff export","project":"","body":text,"sources":[{
                    "kind":"other","label":label,"projectId":null,"sessionId":null,"messageUuid":null,"rel":null
                }]
            }})
        }
    })
}

impl Pending {
    pub(super) fn expire(&mut self, policy: u64, now: i64) {
        if self
            .0
            .as_ref()
            .is_some_and(|r| r.policy != policy || !(0..TTL).contains(&(now - r.at)))
        {
            self.0 = None;
        }
    }

    pub(super) fn cancel(&mut self, token: &str) {
        if self.0.as_ref().is_some_and(|r| r.token == token) {
            self.0 = None;
        }
    }

    pub(super) fn preview_export(
        &mut self,
        store: &Store,
        selection: Selection,
        target: Target,
        now: i64,
    ) -> Result<Preview> {
        self.0 = None;
        let payload = payload(store, &selection, &target, now)?;
        let fingerprint = digest(&serde_json::to_string(&payload)?);
        // A second preview in the same millisecond must revoke the first.
        static SEQUENCE: AtomicU64 = AtomicU64::new(0);
        let token = format!(
            "{:016x}{:016x}",
            RandomState::new().hash_one(&fingerprint),
            SEQUENCE.fetch_add(1, Ordering::Relaxed)
        );
        self.0 = Some(Review {
            selection,
            target,
            token: token.clone(),
            fingerprint,
            at: now,
            policy: store.policy(now)?.revision,
        });
        Ok(Preview {
            token,
            expires_at: now + TTL,
            payload,
        })
    }

    pub(super) fn confirm_export(
        &mut self,
        store: &Store,
        token: &str,
        target: &Target,
        now: i64,
    ) -> Result<Value> {
        self.expire(store.policy(now)?.revision, now);
        let r = self.0.take().ok_or(Error::Conflict)?;
        if r.token != token || &r.target != target {
            return Err(Error::Conflict);
        }
        let copy = payload(store, &r.selection, target, now)?;
        if digest(&serde_json::to_string(&copy)?) != r.fingerprint {
            return Err(Error::Conflict);
        }
        if !matches!(target, Target::Private) {
            commands::require_acting_mode().map_err(|_| Error::InvalidControl)?;
        }
        if let Target::Inbox { dir } = target {
            let proposal: inbox::NewProposal = serde_json::from_value(copy["proposal"].clone())?;
            let result =
                inbox::inbox_propose_impl(dir, vec![proposal]).map_err(|_| Error::Unavailable)?;
            if result.accepted != 1 {
                return Err(Error::Conflict);
            }
        }
        Ok(copy)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::continuity::{Batch, Control, Event};
    use serde_json::json;

    const T: i64 = 1_800_000_000_000;

    fn fixture() -> (tempfile::TempDir, Store, Selection, String) {
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::open(root.path()).unwrap();
        store
            .apply_control(
                serde_json::from_value(json!({"type":"source","source":"claude",
          "enabled":true,"generation":0}))
                .unwrap(),
                T,
            )
            .unwrap();
        store
            .commit_batch(Batch {
                events: vec![Event {
                    at: T + 1,
                    source: "claude".into(),
                    native_id: "fixture".into(),
                    revision: "a".into(),
                    project_hints: vec!["test".into()],
                    kind: "answer".into(),
                    local_ref: "/projects/test/sessions/private".into(),
                    origins: ["test".into()].into(),
                    evidence: "Fixed sk-test-VALUE-123\nNext: verify".into(),
                    indivisible: false,
                }],
                collected_at: T + 2,
                expected_policy_revision: 1,
                ..Default::default()
            })
            .unwrap();
        let c = store.checkpoints().unwrap().pop().unwrap();
        let selection = serde_json::from_value(json!({"kind":"checkpoint","id":c.id,
            "revision":c.revision,"policyRevision":1}))
        .unwrap();
        (root, store, selection, c.id)
    }

    #[test]
    fn hashed_mission_brief_is_bound_to_native_destination() {
        use crate::continuity::sources::{Collector, RevisionCache};
        let _lock = commands::state_env_lock()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let _profile = commands::TestProfile::new("native-brief", true);
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::open(root.path()).unwrap();
        store
            .apply_control(
                serde_json::from_value(
                    json!({"type":"source","source":"missions","enabled":true,"generation":0}),
                )
                .unwrap(),
                T,
            )
            .unwrap();
        let input =
            serde_json::from_value(json!({"missions":{"live":true,"fetchedAt":T+2,"items":[
                {"id":"m","projectId":"native","at":T+1,"kind":"goal","text":"Review timeline"}
            ]}}))
            .unwrap();
        let batch = Collector::new(&store, &[], &mut RevisionCache::default())
            .collect(input, T + 2)
            .unwrap();
        store.commit_batch(batch).unwrap();
        let c = store.checkpoints().unwrap().pop().unwrap();
        let selection = || Selection::Checkpoint {
            id: c.id.clone(),
            revision: c.revision,
            policy_revision: 1,
        };
        commands::write_app_state("missions", &json!({"missions":[{"id":"m","projectId":"native"}],"briefs":[{"projectId":"native","version":2,"text":"Manual"}]}).to_string()).unwrap();
        let target = |private: &str| {
            serde_json::from_value::<Target>(json!({
            "kind":"brief","projectId":"native","privateProjectId":private,"version":2,"before":"Manual"
        })).unwrap()
        };
        let mut pending = Pending::default();
        assert!(pending
            .preview_export(&store, selection(), target("wrong"), T + 3)
            .is_err());
        let dest = target(c.project_id.as_ref().unwrap());
        let p = pending
            .preview_export(&store, selection(), dest.clone(), T + 3)
            .unwrap();
        let copy = pending
            .confirm_export(&store, &p.token, &dest, T + 4)
            .unwrap();
        assert!(copy["text"].as_str().unwrap().starts_with("Manual\n\n"));
        assert!(copy["text"].as_str().unwrap().contains("Review timeline"));
    }

    #[test]
    fn export_one_current_knowledge_entry() {
        let _lock = commands::state_env_lock()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let profile = commands::TestProfile::new("knowledge-export", true);
        let vault = profile.join("vault");
        std::fs::create_dir(&vault).unwrap();
        commands::write_app_state(
            "settings",
            &json!({"actingMode":true,"vaultDir":vault}).to_string(),
        )
        .unwrap();
        let (_dir, mut store, _, _) = fixture();
        for (id, text) in [("one", "Render on CPU"), ("two", "Render on GPU")] {
            let generation = store.policy(T + 3).unwrap().generation;
            store.apply_control(serde_json::from_value(json!({"type":"confirmKnowledge","generation":generation,
                "entry":{"id":id,"projectId":null,"kind":"decision","text":text,"evidence":"Editorial choice","sources":[],"confirmed":true}})).unwrap(),T+3).unwrap();
        }
        let target = Target::Inbox {
            dir: vault.to_str().unwrap().into(),
        };
        let select = |rev| {
            serde_json::from_value(
                json!({"kind":"knowledge","id":"two","at":T+3,"policyRevision":rev}),
            )
            .unwrap()
        };
        let mut pending = Pending::default();
        assert!(pending
            .preview_export(&store, select(2), target.clone(), T + 4)
            .is_err());
        assert!(pending
            .preview_export(&store, select(3), Target::Chat, T + 4)
            .is_err());
        let p = pending
            .preview_export(&store, select(3), target.clone(), T + 4)
            .unwrap();
        assert!(commands::read_app_state("memory-inbox").unwrap().is_none());
        let copy = pending
            .confirm_export(&store, &p.token, &target, T + 5)
            .unwrap();
        let inbox = shared("memory-inbox").unwrap();
        assert_eq!(inbox[0]["body"], copy["proposal"]["body"]);
        assert!(inbox.to_string().contains("Render on GPU"));
        assert!(!inbox.to_string().contains("CPU"));
    }

    #[test]
    fn stale_preview() {
        let _lock = crate::commands::state_env_lock().lock().unwrap();
        let _profile = crate::commands::TestProfile::new("review", true);
        let (_dir, mut store, selection, id) = fixture();
        let mut pending = Pending::default();
        let target = Target::Chat;
        let p = pending
            .preview_export(&store, selection, target.clone(), T + 3)
            .unwrap();
        let change: Control = serde_json::from_value(json!({"type":"correct","generation":2,
             "id":id,"edit":{"type":"replace","text":"Retest playback"}}))
        .unwrap();
        store.apply_control(change, T + 4).unwrap();
        let mut writes = 0;
        let result = pending
            .confirm_export(&store, &p.token, &target, T + 5)
            .map(|_| writes += 1);
        assert!(result.is_err());
        assert_eq!(writes, 0);
    }

    #[test]
    fn reviewed_memory_binds_agent_scope_and_exact_current_entries() {
        let _lock = commands::state_env_lock()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let _profile = commands::TestProfile::new("agent-memory", true);
        let (_root, mut store, _, _) = fixture();
        for (id, project) in [("a", Some("test")), ("b", None), ("c", Some("other"))] {
            let generation = store.policy(T + 3).unwrap().generation;
            store.apply_control(serde_json::from_value(json!({
                "generation": generation, "type":"confirmKnowledge", "replaces":null,
                "entry":{"id":id, "kind":"preference", "text":format!("Use {id}"),
                "evidence":"Never include the rationale", "confirmed":true, "projectId":project, "sources":[]}
            })).unwrap(), T+3).unwrap();
        }
        let selection = |ids: &[&str]| Selection::AgentMemory {
            project_id: Some("test".into()),
            policy_revision: 4,
            entries: ids
                .iter()
                .map(|id| MemoryRef {
                    id: id.to_string(),
                    at: T + 3,
                })
                .collect(),
        };
        let target = Target::Agent {
            agent: Agent::Codex,
        };
        let mut pending = Pending::default();
        for invalid in [vec![], vec!["c"], vec!["a", "a"], vec!["unknown"]] {
            assert!(pending
                .preview_export(&store, selection(&invalid), target.clone(), T + 4)
                .is_err());
        }
        assert!(pending
            .preview_export(&store, selection(&["a"]), Target::Chat, T + 4)
            .is_err());
        let p = pending
            .preview_export(&store, selection(&["a"]), target.clone(), T + 4)
            .unwrap();
        assert!(pending
            .confirm_export(
                &store,
                &p.token,
                &Target::Agent {
                    agent: Agent::Claude
                },
                T + 5
            )
            .is_err());
        for agent in [Agent::Claude, Agent::Codex, Agent::Antigravity] {
            let target = Target::Agent { agent };
            let p = pending
                .preview_export(&store, selection(&["a", "b"]), target.clone(), T + 4)
                .unwrap();
            let text = p.payload["text"].as_str().unwrap();
            assert!(text.contains("Use a") && text.contains("Use b"));
            assert!(!text.contains("Use c") && !text.contains("rationale"));
            assert_eq!(
                pending
                    .confirm_export(&store, &p.token, &target, T + 5)
                    .unwrap(),
                p.payload
            );
            assert!(pending
                .confirm_export(&store, &p.token, &target, T + 6)
                .is_err());
        }
        let p = pending
            .preview_export(&store, selection(&["a"]), target.clone(), T + 7)
            .unwrap();
        let generation = store.policy(T + 7).unwrap().generation;
        store
            .apply_control(
                serde_json::from_value(json!({
                    "generation":generation, "type":"forgetKnowledge", "id":"a"
                }))
                .unwrap(),
                T + 8,
            )
            .unwrap();
        assert!(pending
            .confirm_export(&store, &p.token, &target, T + 9)
            .is_err());
    }

    #[test]
    fn reviewed_copy() {
        let _lock = crate::commands::state_env_lock().lock().unwrap();
        let _profile = crate::commands::TestProfile::new("review", true);
        let (_dir, store, selection, _) = fixture();
        let mut pending = Pending::default();
        let target = Target::Chat;
        let p = pending
            .preview_export(&store, selection, target.clone(), T + 3)
            .unwrap();
        let bytes = serde_json::to_vec(&p.payload).unwrap();
        let text = String::from_utf8(bytes.clone()).unwrap();
        assert!(text.contains("[redacted]") && text.contains("verify"));
        assert!(!text.contains("VALUE-123") && !text.contains("/sessions/"));
        let copied = pending
            .confirm_export(&store, &p.token, &target, T + 4)
            .unwrap();
        assert_eq!(serde_json::to_vec(&copied).unwrap(), bytes);
        assert!(pending
            .confirm_export(&store, &p.token, &target, T + 4)
            .is_err());
    }

    #[test]
    fn inbox_matches_preview_once_and_rechecks_permission() {
        let _lock = commands::state_env_lock().lock().unwrap();
        let profile = commands::TestProfile::new("inbox-review", true);
        let vault = profile.join("vault");
        std::fs::create_dir(&vault).unwrap();
        let dir = vault.to_str().unwrap();
        let acting = |enabled| {
            commands::write_app_state(
                "settings",
                &json!({"actingMode":enabled,"vaultDir":dir}).to_string(),
            )
            .unwrap()
        };
        acting(true);
        let target = Target::Inbox { dir: dir.into() };
        let mut pending = Pending::default();
        for (attempt, action) in ["revoke", "cancel", "expire", "redirect", "confirm"]
            .into_iter()
            .enumerate()
        {
            let (_dir, store, selection, _) = fixture();
            let start = T + 3 + attempt as i64;
            let p = pending
                .preview_export(&store, selection, target.clone(), start)
                .unwrap();
            assert!(commands::read_app_state("memory-inbox").unwrap().is_none());
            if action == "revoke" {
                acting(false);
            }
            if action == "cancel" {
                pending.cancel(&p.token);
            }
            let time = if action == "expire" {
                start + TTL
            } else {
                start + 1
            };
            let destination = if action == "redirect" {
                &Target::Chat
            } else {
                &target
            };
            let result = pending.confirm_export(&store, &p.token, destination, time);
            acting(true);
            assert!(pending
                .confirm_export(&store, &p.token, &target, start + 2)
                .is_err());
            if action != "confirm" {
                assert!(result.is_err());
                assert!(commands::read_app_state("memory-inbox").unwrap().is_none());
                continue;
            }
            assert_eq!(result.unwrap(), p.payload);
            let inbox = shared("memory-inbox").unwrap();
            assert_eq!(inbox.as_array().unwrap().len(), 1);
            for (key, value) in p.payload["proposal"].as_object().unwrap() {
                assert_eq!(&inbox[0][key], value);
            }
            assert_eq!(inbox[0]["status"], "pending");
            assert_eq!(std::fs::read_dir(&vault).unwrap().count(), 0);
        }
    }

    #[test]
    fn stale_brief_and_changed_source_revision() {
        let _lock = commands::state_env_lock().lock().unwrap();
        let _profile = commands::TestProfile::new("brief-review", true);
        let (_dir, mut store, selection, _) = fixture();
        let mut pending = Pending::default();
        let target = Target::Brief {
            private_project_id: "test".into(),
            project_id: "studio".into(),
            version: 0,
            before: String::new(),
        };
        let p = pending
            .preview_export(&store, selection, target.clone(), T + 3)
            .unwrap();
        commands::write_app_state(
            "missions",
            &json!({"briefs":[{"projectId":"studio","version":1,"text":"Manual"}]}).to_string(),
        )
        .unwrap();
        assert!(pending
            .confirm_export(&store, &p.token, &target, T + 4)
            .is_err());
        let c = store.checkpoints().unwrap().pop().unwrap();
        let selection = Selection::Checkpoint {
            id: c.id,
            revision: c.revision,
            policy_revision: 1,
        };
        let p = pending
            .preview_export(&store, selection, Target::Chat, T + 5)
            .unwrap();
        let mut event = store.events().unwrap().pop().unwrap();
        event.at = T + 6;
        event.revision = "b".into();
        event.evidence = "New evidence".into();
        store
            .commit_batch(Batch {
                events: vec![event],
                collected_at: T + 7,
                expected_policy_revision: 1,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(store.policy(T + 8).unwrap().revision, 1);
        assert!(pending
            .confirm_export(&store, &p.token, &Target::Chat, T + 8)
            .is_err());
    }

    #[test]
    fn answer_exports_only_verified_evidence_without_the_question() {
        let _lock = commands::state_env_lock().lock().unwrap();
        let _profile = commands::TestProfile::new("answer-review", false);
        let (_dir, mut store, _, _) = fixture();
        let change: Control =
            serde_json::from_value(json!({"type":"confirmKnowledge","generation":2,
            "entry":{"id":"d1","projectId":null,"kind":"decision","text":"Render on CPU",
            "evidence":"Confirmed by editor","sources":[],"confirmed":true}}))
            .unwrap();
        store.apply_control(change, T + 3).unwrap();
        let scope = json!({"projectId":null,"crossProject":false,"policyRevision":2});
        let question = "Why render on CPU? private-canary";
        let answer = store
            .answer(
                question,
                &serde_json::from_value(scope.clone()).unwrap(),
                T + 4,
            )
            .unwrap();
        let key = serde_json::to_value(answer).unwrap()["exportKey"].clone();
        let select = |key: Value| {
            serde_json::from_value(
                json!({"kind":"answer","question":question,"scope":scope,"key":key}),
            )
            .unwrap()
        };
        let mut pending = Pending::default();
        assert!(pending
            .preview_export(&store, select(json!("stale")), Target::Private, T + 5)
            .is_err());
        let p = pending
            .preview_export(&store, select(key), Target::Private, T + 5)
            .unwrap();
        let copy = pending
            .confirm_export(&store, &p.token, &Target::Private, T + 6)
            .unwrap();
        assert_eq!(copy, p.payload);
        let text = copy["text"].as_str().unwrap();
        assert!(text.contains("Render on CPU") && text.contains("Confirmed by editor"));
        assert!(!text.contains("canary"));
    }
}
