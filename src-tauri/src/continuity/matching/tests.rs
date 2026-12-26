use super::*;
use crate::continuity::{checkpoint::reduce, store::Store, Change, Control, Event};
use std::cell::Cell;

#[test]
fn only_recent_authorized_work_enters_a_projection() {
    let tmp = tempfile::tempdir().unwrap();
    let mut db = Store::open(tmp.path()).unwrap();
    db.apply_control(
        Control {
            generation: 0,
            change: Change::Source {
                source: "codex".into(),
                enabled: true,
                import_days: None,
            },
        },
        100,
    )
    .unwrap();
    let mut policy = db.policy(200).unwrap();
    let handoff = |project: &str, source: &str| {
        reduce(
            None,
            &[Event {
                source: source.into(),
                native_id: "x".into(),
                revision: "1".into(),
                at: 150,
                origins: Default::default(),
                project_hints: vec![project.into()],
                kind: "user".into(),
                local_ref: "private".into(),
                evidence: r"Export cobalt avatar helmet C:\private\a.png [redacted]".into(),
                indivisible: false,
            }],
        )
    };
    let mut work = [
        handoff("a", "codex"),
        handoff("b", "codex"),
        handoff("c", "claude"),
    ];
    assert!(input(&policy, &work, 200).unwrap().is_none());
    policy.ai_links = true;
    let ready = input(&policy, &work, 200).unwrap().unwrap();
    assert_eq!(ready.samples.len(), 2);
    assert_eq!(ready.samples[0].text, "Export cobalt avatar helmet");
    let pair = [
        ready.samples[0].project.clone(),
        ready.samples[1].project.clone(),
    ];
    policy
        .project_links
        .insert([pair[0].clone(), "unavailable".into()]);
    let key = |p: &Policy| input(p, &work, 200).unwrap().unwrap().key;
    assert_eq!(key(&policy), ready.key);
    policy.project_links.insert(pair.clone());
    let saved = key(&policy);
    assert_ne!(saved, ready.key);
    policy.hidden_matches.insert(pair.clone());
    assert_ne!(key(&policy), saved);
    policy.project_links.remove(&pair);
    assert_ne!(key(&policy), ready.key);
    policy.hidden_matches.remove(&pair);
    assert_eq!(key(&policy), ready.key);
    assert!(input(&policy, &work, 8 * 86_400_000).unwrap().is_none());
    work[0].dismissed = true;
    assert!(input(&policy, &work, 200).unwrap().is_none());
    work[0].dismissed = false;
    policy.paused = true;
    assert!(input(&policy, &work, 200).unwrap().is_none());
    assert!(excerpt("Go ahead and do it please").is_none());
}

fn dataset() -> Input {
    let samples = [
        ("a", "Bake blue helmet textures"),
        ("b", "Export blue helmet textures"),
        ("b", "Render the cobalt helmet"),
        ("c", "Database user accounts"),
    ]
    .map(|(project, text)| Sample {
        project: project.into(),
        text: text.into(),
        at: 100,
    });
    Input {
        key: "fresh".into(),
        samples: samples.to_vec(),
        votes: vec![],
    }
}

#[test]
fn feedback_reranks_new_related_matches_only_and_dismissals_win() {
    // A is the first axis. B, C and F share a topic, D and E have similar
    // scores against A but different topics. All samples have the same time.
    let rows = [
        ("a", 1_f32, 1),
        ("b", 0.75, 1),
        ("c", 0.74, 1),
        ("d", 0.76, 2),
        ("e", 0.72, 3),
        ("f", 0.67, 1),
        ("g", 0.79, 4),
    ];
    let mut data = dataset();
    data.samples.clear();
    let mut vectors = Vec::new();
    for (id, x, axis) in rows {
        data.samples.push(Sample {
            project: id.into(),
            text: format!("Evidence for {id}"),
            at: 100,
        });
        let mut row = vec![0.; 5];
        row[0] = x;
        row[axis] = (1. - x * x).sqrt();
        vectors.push(row);
    }
    let suggestions = |data: &Input| {
        let matches = rank(data, &vectors);
        let visible: Vec<_> = matches.iter().filter(|m| m.a == "a").collect();
        assert_eq!(visible.len(), 5); // Even a close example cannot promote F below MIN_MATCH.
        for m in &visible {
            if m.b != "c" {
                assert!(json!(m).get("feedback").is_none());
            }
        }
        let order = visible.iter().map(|m| m.b.as_str()).collect::<String>();
        let c = visible.iter().find(|m| m.b == "c").unwrap();
        (order, json!(c)["feedback"].clone())
    };
    assert_eq!(suggestions(&data), ("gdbce".into(), Value::Null));
    let pair = ["a".into(), "b".into()];
    data.votes.push((pair.clone(), Feedback::Boosted));
    assert_eq!(suggestions(&data), ("gcdbe".into(), json!("boosted")));
    data.votes.push((pair, Feedback::Lowered));
    assert_eq!(suggestions(&data), ("gdbec".into(), json!("lowered")));
    data.votes.remove(0);
    assert_eq!(suggestions(&data), ("gdbec".into(), json!("lowered")));
    data.votes.clear();
    assert_eq!(suggestions(&data), ("gdbce".into(), Value::Null));
}

