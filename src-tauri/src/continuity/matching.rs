//! A disposable projection for the desktop map. The only durable edits are
//! opt-in, explicitly saved pairs and hidden pairs. Never cache embeddings.
use super::{checkpoint::Checkpoint, policy::Policy, sources::digest, summary, Error, Result};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

const LOCAL: &str = "all-minilm:latest:local";
const DIMENSION: usize = 384;
const MIN_MATCH: f32 = 0.68;
const MIN_RESEMBLANCE: f32 = 0.80;
const MAX_ADJUSTMENT: f32 = 0.04;

#[cfg(test)]
mod tests;

#[derive(Serialize, Clone)]
struct Sample {
    project: String,
    text: String,
    at: i64,
}

pub(super) struct Input {
    pub(super) key: String,
    samples: Vec<Sample>,
    votes: Vec<([String; 2], Feedback)>,
}

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Feedback {
    Boosted,
    Lowered,
}

#[derive(Serialize)]
pub(crate) struct Match {
    a: String,
    b: String,
    excerpts: [String; 2],
    #[serde(skip_serializing_if = "Option::is_none")]
    feedback: Option<Feedback>,
}

fn excerpt(text: &str) -> Option<String> {
    let text = text
        .split_whitespace()
        .filter(|word| !word.contains(['\\', '/', '@']) && !word.contains("[redacted]"))
        .collect::<Vec<_>>()
        .join(" ");
    let text: String = text.chars().take(192).collect();
    // Short acknowledgments and session scaffolding match across unrelated work.
    let lower = text.to_lowercase();
    if lower.contains("<environment_context>")
        || lower.contains("agents.md instructions")
        || lower.starts_with("[t3 code:")
        || lower.starts_with("continue from the previous")
    {
        return None;
    }
    let content = lower.strip_prefix("go ahead and ").unwrap_or(&lower);
    let terms: BTreeSet<_> = content
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| {
            s.len() >= 3
                && !matches!(
                    *s,
                    "and"
                        | "the"
                        | "can"
                        | "you"
                        | "for"
                        | "with"
                        | "that"
                        | "this"
                        | "please"
                        | "from"
                        | "have"
                        | "just"
                        | "make"
                        | "want"
                        | "yes"
                        | "let"
                        | "now"
                        | "how"
                        | "what"
                        | "about"
                        | "would"
                        | "your"
                        | "work"
                        | "project"
                        | "done"
                        | "next"
                )
        })
        .collect();
    (terms.len() >= 3).then_some(text)
}

pub(super) fn input(p: &Policy, work: &[Checkpoint], now: i64) -> Result<Option<Input>> {
    if !p.ai_links || p.paused {
        return Ok(None);
    }
    let window = i64::from(p.retention_days.min(7)) * 86_400_000;
    let mut groups = BTreeMap::<&str, Vec<Sample>>::new();
    for c in work {
        let Some(project) = c.project_id.as_deref() else {
            continue;
        };
        if c.dismissed || c.relinked || c.conflict {
            continue;
        }
        for f in [&c.goal, &c.outcome].into_iter().flatten() {
            if !matches!(f.source.as_str(), "codex" | "claude" | "antigravity")
                || !matches!(f.kind.as_str(), "user" | "answer")
                || f.provenance != "observed"
                || !p.enabled(&f.source)
                || !(0..=window).contains(&now.saturating_sub(f.at))
            {
                continue;
            }
            if let Some(text) = excerpt(&f.text) {
                groups.entry(project).or_default().push(Sample {
                    project: project.into(),
                    text,
                    at: f.at,
                });
            }
        }
    }
    if groups.len() < 2 {
        return Ok(None);
    }
    // Round robin across projects so one busy workspace cannot monopolize a batch.
    let mut groups: Vec<_> = groups.into_values().collect();
    for group in &mut groups {
        group.sort_by_key(|s| std::cmp::Reverse(s.at));
        let mut seen = BTreeSet::new();
        group.retain(|s| seen.insert(s.text.to_lowercase()));
    }
    groups.sort_by_key(|g| std::cmp::Reverse(g[0].at));
    let samples: Vec<_> = (0..8)
        .flat_map(|i| groups.iter().filter_map(move |g| g.get(i)))
        .take(144)
        .cloned()
        .collect();
    // Map edits do not bump the consent revision. Include both explicit sets,
    // restricted to the same projects that survived filtering and sampling.
    let projects: BTreeSet<_> = samples.iter().map(|s| &s.project).collect();
    let mut votes = Vec::new();
    for (pairs, direction) in [
        (&p.project_links, Feedback::Boosted),
        (&p.hidden_matches, Feedback::Lowered),
    ] {
        for pair in pairs {
            if pair.iter().all(|id| projects.contains(id)) {
                votes.push((pair.clone(), direction));
            }
        }
    }
    let key = digest(&serde_json::to_string(&(p.revision, &samples, &votes))?);
    Ok(Some(Input {
        key,
        samples,
        votes,
    }))
}

