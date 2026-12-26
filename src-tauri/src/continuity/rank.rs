//! Pure desktop handoff. A recommendation never starts or authorizes work.
use super::{
    checkpoint::Checkpoint,
    sources::{digest, Agenda, AgendaItem},
};
use serde::Serialize;
use std::{cmp::Reverse, collections::BTreeSet};

const MINUTE: i64 = 60_000;
const LAST_KNOWN: i64 = 24 * 60 * MINUTE;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Recommendation {
    current: Option<Choice>,
    suggested: Option<Choice>,
    reason: String,
    warnings: Vec<String>,
    deadline_warning: bool,
    alternatives: Vec<Choice>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Choice {
    id: String,
    label: String,
    source: String,
    local_ref: String,
    source_age_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    due_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fetched_at: Option<i64>,
    last_known: bool,
    blocker: Option<String>,
}

// A new automatic result or a step recorded before "Waiting" cannot clear
// the wait. A subsequent user-supplied action can help resolve it.
fn waiting(c: &Checkpoint) -> bool {
    c.waiting
        && !(c.action.provenance == "userConfirmed"
            && c.blocker.as_ref().is_some_and(|b| c.action.at > b.at))
}

fn handoff(c: &Checkpoint, now: i64) -> Choice {
    let blocker = c.blocker.as_ref().map(|b| b.text.clone());
    let age = now.saturating_sub(c.latest.at).max(0);
    Choice {
        id: c.id.clone(),
        label: if waiting(c) {
            format!("Waiting on {}", blocker.as_deref().unwrap_or("a response"))
        } else {
            c.action.text.clone()
        },
        source: c.latest.source.clone(),
        local_ref: c.latest.local_ref.clone(),
        source_age_ms: age,
        due_at: None,
        fetched_at: None,
        last_known: age >= LAST_KNOWN || now.saturating_sub(c.action.at) >= LAST_KNOWN,
        blocker,
    }
}

#[derive(PartialEq, Eq, PartialOrd, Ord, Clone, Copy)]
enum Priority {
    Pin,
    Commitment,
    Focused,
    CurrentProject,
    Unfinished,
}

#[derive(PartialEq, Eq, PartialOrd, Ord, Clone, Copy)]
enum Timing {
    Meeting(i64),
    Recent(Reverse<i64>),
}

struct Candidate {
    priority: Priority,
    overruns: bool,
    timing: Timing,
    choice: Choice,
    reason: String,
}

impl Candidate {
    fn order(&self) -> (Priority, bool, Timing, &str) {
        (self.priority, self.overruns, self.timing, &self.choice.id)
    }
}

fn commitment(a: &AgendaItem, now: i64, gap: Option<i64>) -> Option<Candidate> {
    let until = a.at.saturating_sub(now);
    let mut overruns = false;
    let (label, reason) = match a.source.as_str() {
        "calendar" if (0..=15 * MINUTE).contains(&until) => {
            // The meeting length is not an estimate of preparation time.
            let minutes = (until + MINUTE - 1) / MINUTE;
            (
                format!("Prepare for {}", a.title),
                if minutes == 0 {
                    "Meeting starts now.".into()
                } else {
                    format!("Meeting starts in {minutes} min.")
                },
            )
        }
        "tasks" if until < 0 => {
            let mut reason = String::from("This task is overdue.");
            if let (Some(minutes), Some(gap)) = (a.duration_minutes, gap) {
                overruns = i64::from(minutes) * MINUTE > gap;
                let fit = if overruns { "exceeds" } else { "fits" };
                reason.push_str(&format!(
                    " The {minutes} min estimate {fit} the {} min available.",
                    gap / MINUTE
                ));
            }
            (a.title.clone(), reason)
        }
        _ => return None,
    };
    Some(Candidate {
        priority: Priority::Commitment,
        overruns,
        timing: if a.source == "calendar" {
            Timing::Meeting(a.at)
        } else {
            Timing::Recent(Reverse(a.at))
        },
        reason,
        choice: Choice {
            id: digest(&format!("{}:{}", a.source, a.id)),
            label,
            source: a.source.clone(),
            local_ref: "/deck".into(),
            source_age_ms: now - a.fetched_at,
            due_at: Some(a.at),
            fetched_at: Some(a.fetched_at),
            last_known: false,
            blocker: None,
        },
    })
}

#[cfg(test)]
pub(super) fn rank(items: &[Checkpoint], agenda: &Agenda, now: i64) -> Recommendation {
    rank_with_deck(items, agenda, now, &Default::default())
}

pub(super) fn rank_with_deck(
    items: &[Checkpoint],
    agenda: &Agenda,
    now: i64,
    deferred: &std::collections::BTreeMap<String, Option<i64>>,
) -> Recommendation {
    let open = items.iter().filter(|c| {
        c.project_id.is_some()
            && !c.done
            && !c.dismissed
            && c.later_until.is_none_or(|until| until <= now)
    });
    // Only direct user intent establishes focus, even if an agent ran later.
    let focus = open
        .clone()
        .filter(|c| c.last_user_at.is_some())
        .min_by_key(|c| (Reverse(c.last_user_at), &c.id));
    let work = open
        .filter(|c| !waiting(c) && (c.pinned || c.unfinished.is_some()))
        .map(|c| {
            let (priority, reason) = if c.pinned {
                (Priority::Pin, "You pinned this priority.")
            } else if let Some(f) = focus.filter(|f| f.project_id == c.project_id) {
                if f.id == c.id
                    || (matches!(c.action.kind.as_str(), "user" | "correction")
                        && Some(c.action.at) > f.last_user_at)
                {
                    (Priority::Focused, "Open step from your recent work.")
                } else {
                    (
                        Priority::CurrentProject,
                        "Open step in your current project.",
                    )
                }
            } else {
                (Priority::Unfinished, "Recent unfinished work.")
            };
            Candidate {
                priority,
                overruns: false,
                // A background exit is activity, not a new action or user intent.
                timing: Timing::Recent(Reverse(c.action.at.max(c.last_user_at.unwrap_or(0)))),
                choice: handoff(c, now),
                reason: reason.into(),
            }
        });

    // Recheck the collector's ten-minute window if ranking a cached agenda.
    let live = agenda.items.iter().filter(|a| {
        a.fetched_at > 0 && (0..=10 * MINUTE).contains(&now.saturating_sub(a.fetched_at))
    });
    let gap = live
        .clone()
        .filter(|a| {
            a.source == "calendar" && (a.at >= now || a.end_at.is_some_and(|end| end > now))
        })
        .map(|a| a.at.saturating_sub(now).max(0))
        .min();
    // Dismissing a prompt does not clear the meeting or free up its time.
    let due = live.filter_map(|a| commitment(a, now, gap)).filter(|c| {
        !deferred
            .get(&c.choice.id)
            .is_some_and(|time| time.is_none_or(|t| t > now))
    });
    let mut candidates: Vec<_> = work.chain(due).collect();
    candidates.sort_unstable_by(|a, b| a.order().cmp(&b.order()));
    let mut warnings = Vec::new();
    if candidates
        .first()
        .is_some_and(|c| c.priority == Priority::Pin)
    {
        // Include the leading warning of each kind even with a full alternatives list.
        for source in ["tasks", "calendar"] {
            if let Some(due) = candidates
                .iter()
                .find(|c| c.priority == Priority::Commitment && c.choice.source == source)
            {
                warnings.push(format!("{} · {}", due.choice.label, due.reason));
            }
        }
    }
    let deadline_warning = !warnings.is_empty();
    let mut seen = BTreeSet::new();
    let mut ranked = candidates
        .into_iter()
        .filter(|c| seen.insert(c.choice.id.clone()));
    let (suggested, reason) = match ranked.next() {
        Some(first) => {
            if first.choice.last_known {
                warnings.push("Last known step. Recheck the source before continuing.".into());
            }
            (Some(first.choice), first.reason)
        }
        None => (None, "No actionable step available.".into()),
    };
    Recommendation {
        current: focus.map(|c| handoff(c, now)),
        suggested,
        reason,
        warnings,
        deadline_warning,
        alternatives: ranked.take(2).map(|c| c.choice).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::continuity::{checkpoint::reduce, Event};

    const NOW: i64 = 1_800_000_000_000;
    const MIN: i64 = 60_000;

    fn step(id: &str, at: i64) -> Checkpoint {
        let mut item = reduce(
            None,
            &[Event {
                source: "codex".into(),
                native_id: id.into(),
                revision: "1".into(),
                at,
                origins: Default::default(),
                project_hints: vec![id.into()],
                kind: "user".into(),
                local_ref: format!("/projects/{id}/sessions/s"),
                evidence: format!("Next: {id}"),
                indivisible: false,
            }],
        );
        item.id = id.into();
        item
    }

    fn appointment(source: &str, title: &str, minutes: i64, duration: Option<u32>) -> AgendaItem {
        AgendaItem {
            source: source.into(),
            id: title.into(),
            title: title.into(),
            who: String::new(),
            at: NOW + minutes * MIN,
            duration_minutes: duration,
            end_at: None,
            fetched_at: NOW - MIN,
        }
    }

    impl Recommendation {
        fn first(&self) -> Option<&str> {
            self.suggested.as_ref().map(|s| s.label.as_str())
        }
        fn contains(&self, id: &str) -> bool {
            self.suggested
                .iter()
                .chain(&self.alternatives)
                .any(|s| s.id == id)
        }
    }

    #[test]
    fn priority_and_gap() {
        let mut work = [
            step("pinned", NOW - 3 * MIN),
            step("current", NOW - MIN),
            step("older", NOW - 5 * MIN),
        ];
        work[0].pinned = true;
        let agenda = Agenda {
            items: vec![
                appointment("tasks", "too long", -1, Some(21)),
                appointment("tasks", "prep", -2, Some(20)),
                appointment("calendar", "review", 20, None),
            ],
        };
        let pinned = rank(&work, &agenda, NOW);
        assert_eq!(pinned.first(), Some("pinned"));
        assert!(pinned.deadline_warning);
        assert!(pinned.warnings.iter().any(|w| w.contains("overdue")));
        assert_eq!(pinned.current.unwrap().id, "current");
        work[0].pinned = false;
        let unpinned = rank(&work, &agenda, NOW);
        assert_eq!(unpinned.first(), Some("prep"));
        assert!(unpinned.reason.contains("20 min"));
        assert_eq!(unpinned.alternatives.len(), 2);
        assert_eq!(unpinned.suggested.unwrap().source_age_ms, MIN);
        assert_eq!(unpinned.current.unwrap().id, "current");
    }

    #[test]
    fn nearest_meeting_wins_even_with_an_overdue_task() {
        let agenda = Agenda {
            items: vec![
                appointment("calendar", "review", 12, None),
                appointment("tasks", "send update", -1, None),
                appointment("calendar", "sync", 2, None),
            ],
        };
        let ranked = rank(&[step("focus", NOW)], &agenda, NOW);
        assert_eq!(ranked.first(), Some("Prepare for sync"));
        assert_eq!(ranked.alternatives[0].label, "Prepare for review");
    }

    #[test]
    fn imminent_meeting_does_not_hide_overdue_warning() {
        let mut pin = step("stay", NOW);
        pin.pinned = true;
        let task = appointment("tasks", "send update", -1, None);
        let agenda = Agenda {
            items: vec![task.clone(), task, appointment("calendar", "sync", 2, None)],
        };
        let result = rank(&[pin], &agenda, NOW);
        assert_eq!(result.first(), Some("stay"));
        assert!(result.warnings.iter().any(|w| w.contains("send update")));
        assert!(result.warnings.iter().any(|w| w.contains("sync")));
        let unpinned = rank(&[], &agenda, NOW);
        assert_eq!(unpinned.first(), Some("Prepare for sync"));
        assert_eq!(unpinned.alternatives.len(), 1);
    }

    #[test]
    fn snoozed_or_blocked() {
        let mut work = [
            step("snoozed", NOW - MIN),
            step("closed", NOW - MIN),
            step("hidden", NOW - MIN),
            step("blocked", NOW),
        ];
        work[0].later_until = Some(NOW + 1);
        work[0].pinned = true;
        work[1].done = true;
        work[2].dismissed = true;
        work[3].waiting = true;
        let mut review = work[3].latest.clone();
        review.text = "review".into();
        work[3].blocker = Some(review);
        let ranked = rank(&work, &Agenda::default(), NOW);
        assert!(!ranked.contains("snoozed"));
        assert!(ranked.suggested.is_none());
        let blocked = ranked.current.unwrap();
        assert_eq!(blocked.label, "Waiting on review");
        assert_eq!(
            rank(&work, &Agenda::default(), NOW + 1).first(),
            Some("snoozed")
        );
        let action = &mut work[3].action;
        action.at = NOW + 1;
        action.provenance = "userConfirmed".into();
        action.text = "Ask reviewer".into();
        work[3].unfinished = Some(action.clone());
        assert_eq!(
            rank(&work[3..], &Agenda::default(), NOW + 1).first(),
            Some("Ask reviewer")
        );
    }

    #[test]
    fn live_meeting_boundary_and_offline_evidence() {
        let mut work = [
            step("edit", NOW - 8 * 86_400_000),
            step("agent", NOW - MIN),
            step("ambiguous", NOW),
        ];
        work[1].last_user_at = None;
        work[2].project_id = None;
        let mut agenda = Agenda {
            items: vec![appointment("calendar", "review", 15, Some(60))],
        };
        let live = rank(&work, &agenda, NOW);
        assert_eq!(live.first(), Some("Prepare for review"));
        assert!(live.reason.contains("15 min"));
        assert_eq!(live.current.unwrap().id, "edit");
        assert_eq!(rank(&work, &agenda, NOW - 1).first(), Some("edit"));
        agenda.items[0].fetched_at = NOW - 10 * MIN - 1;
        let offline = rank(&work, &agenda, NOW);
        assert_eq!(offline.first(), Some("edit"));
        assert!(!offline.contains("ambiguous"));
        assert!(offline.warnings.iter().any(|w| w.contains("Last known")));
        let saved = offline.suggested.unwrap();
        assert_eq!(saved.source_age_ms, 8 * 86_400_000);
        assert_eq!(saved.local_ref, "/projects/edit/sessions/s");
    }

    #[test]
    fn stable_project_and_objective_priority() {
        let mut work = [
            step("focus", NOW - 3 * MIN),
            step("a", NOW - 2 * MIN),
            step("b", NOW - 2 * MIN),
            step("other", NOW),
        ];
        for item in &mut work[1..] {
            item.last_user_at = None;
        }
        work[1].project_id = Some("focus".into());
        work[2].project_id = Some("focus".into());
        for _ in 0..2 {
            let result = rank(&work, &Agenda::default(), NOW);
            assert_eq!(result.current.unwrap().id, "focus");
            assert_eq!(result.suggested.unwrap().id, "a");
            assert_eq!(result.alternatives[0].id, "b");
            work.reverse();
        }
    }
}
