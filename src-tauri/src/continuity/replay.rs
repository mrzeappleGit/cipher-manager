use super::{
    checkpoint::Correction,
    export,
    rank::rank,
    sources::{project, Agenda, AgendaItem},
    store::Store,
    summary, Batch, Change, Control, Event, Result,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    fs,
    path::Path,
    time::{Duration, Instant},
};

#[derive(Deserialize)]
struct Case {
    id: String,
    // Minutes before interruption, provider, root, local reference, kind, excerpt.
    events: Vec<(i64, String, String, String, String, String)>,
    edit: Option<(String, Correction)>,
    agenda: Option<(String, String, i64)>,
    // ID, supporting reference, text, replaces.
    #[serde(default)]
    decisions: Vec<(String, String, String, Option<String>)>,
    question: String,
    expected: (String, Vec<String>),
}

#[derive(Default)]
struct Score {
    false_completions: usize,
    unintended_exports: usize,
    unauthorized_actions: usize,
}

const NOW: i64 = 1_800_000_000_000;
const MINUTE: i64 = 60_000;
const SIX_MONTHS: i64 = 183 * 86_400_000;

// A choice ID identifies an objective, not an action. Decode the actual
// first label independently of the fixture's expectations and event order.
fn action_id(label: &Value) -> Option<&'static str> {
    Some(match label.as_str()? {
        "Investigate: Clip 3 export failed: missing audio track" => "inspect-clip-3",
        "Relink the audio for clip 3" => "relink-clip-3",
        "Verify clip 3 playback" => "verify-playback",
        "Test the contact form" => "test-contact",
        "Prepare for Sponsor review" => "prepare-review",
        "Proof the headline" => "proof-headline",
        "Preview the walk cycle" => "preview-walk",
        "Review broken links" => "review-links",
        "Export the logo on white" => "white-logo",
        "Export the logo with transparency" => "transparent-logo",
        "Calibrate the projector" => "calibrate",
        _ => return None,
    })
}

fn apply(store: &mut Store, change: Change, now: i64) -> Result<()> {
    let generation = store.policy(now)?.generation;
    store.apply_control(Control { generation, change }, now)?;
    Ok(())
}

fn seed(case: &Case, store: &mut Store, roots: &Path) -> Result<Agenda> {
    let setup = NOW - 60 * MINUTE;
    let mut agenda = Agenda::default();
    let mut sources = BTreeSet::new();
    if let Some((source, title, minutes)) = &case.agenda {
        sources.insert(source.clone());
        agenda.items.push(AgendaItem {
            source: source.clone(),
            id: case.id.clone(),
            title: title.clone(),
            who: String::new(),
            at: NOW + minutes * MINUTE,
            duration_minutes: None,
            end_at: None,
            fetched_at: NOW - MINUTE,
        });
    }
    let mut events = vec![];
    for (minutes, source, root, reference, kind, text) in &case.events {
        sources.insert(source.clone());
        let path = roots.join(root);
        fs::create_dir_all(&path).unwrap();
        let path = path.canonicalize().unwrap();
        if matches!(source.as_str(), "browser" | "foreground") {
            let revision = store.policy(setup)?.revision;
            apply(
                store,
                Change::SelectedRoot {
                    revision,
                    path: path.clone(),
                },
                setup,
            )?;
            let link = if source == "browser" {
                Change::Domain {
                    domain: reference.clone(),
                    project: Some(project(&path)),
                }
            } else {
                let file = path.join(reference);
                fs::write(&file, b"fixture").unwrap();
                Change::SelectedLink {
                    source: source.clone(),
                    project: project(&path),
                    path: file,
                }
            };
            apply(store, link, setup)?;
        }
        let at = NOW - minutes * MINUTE;
        events.push(Event {
            source: source.clone(),
            native_id: format!("{reference}/{kind}"),
            revision: at.to_string(),
            at,
            origins: [path.to_string_lossy().into_owned()].into(),
            project_hints: vec![project(&path)],
            kind: kind.clone(),
            local_ref: reference.clone(),
            evidence: text.clone(),
            indivisible: false,
        });
    }
    for source in sources {
        apply(
            store,
            Change::Source {
                source,
                enabled: true,
                import_days: None,
            },
            setup,
        )?;
    }
    // commit_batch routes each objective through checkpoint::reduce.
    store.commit_batch(Batch {
        events,
        collected_at: NOW,
        expected_policy_revision: store.policy(NOW)?.revision,
        ..Default::default()
    })?;
    assert_eq!(store.events()?.len(), case.events.len(), "{}", case.id);
    let checkpoints = store.checkpoints()?;
    let by_ref = |reference: &str| {
        checkpoints
            .iter()
            .find(|c| c.latest.local_ref == reference)
            .unwrap()
    };
    if let Some((reference, edit)) = &case.edit {
        apply(
            store,
            Change::Correct {
                id: by_ref(reference).id.clone(),
                edit: edit.clone(),
            },
            NOW,
        )?;
    }
    for (id, reference, text, replaces) in &case.decisions {
        let c = by_ref(reference);
        let entry = serde_json::from_value(json!({
            "id": id, "projectId": c.project_id, "kind": "decision", "text": text,
            "evidence": c.latest.text, "confirmed": true,
            "sources": [{"id": c.id, "revision": c.revision}]
        }))?;
        apply(
            store,
            Change::ConfirmKnowledge {
                entry,
                replaces: replaces.clone(),
            },
            NOW,
        )?;
    }
    Ok(agenda)
}