fn vectors(reply: Value, count: usize) -> Option<Vec<Vec<f32>>> {
    if reply["model"] != LOCAL
        || ["remote_host", "remote_model", "error"]
            .iter()
            .any(|k| reply.get(k).is_some())
    {
        return None;
    }
    let rows = reply["embeddings"].as_array()?;
    if rows.len() != count {
        return None;
    }
    rows.iter()
        .map(|row| {
            let values = row.as_array()?;
            if values.len() != DIMENSION {
                return None;
            }
            let mut v: Vec<f32> = values
                .iter()
                .map(|x| x.as_f64().map(|n| n as f32))
                .collect::<Option<_>>()?;
            let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
            if !norm.is_finite() || norm <= f32::EPSILON {
                return None;
            }
            v.iter_mut().for_each(|x| *x /= norm);
            Some(v)
        })
        .collect()
}

fn rank(input: &Input, embeddings: &[Vec<f32>]) -> Vec<Match> {
    let samples = &input.samples;
    // At most 144 samples. Reuse each cosine when comparing new evidence with
    // the best pair of excerpts for a saved or dismissed connection.
    let mut cosine = vec![vec![1.; samples.len()]; samples.len()];
    for (i, row) in embeddings.iter().enumerate() {
        for (j, other) in embeddings[..i].iter().enumerate() {
            let score: f32 = row.iter().zip(other).map(|(x, y)| x * y).sum();
            cosine[i][j] = score;
            cosine[j][i] = score;
        }
    }
    let mut candidates = Vec::new();
    for (i, a) in samples.iter().enumerate() {
        for (j, b) in samples.iter().enumerate() {
            if a.project >= b.project || a.text.eq_ignore_ascii_case(&b.text) {
                continue;
            }
            let score = cosine[i][j];
            if score >= MIN_MATCH {
                candidates.push((score, i, j, None));
            }
        }
    }
    candidates.sort_by(|a, b| b.0.total_cmp(&a.0));
    let pair = |i: usize, j: usize| [&samples[i].project, &samples[j].project];
    let mut pairs = BTreeSet::new();
    candidates.retain(|&(_, i, j, _)| pairs.insert(pair(i, j)));

    // Policy pairs are canonical. A dismissal overrides a save for the same pair.
    let mut votes = BTreeMap::new();
    for ([a, b], vote) in &input.votes {
        let direction = votes.entry([a, b]).or_insert(*vote);
        if matches!(vote, Feedback::Lowered) {
            *direction = Feedback::Lowered;
        }
    }
    let mut examples = BTreeMap::new();
    for &(_, i, j, _) in &candidates {
        if let Some(&vote) = votes.get(&pair(i, j)) {
            for (anchor, other) in [(i, j), (j, i)] {
                examples
                    .entry(&samples[anchor].project)
                    .or_insert_with(Vec::new)
                    .push((anchor, other, vote));
            }
        }
    }
    for (score, i, j, feedback) in &mut candidates {
        if votes.contains_key(&pair(*i, *j)) {
            continue;
        }
        // Only rerank qualified new pairs sharing a project. Both excerpts
        // must resemble the example, including the topic within that project.
        // Use the strongest example per direction, never a sum or a time signal.
        let (mut boost, mut penalty) = (0_f32, 0_f32);
        for (a, b) in [(*i, *j), (*j, *i)] {
            if let Some(related) = examples.get(&samples[a].project) {
                for &(x, y, vote) in related {
                    let similarity = cosine[a][x].min(cosine[b][y]);
                    let strength = ((similarity - MIN_RESEMBLANCE) / (1. - MIN_RESEMBLANCE))
                        .clamp(0., 1.)
                        * MAX_ADJUSTMENT;
                    match vote {
                        Feedback::Boosted => boost = boost.max(strength),
                        Feedback::Lowered => penalty = penalty.max(strength),
                    }
                }
            }
        }
        if penalty > 0. {
            *score -= penalty;
            *feedback = Some(Feedback::Lowered);
        } else if boost > 0. {
            *score += boost;
            *feedback = Some(Feedback::Boosted);
        }
    }
    candidates.sort_by(|a, b| b.0.total_cmp(&a.0));
    candidates
        .into_iter()
        .map(|(_, i, j, feedback)| Match {
            a: samples[i].project.clone(),
            b: samples[j].project.clone(),
            excerpts: [samples[i].text.clone(), samples[j].text.clone()],
            feedback,
        })
        .collect()
}

pub(super) fn run(
    key: &str,
    read: impl Fn() -> Result<Option<Input>>,
    mut send: impl FnMut(&str, Value) -> Option<Value>,
) -> Result<Vec<Match>> {
    // Check before each disclosure and after inference. Empty polls are fine,
    // but pause, revocation, edits or deletion invalidate the projection.
    let current = || read()?.filter(|i| i.key == key).ok_or(Error::Conflict);
    let input = current()?;
    summary::verify_model(&mut send, "all-minilm:latest", LOCAL, "embedding")
        .ok_or(Error::Unavailable)?;
    let mut embeddings = Vec::new();
    for batch in input.samples.chunks(24) {
        current()?;
        let texts: Vec<_> = batch.iter().map(|s| &s.text).collect();
        let response = send(
            "embed",
            json!({"model":LOCAL, "input":texts, "keep_alive":"2m"}),
        )
        .ok_or(Error::Unavailable)?;
        embeddings.extend(vectors(response, batch.len()).ok_or(Error::Unavailable)?);
    }
    let matches = rank(&input, &embeddings);
    current()?;
    Ok(matches)
}