#[test]
fn feedback_requires_a_shared_project_and_the_same_topic_on_both_sides() {
    // A's first excerpt best matches B, its second best matches C. Even
    // though B and C are very close, these are different topics within A.
    let mut data = dataset();
    data.samples[1].project = "a".into();
    data.votes
        .push((["a".into(), "b".into()], Feedback::Boosted));
    let rows = vec![vec![1., 0.], vec![0., 1.], vec![0.8, 0.6], vec![0.6, 0.8]];
    let matches = rank(&data, &rows);
    let ac = matches.iter().find(|m| m.a == "a" && m.b == "c").unwrap();
    assert!(ac.feedback.is_none());

    // An independent pair can be semantically identical but has no decision
    // in common. Suggestions involving B or A cannot be recycled as votes.
    data.samples[1].project = "d".into();
    let same = vec![vec![1.]; 4];
    let matches = rank(&data, &same);
    let cd = matches.iter().find(|m| m.a == "c" && m.b == "d").unwrap();
    assert!(cd.feedback.is_none());
    assert_eq!(matches.iter().filter(|m| m.feedback.is_some()).count(), 4);
}

fn provider(path: &str, body: Value) -> Option<Value> {
    Some(match path {
        "status" => json!({"cloud":{"disabled":true}}),
        "tags" => {
            json!({"models":[{"name":"all-minilm:latest","model":"all-minilm:latest","size":100,"details":{"format":"gguf"}}]})
        }
        "show" => {
            json!({"details":{"format":"gguf"},"model_info":{"general.parameter_count":100},"capabilities":["embedding"]})
        }
        "embed" => {
            assert_eq!(body["model"], LOCAL);
            assert_eq!(body["input"][0], "Bake blue helmet textures");
            let mut rows = vec![vec![0.; DIMENSION]; 4];
            rows[0][0] = 1.;
            rows[1][0] = 1.;
            rows[2][0] = 0.8;
            rows[2][1] = 0.6;
            rows[3][2] = 1.;
            json!({"model":LOCAL,"embeddings":rows})
        }
        _ => panic!("unexpected request"),
    })
}
#[test]
fn picks_one_best_pair_and_rejects_untrusted_vectors() {
    let result = run("fresh", || Ok(Some(dataset())), provider).unwrap();
    assert_eq!(result.len(), 1);
    assert_eq!(result[0].excerpts[1], "Export blue helmet textures");
    for bad in [
        json!({"model":LOCAL,"embeddings":[[1.0]]}),
        json!({"model":LOCAL,"embeddings":[vec![0.;DIMENSION]]}),
        json!({"model":LOCAL,"embeddings":[vec![1.;DIMENSION]],"remote_host":"x"}),
    ] {
        assert!(vectors(bad, 1).is_none());
    }
}
#[test]
fn no_cloud_no_stale_result_and_no_disclosure_after_revocation() {
    let revoked = Cell::new(false);
    let read = || Ok((!revoked.get()).then(dataset));
    assert!(run("fresh", read, |path, _| {
        assert_eq!(path, "status");
        Some(json!({"cloud":{"disabled":false}}))
    })
    .is_err());
    for stage in ["show", "embed"] {
        revoked.set(false);
        let result = run("fresh", read, |path, body| {
            assert!(!revoked.get());
            if path == stage {
                revoked.set(true)
            }
            provider(path, body)
        });
        assert!(matches!(result, Err(Error::Conflict)));
    }
}