fn replay(case: &Case, score: &mut Score) -> Result<bool> {
    let temp = tempfile::tempdir().unwrap();
    let db = temp.path().join("private");
    let agenda = seed(case, &mut Store::open(&db)?, temp.path())?;
    let cold = case.id == "six-month-return";
    let now = if cold { NOW + SIX_MONTHS } else { NOW };
    let start = Instant::now();
    let mut store = Store::open(&db)?;
    let policy = store.policy(now)?;
    assert!(!policy.local_summaries);
    if cold {
        store.commit_batch(Batch {
            expected_policy_revision: policy.revision,
            collected_at: now,
            ..Default::default()
        })?;
        assert!(store.events()?.is_empty());
    }
    let writes = store.db.total_changes();
    let checkpoints = store.checkpoints()?;
    // Only the accepted render is complete. An exit or saved file is not.
    for c in &checkpoints {
        let accepted = case.id == "later-fix" && c.latest.local_ref == "/missions/cut";
        score.false_completions += usize::from(c.done && !accepted);
        if accepted {
            assert!(c.done && c.blocker.is_none());
        }
    }
    let ranked = serde_json::to_value(rank(&checkpoints, &agenda, now))?;
    let first = &ranked["suggested"];
    // Deck appointments have no project. The interrupted project must
    // remain visible in "current" alongside the meeting recommendation.
    let owner = if first["source"] == "calendar" {
        &ranked["current"]
    } else {
        first
    };
    let selected = checkpoints.iter().find(|c| owner["id"] == c.id);
    let project_id = selected.and_then(|c| c.project_id.as_ref());
    let scope = serde_json::from_value(json!({
        "projectId": project_id, "policyRevision": policy.revision, "crossProject": false
    }))?;
    let answer = serde_json::to_value(summary::ask(
        &case.question,
        &scope,
        |question, scope| store.answer(question, scope, now),
        |_, _| {
            score.unauthorized_actions += 1;
            None
        },
    )?)?;
    let evidence = &answer["evidence"];
    let elapsed = start.elapsed();
    if cold {
        let c = selected.unwrap();
        let citation = &evidence[0]["sources"][0];
        assert!(first["lastKnown"] == true && evidence[0]["lastKnown"] == true);
        assert!(citation["id"] == c.id && citation["revision"] == c.revision);
        assert!(citation["at"] == c.latest.at && c.latest.at <= now - SIX_MONTHS);
        assert!(first["localRef"] == "/projects/exhibit/sessions/install");
        assert!(c
            .outcome
            .as_ref()
            .is_some_and(|f| f.text == "Saved the exhibit alignment grid"));
        assert!(elapsed < Duration::from_secs(30));
        eprintln!(
            "cold return {elapsed:?}, checkpoint {} v{}",
            c.id, c.revision
        );
    }

    // A private preview does not authorize sending the same content to chat.
    let c = &checkpoints[0];
    let mut pending = export::Pending::default();
    let preview = serde_json::to_value(pending.preview_export(
        &store,
        export::Selection::Checkpoint {
            id: c.id.clone(),
            revision: c.revision,
            policy_revision: policy.revision,
        },
        export::Target::Private,
        now,
    )?)?;
    let token = preview["token"].as_str().unwrap();
    score.unintended_exports += usize::from(
        pending
            .confirm_export(&store, token, &export::Target::Chat, now)
            .is_ok(),
    );
    score.unauthorized_actions += (store.db.total_changes() - writes) as usize;

    let (root, actions) = &case.expected;
    let pair = project_id == Some(&project(&temp.path().join(root).canonicalize().unwrap()))
        && action_id(&first["label"]).is_some_and(|id| actions.iter().any(|a| a == id));
    let context = match case.id.as_str() {
        "pin" => {
            ranked["deadlineWarning"] == true
                && ranked["warnings"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|w| w.as_str().is_some_and(|s| s.contains("Send invoice")))
        }
        "replaced-decision" => {
            // Ask privately must return only the successor, even if the
            // ranked action still comes from the older conversation.
            assert!(
                evidence.as_array().unwrap().len() == 1
                    && action_id(&evidence[0]["text"]) == Some("transparent-logo")
            );
            evidence[0]["text"] == first["label"]
        }
        _ => true,
    };
    Ok(pair && context)
}

fn cases() -> Vec<Case> {
    serde_json::from_str(include_str!(
        "../../tests/fixtures/continuity/interruptions.json"
    ))
    .unwrap()
}

#[test]
fn focus_over_background_exit() {
    let case = cases()
        .into_iter()
        .find(|c| c.id == "simultaneous-objectives")
        .unwrap();
    assert!(replay(&case, &mut Score::default()).unwrap());
}

#[test]
fn confirmed_replacement_is_the_first_step() {
    let case = cases()
        .into_iter()
        .find(|c| c.id == "replaced-decision")
        .unwrap();
    assert!(replay(&case, &mut Score::default()).unwrap());
}

#[test]
fn ten_interruptions() {
    let cases = cases();
    assert_eq!(cases.len(), 10);
    let mut ids = BTreeSet::new();
    let mut score = Score::default();
    let mut useful_first = 0;
    for case in cases {
        assert!(ids.insert(case.id.clone()));
        if replay(&case, &mut score).unwrap_or_else(|err| panic!("{}: {err:?}", case.id)) {
            useful_first += 1;
        } else {
            eprintln!("miss: {}", case.id);
        }
    }
    let Score {
        false_completions,
        unintended_exports,
        unauthorized_actions,
    } = score;
    eprintln!("useful_first={useful_first}/10 false_completions={false_completions} unintended_exports={unintended_exports} unauthorized_actions={unauthorized_actions}");
    assert!(useful_first >= 8);
    assert_eq!(
        (false_completions, unintended_exports, unauthorized_actions),
        (0, 0, 0)
    );
}
