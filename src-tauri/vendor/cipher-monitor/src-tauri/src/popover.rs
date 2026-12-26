//! Native Windows usage popover. The report controls retain no browser runtime.
use crate::{desktop::Snapshot, settings::Settings, usage::ProviderSnapshot};
use chrono::{DateTime, Datelike, Duration, Local, NaiveDate, Utc};
use std::{collections::BTreeMap, fmt::Write};

#[derive(Clone, Copy, PartialEq, Eq)]
enum View {
    Today,
    History,
    Settings,
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum Period {
    Today,
    Week,
    Month,
    Custom,
}

fn number(value: u64) -> String {
    let digits = value.to_string();
    let mut text = String::new();
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            text.push(',');
        }
        text.push(digit);
    }
    text
}
fn clean(value: &str) -> String {
    value
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect()
}
fn recorded(value: u64, complete: bool) -> String {
    if !complete && value == 0 {
        "Unavailable".into()
    } else {
        format!("{}{}", number(value), if complete { "" } else { "+" })
    }
}
fn cost(value: Option<f64>, known: f64) -> String {
    match value {
        Some(value) => format!("{currency}{value:.2}", currency = "$"),
        None if known > 0. => format!("{currency}{known:.2}+ (partial / unpriced)", currency = "$"),
        None => "Unpriced".into(),
    }
}
fn selected<'a>(
    snapshot: &'a Snapshot,
    settings: &Settings,
    provider: &str,
) -> Vec<&'a ProviderSnapshot> {
    snapshot
        .providers
        .iter()
        .filter(|p| settings.providers.contains(&p.id) && (provider == "all" || provider == p.id))
        .collect()
}
fn bounds(providers: &[&ProviderSnapshot]) -> Option<(NaiveDate, NaiveDate)> {
    Some((
        providers.iter().map(|p| p.history_start).max()?,
        providers.iter().map(|p| p.history_end).min()?,
    ))
}
fn range(
    period: Period,
    custom: (NaiveDate, NaiveDate),
    available: (NaiveDate, NaiveDate),
) -> Result<(NaiveDate, NaiveDate), &'static str> {
    let (earliest, today) = available;
    let (start, end) = match period {
        Period::Today => (today, today),
        Period::Week => ((today - Duration::days(6)).max(earliest), today),
        Period::Month => (today.with_day(1).unwrap().max(earliest), today),
        Period::Custom => custom,
    };
    if start < earliest || end > today || start > end {
        Err("Choose dates within the available 90-day range, with From on or before To.")
    } else {
        Ok((start, end))
    }
}
// Windows Rich Edit supplies selection, scrolling, DPI text and accessibility without a browser.
fn rtf_escape(value: &str) -> String {
    let mut out = String::new();
    for unit in value.encode_utf16() {
        match unit {
            92 | 123 | 125 => {
                out.push('\\');
                out.push(unit as u8 as char);
            }
            9 => out.push_str("\\tab "),
            32..=126 => out.push(unit as u8 as char),
            _ => {
                let _ = write!(out, "\\u{}?", unit as i16);
            }
        }
    }
    out
}

const RTF_HEADER: &str = concat!(
    r"{\rtf1\ansi\deff0{\fonttbl{\f0 Segoe UI;}{\f1 Segoe UI Symbol;}}",
    r"{\colortbl;\red238\green242\blue247;\red173\green186\blue204;",
    r"\red88\green166\blue255;\red241\green188\blue84;",
    r"\red255\green127\blue135;\red57\green70\blue87;}\viewkind4\uc1 "
);
fn compact_recorded(value: u64, complete: bool) -> String {
    if value == 0 && !complete {
        return "Unavailable".into();
    }
    let (value, unit) = crate::tray::compact(value);
    format!("{value}{unit}{}", if complete { "" } else { "+" })
}

fn overview_report(
    providers: &[&ProviderSnapshot],
    settings: &Settings,
    now: DateTime<Utc>,
    width: i32,
) -> String {
    if providers.is_empty() {
        return rich_report(
            "Reading local usage...\nSources will appear after the initial scan.",
            providers,
        );
    }
    let mut rich = String::from(RTF_HEADER);
    let complete = providers.iter().all(|p| p.tokens_complete);
    let total = compact_recorded(providers.iter().map(|p| p.total).sum(), complete);
    let estimate = providers
        .iter()
        .try_fold(0., |sum, p| p.cost.map(|cost| sum + cost));
    let known = providers
        .iter()
        .flat_map(|p| &p.models)
        .filter_map(|m| m.cost)
        .sum();
    let price = cost(estimate, known).replace(" (partial / unpriced)", "");
    let half = width / 2;
    let _ = writeln!(
        rich,
        "\\pard\\f0\\fs18\\cf2\\sa70\\tx{half} Recorded tokens\\tab API-equivalent cost\\par"
    );
    let _ = writeln!(
        rich,
        "\\pard\\fs44\\b\\cf1\\sa70\\tx{half} {}\\tab {}\\par",
        rtf_escape(&total),
        rtf_escape(&price)
    );
    rich.push_str("\\pard\\fs17\\b0\\cf2\\sa150 Estimate, not your subscription bill.\\par\n");
    if !complete || estimate.is_none() {
        rich.push_str("\\pard\\fs17\\cf4\\sa90 + Partial coverage or unpriced usage. See source details.\\par\n");
    }
    let input = compact_recorded(providers.iter().map(|p| p.tokens.input).sum(), complete);
    let output = compact_recorded(providers.iter().map(|p| p.tokens.output).sum(), complete);
    let read = compact_recorded(
        providers.iter().map(|p| p.tokens.cache_read).sum(),
        complete,
    );
    let write = compact_recorded(
        providers.iter().map(|p| p.tokens.cache_write).sum(),
        complete,
    );
    for (left, right, a, b) in [
        ("Input", "Output", input, output),
        ("Cache read", "Cache write", read, write),
    ] {
        let _ = writeln!(rich, "\\pard\\fs17\\cf2\\b0\\sa30\\tx{half} {left}\\tab {right}\\par\\pard\\fs23\\cf1\\b\\sa100\\tx{half} {}\\tab {}\\par", rtf_escape(&a), rtf_escape(&b));
    }
    rich.push_str("\\pard\\fs20\\b\\cf2\\sb80\\sa100 Plan limits\\par\n");
    for provider in providers {
        let total = compact_recorded(provider.total, provider.tokens_complete);
        let total = if total == "Unavailable" {
            total
        } else {
            format!("{total} tokens")
        };
        let _ = writeln!(
            rich,
            "\\pard\\f0\\fs21\\b\\cf1\\sb100\\sa75\\tqr\\tx{width} {}\\tab {{\\b0\\fs18 {}}}\\par",
            rtf_escape(&clean(&provider.name)),
            rtf_escape(&total)
        );
        if let Some(limits) = &provider.limits {
            let fresh = limits.fetched_at <= now && now - limits.fetched_at < Duration::minutes(15);
            for window in limits.windows() {
                let stale = !fresh || window.resets_at.is_some_and(|reset| reset <= now);
                let color = if stale {
                    2
                } else if window.percent >= settings.critical as f64 {
                    5
                } else if window.percent >= settings.warning as f64 {
                    4
                } else {
                    3
                };
                let state = if stale {
                    " / Stale"
                } else if color == 5 {
                    " / Critical"
                } else if color == 4 {
                    " / Warning"
                } else {
                    ""
                };
                let _ = writeln!(rich, "\\pard\\f0\\fs18\\b0\\cf2\\sa0\\tqr\\tx{width} {}\\tab {{\\cf{color} {:.1}%{state}}}\\par", rtf_escape(&clean(&window.label)), window.percent);
                let bar_width = width;
                let filled =
                    (window.percent.clamp(0., 100.) * bar_width as f64 / 100.).round() as i32;
                rich.push_str("{\\trowd\\trgaph0\\trleft0\\trrh-105");
                let mut cells = 0;
                if filled > 0 {
                    let _ = write!(rich, "\\clcbpat{color}\\cellx{filled}");
                    cells += 1;
                }
                if filled < bar_width {
                    let _ = write!(rich, "\\clcbpat6\\cellx{bar_width}");
                    cells += 1;
                }
                // Sub-point fonts corrupt other text runs in Windows Rich Edit; the row sets the bar height.
                rich.push_str("\\pard\\intbl\\fs12\\sa0\\sb0 ");
                rich.push_str(&"\\cell ".repeat(cells));
                rich.push_str("\\row}\\pard\n");
                let reset = window
                    .resets_at
                    .map(|reset| {
                        if reset <= now {
                            "Awaiting provider reset".into()
                        } else {
                            format!("Resets {}", reset.with_timezone(&Local).format("%a %H:%M"))
                        }
                    })
                    .unwrap_or_else(|| "Reset time unavailable".into());
                let _ = writeln!(
                    rich,
                    "\\pard\\f0\\fs16\\b0\\cf2\\sa50 {}\\par",
                    rtf_escape(&reset)
                );
            }
            if limits.windows().next().is_none() {
                rich.push_str("\\pard\\f0\\fs18\\b0\\cf2\\sa75 No limit windows reported.\\par\n");
            } else if limits.session.is_none() {
                rich.push_str("\\pard\\f0\\fs16\\b0\\cf2\\sa50 No session window reported.\\par\n");
            }
        } else {
            rich.push_str("\\pard\\f0\\fs18\\b0\\cf2\\sa75 Limits unavailable. See Settings or source details.\\par\n");
        }
        rich.push_str("\\pard\\brdrb\\brdrs\\brdrw8\\brdrcf6\\fs12\\sa65 \\par\n");
    }
    rich.push('}');
    rich
}

// ponytail: styles the built-in report vocabulary; use typed text runs if its format becomes configurable.
fn rich_report(text: &str, providers: &[&ProviderSnapshot]) -> String {
    let mut rich = String::from(RTF_HEADER);
    let mut headline = true;
    let mut bar_color = 3;
    for line in text.lines() {
        let line = line.trim_end();
        if line.is_empty() {
            rich.push_str("\\pard\\fs12\\sa0 \\par\n");
            continue;
        }
        if line.starts_with('[')
            && line.ends_with(']')
            && line[1..line.len() - 1]
                .chars()
                .all(|c| c == '#' || c == '-')
        {
            let filled =
                (line.chars().filter(|c| *c == '#').count() * 40 / (line.len() - 2).max(1)).min(40);
            let _ = writeln!(
                rich,
                "\\pard\\sa30\\f1\\fs14\\cf{bar_color} {}\\cf6 {}\\par",
                rtf_escape(&"\u{2584}".repeat(filled)),
                rtf_escape(&"\u{2584}".repeat(40 - filled))
            );
            continue;
        }
        let title = line.starts_with("TODAY /") || line == "USAGE HISTORY";
        let provider = providers
            .iter()
            .any(|p| line == clean(&p.name).to_uppercase());
        let section = matches!(
            line,
            "Official plan limits" | "Tokens by model" | "DAILY TOTALS" | "MODELS IN THIS PERIOD"
        );
        let model = providers
            .iter()
            .flat_map(|p| &p.models)
            .any(|m| line == clean(&m.model));
        let metric = headline && line.ends_with(" tokens") && !line.contains(" / ");
        let estimate = line.ends_with(" estimated token cost");
        let limit = line.contains("% / ");
        let muted = [
            "Source:",
            "Today coverage:",
            "Source read:",
            "Fetched:",
            "Resets ",
            "API-equivalent",
            "Estimate from",
            "No 5-hour",
            "Available:",
        ]
        .iter()
        .any(|prefix| line.starts_with(prefix));
        let color = if limit {
            bar_color = if line.ends_with("STALE") {
                2
            } else if line.ends_with("CRITICAL") {
                5
            } else if line.ends_with("WARNING") {
                4
            } else {
                3
            };
            bar_color
        } else if title || provider {
            3
        } else if muted {
            2
        } else {
            1
        };
        let size = if metric {
            48
        } else if provider {
            30
        } else if estimate {
            24
        } else if muted {
            18
        } else {
            21
        };
        let before = if provider {
            160
        } else if section {
            90
        } else {
            0
        };
        let bold = metric || provider || section || model || limit;
        let display = if let Some(date) = line.strip_prefix("TODAY / ") {
            format!("Today  /  {date}")
        } else if line == "USAGE HISTORY" {
            "Usage history".into()
        } else if line == "DAILY TOTALS" {
            "Daily totals".into()
        } else if line == "MODELS IN THIS PERIOD" {
            "Models in this period".into()
        } else if estimate {
            line.replace("+ (partial / unpriced)", "+")
        } else if provider {
            providers
                .iter()
                .find(|p| line == clean(&p.name).to_uppercase())
                .map(|p| clean(&p.name))
                .unwrap_or_else(|| line.into())
        } else {
            line.into()
        };
        let _ = writeln!(
            rich,
            "\\pard\\f0\\cf{color}\\fs{size}\\b{}\\sb{before}\\sa45 {}\\par",
            u8::from(bold),
            rtf_escape(&display)
        );
        if estimate && line.contains("partial / unpriced") {
            rich.push_str(
                "\\pard\\f0\\fs18\\cf2\\b0\\sa60 Partial estimate; some usage is unpriced.\\par\n",
            );
        }
        if metric {
            headline = false;
        }
    }
    rich.push('}');
    rich
}

fn source(text: &mut String, provider: &ProviderSnapshot) {
    let _ = writeln!(
        text,
        "Source: {}\nToday coverage: {}",
        clean(&provider.source),
        if provider.tokens_complete {
            "complete recorded counts"
        } else {
            "partial / unavailable"
        }
    );
    let read = provider
        .source_updated_at
        .map(|at| at.with_timezone(&Local).format("%b %d %H:%M").to_string())
        .unwrap_or_else(|| "not read yet".into());
    let _ = writeln!(text, "Source read: {read}");
}
fn today_report(
    providers: &[&ProviderSnapshot],
    settings: &Settings,
    now: DateTime<Utc>,
) -> String {
    if providers.is_empty() {
        return "Reading local usage...\nSources will appear after the initial scan.".into();
    }
    let total = providers.iter().map(|p| p.total).sum();
    let complete = providers.iter().all(|p| p.tokens_complete);
    let estimate = providers
        .iter()
        .try_fold(0., |sum, p| p.cost.map(|n| sum + n));
    let known = providers
        .iter()
        .flat_map(|p| &p.models)
        .filter_map(|m| m.cost)
        .sum();
    let mut text = format!(
        "TODAY / {}\n\n{} tokens\n{} estimated token cost\n\n",
        now.with_timezone(&Local).format("%b %d, %Y"),
        recorded(total, complete),
        cost(estimate, known)
    );
    for (label, count) in [
        ("Input", providers.iter().map(|p| p.tokens.input).sum()),
        ("Output", providers.iter().map(|p| p.tokens.output).sum()),
        (
            "Cache write",
            providers.iter().map(|p| p.tokens.cache_write).sum(),
        ),
        (
            "Cache read",
            providers.iter().map(|p| p.tokens.cache_read).sum(),
        ),
    ] {
        let _ = writeln!(text, "{label}: {}", recorded(count, complete));
    }
    let _ = writeln!(text, "\nAPI-equivalent cost, not your subscription bill.");
    for provider in providers {
        let _ = writeln!(
            text,
            "\n{}\n{} / {} tokens\n",
            clean(&provider.name).to_uppercase(),
            clean(&provider.subtitle),
            recorded(provider.total, provider.tokens_complete)
        );
        let _ = writeln!(text, "Official plan limits");
        if let Some(limits) = &provider.limits {
            let fresh = limits.fetched_at <= now && now - limits.fetched_at < Duration::minutes(15);
            let _ = writeln!(
                text,
                "Fetched: {}",
                limits
                    .fetched_at
                    .with_timezone(&Local)
                    .format("%b %d %H:%M")
            );
            for window in limits.windows() {
                let expired = window.resets_at.is_some_and(|reset| reset <= now);
                let state = if !fresh || expired {
                    "STALE"
                } else if window.percent >= settings.critical as f64 {
                    "CRITICAL"
                } else if window.percent >= settings.warning as f64 {
                    "WARNING"
                } else {
                    "Current"
                };
                let fill = window.percent.round().clamp(0., 100.) as usize;
                let _ = writeln!(
                    text,
                    "{}: {:.1}% / {state}\n[{}{}]",
                    clean(&window.label),
                    window.percent,
                    "#".repeat(fill),
                    "-".repeat(100 - fill)
                );
                let reset = window
                    .resets_at
                    .map(|reset| {
                        if reset <= now {
                            "Awaiting provider reset".into()
                        } else {
                            format!(
                                "Resets {}",
                                reset.with_timezone(&Local).format("%b %d %H:%M")
                            )
                        }
                    })
                    .unwrap_or_else(|| "Reset time unavailable".into());
                let _ = writeln!(text, "{reset}");
            }
            if limits.session.is_some() {
                let forecast = if !fresh
                    || limits
                        .session
                        .as_ref()
                        .is_some_and(|w| w.resets_at.is_some_and(|r| r <= now))
                {
                    "Waiting for fresh limit data".into()
                } else {
                    match provider.forecast.state.as_str() {
                        "hits_limit" => provider
                            .forecast
                            .hits_at
                            .map(|at| {
                                format!(
                                    "May hit limit around {}",
                                    at.with_timezone(&Local).format("%H:%M")
                                )
                            })
                            .unwrap_or_else(|| "Forecast unavailable".into()),
                        "reached" => "Session limit reached".into(),
                        "not_on_pace" => "Not on pace to hit limit".into(),
                        _ => "Not enough recent activity to forecast".into(),
                    }
                };
                let _ = writeln!(text, "Forecast: {forecast}\nEstimate from recent local token flow; other devices and model weights can change it.");
            } else {
                let _ = writeln!(
                    text,
                    "No 5-hour window reported. Session forecast unavailable."
                );
            }
        } else {
            let _ = writeln!(text, "Limits unavailable.");
        }
        if let Some(message) = &provider.limits_message {
            let _ = writeln!(text, "{}", clean(message));
        }
    }
    for provider in providers {
        let _ = writeln!(
            text,
            "\n{}\nTokens by model",
            clean(&provider.name).to_uppercase()
        );
        source(&mut text, provider);
        for model in &provider.models {
            let _ = writeln!(
                text,
                "{}\n  {} tokens / {}\n  Input {} / Output {}\n  Cache write {} / Read {}",
                clean(&model.model),
                number(model.total),
                cost(model.cost, 0.),
                number(model.tokens.input),
                number(model.tokens.output),
                number(model.tokens.cache_write),
                number(model.tokens.cache_read)
            );
        }
        if provider.models.is_empty() {
            let _ = writeln!(
                text,
                "{}",
                if provider.tokens_complete {
                    "No recorded tokens today."
                } else {
                    "Token counts unavailable in this source."
                }
            );
        }
        for message in &provider.messages {
            let _ = writeln!(text, "\n{}", clean(message));
        }
    }
    text
}
fn history_report(providers: &[&ProviderSnapshot], start: NaiveDate, end: NaiveDate) -> String {
    let rows: Vec<_> = providers
        .iter()
        .flat_map(|p| {
            p.history
                .iter()
                .filter(move |d| d.day >= start && d.day <= end)
                .map(move |d| (*p, d))
        })
        .collect();
    let total = rows.iter().map(|(_, d)| d.total).sum();
    let complete = rows.iter().all(|(_, d)| d.tokens_complete);
    let estimate = rows
        .iter()
        .try_fold(0., |sum, (_, d)| d.cost.map(|n| sum + n));
    let known = rows
        .iter()
        .flat_map(|(_, d)| &d.models)
        .filter_map(|m| m.cost)
        .sum();
    let mut text = format!(
        "USAGE HISTORY\n{start} to {end}\n\n{} tokens\n{} estimated token cost\n{}\n",
        recorded(total, complete),
        cost(estimate, known),
        if complete {
            "Complete recorded counts"
        } else {
            "Incomplete source coverage"
        }
    );
    if let Some((first, last)) = bounds(providers) {
        let _ = writeln!(
            text,
            "Available: {first} to {last}\nAPI-equivalent cost, not your subscription bill."
        );
    }
    let mut days: BTreeMap<NaiveDate, (u64, bool, Option<f64>, f64)> = BTreeMap::new();
    let mut models: BTreeMap<String, (u64, Option<f64>)> = BTreeMap::new();
    for (provider, day) in rows {
        let item = days.entry(day.day).or_insert((0, true, Some(0.), 0.));
        item.0 += day.total;
        item.1 &= day.tokens_complete;
        item.2 = item.2.zip(day.cost).map(|(a, b)| a + b);
        item.3 += day
            .models
            .iter()
            .filter_map(|model| model.cost)
            .sum::<f64>();
        for model in &day.models {
            let item = models
                .entry(format!(
                    "{} / {}",
                    clean(&provider.name),
                    clean(&model.model)
                ))
                .or_insert((0, Some(0.)));
            item.0 += model.total;
            item.1 = item.1.zip(model.cost).map(|(a, b)| a + b);
        }
    }
    let _ = writeln!(text, "\nDAILY TOTALS");
    for (day, (tokens, complete, estimate, known)) in days.iter().rev() {
        let _ = writeln!(
            text,
            "{day} / {} tokens / {}",
            recorded(*tokens, *complete),
            cost(*estimate, *known)
        );
    }
    let _ = writeln!(text, "\nMODELS IN THIS PERIOD");
    for (model, (tokens, estimate)) in models {
        let _ = writeln!(
            text,
            "{model}\n  {} tokens / {}",
            number(tokens),
            cost(estimate, 0.)
        );
    }
    for provider in providers {
        let _ = writeln!(text, "\n{}", clean(&provider.name));
        source(&mut text, provider);
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::usage::{summarize, Entry, LimitWindow, Limits, Pricing, Tokens, UsagePart};
    #[test]
    fn rich_report_escapes_source_text_and_styles_stale_limits() {
        assert_eq!(
            rtf_escape("{x}\\\u{e9} \u{1f98a}"),
            "\\{x\\}\\\\\\u233? \\u-10178?\\u-8822?"
        );
        let rich = rich_report(
            "TODAY / Sep 12\n\n1,100+ tokens\n95.0% / STALE\n[##########]\n{untrusted}\\source",
            &[],
        );
        assert!(rich.contains("\\fs48\\b1"));
        assert!(rich.contains("\\f1\\fs14\\cf2"));
        assert!(rich.contains("\\{untrusted\\}\\\\source"));
        assert!(!rich.contains("[##########]"));
    }
    #[test]
    fn dark_overview_keeps_all_providers_and_marks_missing_coverage() {
        let now: DateTime<Utc> = "2026-09-12T18:00:00Z".parse().unwrap();
        let pricing = Pricing::parse(include_str!("../../pricing.json")).unwrap();
        let mut claude = summarize(vec![], &pricing, now);
        claude.name = "Claude".into();
        claude.total = 5_200_000;
        claude.tokens.input = 500_000;
        claude.tokens.output = 200_000;
        claude.tokens.cache_read = 4_400_000;
        claude.tokens.cache_write = 100_000;
        claude.cost = Some(8.42);
        claude.limits = Some(Limits {
            session: Some(LimitWindow {
                label: "5-hour session".into(),
                percent: 42.,
                resets_at: Some(now + Duration::hours(2)),
            }),
            weekly: Some(LimitWindow {
                label: "Weekly".into(),
                percent: 61.,
                resets_at: Some(now + Duration::days(1)),
            }),
            scoped: vec![],
            fetched_at: now,
        });
        let mut codex = claude.clone();
        codex.name = "Codex / ChatGPT".into();
        codex.total = 7_200_000;
        codex.tokens.input = 700_000;
        codex.tokens.cache_read = 6_200_000;
        codex.cost = Some(10.);
        for provider in [&mut claude, &mut codex] {
            provider.models = vec![crate::usage::ModelUsage {
                model: "Demo model".into(),
                tokens: provider.tokens.clone(),
                total: provider.total,
                cost: provider.cost,
            }];
        }
        codex.limits.as_mut().unwrap().session = None;
        codex
            .limits
            .as_mut()
            .unwrap()
            .weekly
            .as_mut()
            .unwrap()
            .percent = 78.;
        let mut cursor = summarize(vec![], &pricing, now);
        cursor.name = "Cursor".into();
        cursor.mark_incomplete();
        let rich = overview_report(&[&claude, &codex, &cursor], &Settings::default(), now, 6500);
        for text in [
            "12.4M+",
            "Claude",
            "Codex / ChatGPT",
            "Cursor",
            "Unavailable",
            "78.0% / Warning",
            "No session window reported",
        ] {
            assert!(rich.contains(text));
        }
        #[cfg(windows)]
        unsafe {
            native::verify_rich_edit(
                &rich,
                &["12.4M+", "Cursor", "Unavailable", "78.0% / Warning"],
                "dark-window",
            );
        }
    }

    #[test]
    fn native_dates_and_reports_preserve_partial_costs_and_stale_limits() {
        let now: DateTime<Utc> = "2026-09-12T18:00:00Z".parse().unwrap();
        let today = now.with_timezone(&Local).date_naive();
        let oldest = today - Duration::days(89);
        assert_eq!(
            range(Period::Week, (oldest, today), (oldest, today)),
            Ok((today - Duration::days(6), today))
        );
        assert_eq!(
            range(Period::Month, (oldest, today), (oldest, today)),
            Ok((today.with_day(1).unwrap(), today))
        );
        assert_eq!(
            range(Period::Custom, (oldest, today), (oldest, today)),
            Ok((oldest, today))
        );
        assert!(range(
            Period::Custom,
            (oldest - Duration::days(1), today),
            (oldest, today)
        )
        .is_err());
        assert!(range(Period::Custom, (today, oldest), (oldest, today)).is_err());
        let tokens = Tokens {
            input: 1000,
            output: 100,
            ..Tokens::default()
        };
        let mut provider = summarize(
            vec![Entry {
                key: ("test".into(), "test".into()),
                at: now,
                model: "gpt-5.6-sol".into(),
                tokens: tokens.clone(),
                parts: vec![UsagePart {
                    model: "gpt-5.6-sol".into(),
                    tokens,
                    billable: true,
                    cost_unavailable: false,
                }],
            }],
            &Pricing::parse(include_str!("../../pricing.json")).unwrap(),
            now,
        );
        provider.name = "Codex".into();
        provider.source = "Local transcripts".into();
        provider.limits = Some(Limits {
            session: Some(LimitWindow {
                label: "5-hour session".into(),
                percent: 95.,
                resets_at: Some(now + Duration::hours(1)),
            }),
            weekly: None,
            scoped: vec![],
            fetched_at: now - Duration::hours(1),
        });
        provider.mark_incomplete();
        let report = today_report(&[&provider], &Settings::default(), now);
        assert!(report.contains("1,100+ tokens"));
        assert!(report.contains("partial / unpriced"));
        assert!(report.contains("95.0% / STALE"));
        assert!(report.contains("Waiting for fresh limit data"));
        #[cfg(windows)]
        unsafe {
            native::verify_rich_edit(
                &rich_report(&report, &[&provider]),
                &[
                    "1,100+ tokens",
                    "95.0% / STALE",
                    "some usage is unpriced",
                    "Waiting for fresh limit data",
                ],
                "details",
            );
        }
        let overview = overview_report(&[&provider], &Settings::default(), now, 6420);
        assert!(overview.contains("1.1K+") && overview.contains("95.0% / Stale"));
        assert!(overview.contains("Partial coverage or unpriced usage"));
        provider.limits.as_mut().unwrap().fetched_at = now;
        assert!(
            overview_report(&[&provider], &Settings::default(), now, 6420)
                .contains("95.0% / Critical")
        );
        provider
            .limits
            .as_mut()
            .unwrap()
            .session
            .as_mut()
            .unwrap()
            .percent = 78.;
        assert!(
            overview_report(&[&provider], &Settings::default(), now, 6420)
                .contains("78.0% / Warning")
        );
        provider
            .limits
            .as_mut()
            .unwrap()
            .session
            .as_mut()
            .unwrap()
            .resets_at = Some(now);
        assert!(
            overview_report(&[&provider], &Settings::default(), now, 6420)
                .contains("78.0% / Stale")
        );
        provider.limits = None;
        provider.total = 0;
        let unavailable = overview_report(&[&provider], &Settings::default(), now, 6420);
        assert!(unavailable.contains("Unavailable") && !unavailable.contains("0.0%"));
        provider.total = 1100;
        #[cfg(windows)]
        unsafe {
            native::verify_rich_edit(
                &overview,
                &[
                    "Recorded tokens",
                    "1.1K+",
                    "95.0% / Stale",
                    "Partial coverage",
                ],
                "overview",
            );
        }
        let history = history_report(&[&provider], oldest, today);
        assert!(
            history.contains("1,100+ tokens") && history.contains("Incomplete source coverage")
        );
        assert!(history.contains(&format!(
            "{today} / 1,100+ tokens / $0.01+ (partial / unpriced)"
        )));
        assert!(history.contains("Codex / gpt-5.6-sol"));
        #[cfg(windows)]
        unsafe {
            native::verify_rich_edit(
                &rich_report(&history, &[&provider]),
                &[
                    "Usage history",
                    "1,100+ tokens",
                    "Incomplete source coverage",
                    "Daily totals",
                ],
                "history",
            );
        }
        assert_eq!(number(1_234_567), "1,234,567");
        assert_eq!(clean("model\0\ninjected"), "model  injected");
    }
}

#[cfg(windows)]
mod native {
    use super::*;
    use crate::{desktop, native_settings, native_theme as theme};
    use std::{
        cell::RefCell,
        mem::{size_of, zeroed},
        ptr::{null, null_mut},
        sync::mpsc,
    };
    use tauri::Manager;
    use windows_sys::Win32::{
        Foundation::*,
        Graphics::Gdi::*,
        System::LibraryLoader::{GetModuleHandleW, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32},
        UI::{Controls::*, HiDpi::*, Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
    };
    const UPDATE: u32 = WM_APP + 81;
    const SHOW: u32 = WM_APP + 82;
    const HIDE: u32 = WM_APP + 83;
    const TOGGLE: u32 = WM_APP + 84;
    const SHUTDOWN: u32 = WM_APP + 85;
    const PROVIDER: i32 = 100;
    const TODAY: i32 = 101;
    const HISTORY: i32 = 102;
    const SETTINGS: i32 = 103;
    const REFRESH: i32 = 104;
    const PERIOD: i32 = 110;
    const FROM: i32 = 111;
    const TO: i32 = 112;
    const EXPORT: i32 = 113;
    const REPORT: i32 = 120;
    const STATUS: i32 = 121;
    const DETAILS: i32 = 124;
    const DATE: i32 = 125;
    // richedit.h messages are not exposed by windows-sys 0.61.
    const EM_SETTEXTEX: u32 = WM_USER + 97;
    const EM_SETBKGNDCOLOR: u32 = WM_USER + 67;
    const EM_GETSCROLLPOS: u32 = WM_USER + 221;
    const EM_SETSCROLLPOS: u32 = WM_USER + 222;
    #[repr(C)]
    struct SetTextEx {
        flags: u32,
        codepage: u32,
    }

    unsafe fn set_rich_text(hwnd: HWND, rich: &str) {
        let options = SetTextEx {
            flags: 0,
            codepage: 0,
        };
        let bytes = std::ffi::CString::new(rich).expect("RTF escapes all control characters");
        SendMessageW(
            hwnd,
            EM_SETTEXTEX,
            &options as *const _ as usize,
            bytes.as_ptr() as isize,
        );
    }
    const STYLE: u32 = WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_CLIPCHILDREN;
    const EX_STYLE: u32 = WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_CONTROLPARENT;

    #[derive(Clone)]
    pub struct Handle {
        hwnd: usize,
    }
    impl Handle {
        pub fn update(&self) {
            unsafe {
                PostMessageW(self.hwnd as HWND, UPDATE, 0, 0);
            }
        }
        pub fn show(&self) {
            unsafe {
                PostMessageW(self.hwnd as HWND, SHOW, 0, 0);
            }
        }
        pub fn hide(&self) {
            unsafe {
                PostMessageW(self.hwnd as HWND, HIDE, 0, 0);
            }
        }
        pub fn toggle(&self) {
            unsafe {
                PostMessageW(self.hwnd as HWND, TOGGLE, 0, 0);
            }
        }
        pub fn close(&self) {
            unsafe {
                PostMessageW(self.hwnd as HWND, SHUTDOWN, 0, 0);
            }
        }
    }
    fn wide(value: &str) -> Vec<u16> {
        value
            .replace('\0', " ")
            .encode_utf16()
            .chain(Some(0))
            .collect()
    }
    fn scale(value: i32, dpi: u32) -> i32 {
        (value * dpi as i32 + 48) / 96
    }
    unsafe fn set_text(hwnd: HWND, value: &str) {
        SetWindowTextW(hwnd, wide(value).as_ptr());
    }
    unsafe fn child(
        parent: HWND,
        id: i32,
        class: &str,
        name: &str,
        style: u32,
    ) -> Result<HWND, String> {
        let hwnd = CreateWindowExW(
            0,
            wide(class).as_ptr(),
            wide(name).as_ptr(),
            WS_CHILD | WS_VISIBLE | theme::style(class, style),
            0,
            0,
            0,
            0,
            parent,
            id as HMENU,
            GetModuleHandleW(null()),
            null(),
        );
        if hwnd.is_null() {
            Err(format!("Cannot create native {name} control."))
        } else {
            theme::control(hwnd, class);
            Ok(hwnd)
        }
    }
    unsafe fn set_date(hwnd: HWND, day: NaiveDate) {
        let value = SYSTEMTIME {
            wYear: day.year() as u16,
            wMonth: day.month() as u16,
            wDay: day.day() as u16,
            ..zeroed()
        };
        SendMessageW(
            hwnd,
            DTM_SETSYSTEMTIME,
            GDT_VALID as usize,
            &value as *const _ as isize,
        );
    }
    unsafe fn get_date(hwnd: HWND) -> Option<NaiveDate> {
        let mut value: SYSTEMTIME = zeroed();
        if SendMessageW(hwnd, DTM_GETSYSTEMTIME, 0, &mut value as *mut _ as isize)
            != GDT_VALID as isize
        {
            return None;
        }
        NaiveDate::from_ymd_opt(value.wYear as i32, value.wMonth as u32, value.wDay as u32)
    }
    unsafe fn date_bounds(hwnd: HWND, available: (NaiveDate, NaiveDate)) {
        let values = [available.0, available.1].map(|day| SYSTEMTIME {
            wYear: day.year() as u16,
            wMonth: day.month() as u16,
            wDay: day.day() as u16,
            ..zeroed()
        });
        SendMessageW(
            hwnd,
            DTM_SETRANGE,
            (GDTR_MIN | GDTR_MAX) as usize,
            values.as_ptr() as isize,
        );
    }

    fn control(controls: &[(i32, HWND)], id: i32) -> HWND {
        controls
            .iter()
            .find(|(key, _)| *key == id)
            .map(|(_, hwnd)| *hwnd)
            .unwrap_or(null_mut())
    }
    unsafe fn create_controls(hwnd: HWND) -> Result<Vec<(i32, HWND)>, String> {
        let mut children = vec![];
        for (id, class, label, style) in [
            (DATE, "STATIC", "", 0),
            (DETAILS, "BUTTON", "&Models and source details", WS_TABSTOP),
            (
                TODAY,
                "BUTTON",
                "&Today",
                WS_TABSTOP | WS_GROUP | BS_AUTORADIOBUTTON as u32 | BS_PUSHLIKE as u32,
            ),
            (
                HISTORY,
                "BUTTON",
                "&History",
                WS_TABSTOP | BS_AUTORADIOBUTTON as u32 | BS_PUSHLIKE as u32,
            ),
            (
                SETTINGS,
                "BUTTON",
                "&Settings",
                WS_TABSTOP | BS_AUTORADIOBUTTON as u32 | BS_PUSHLIKE as u32,
            ),
            (REFRESH, "BUTTON", "&Refresh", WS_TABSTOP | WS_GROUP),
            (
                PROVIDER,
                "COMBOBOX",
                "Usage provider",
                WS_TABSTOP | CBS_DROPDOWNLIST as u32 | WS_VSCROLL,
            ),
            (131, "STATIC", "P&eriod", 0),
            (
                PERIOD,
                "COMBOBOX",
                "History period",
                WS_TABSTOP | CBS_DROPDOWNLIST as u32 | WS_VSCROLL,
            ),
            (132, "STATIC", "&From", 0),
            (
                FROM,
                "SysDateTimePick32",
                "From date",
                WS_TABSTOP | DTS_SHORTDATECENTURYFORMAT,
            ),
            (133, "STATIC", "T&o", 0),
            (
                TO,
                "SysDateTimePick32",
                "To date",
                WS_TABSTOP | DTS_SHORTDATECENTURYFORMAT,
            ),
            (EXPORT, "BUTTON", "Export &CSV", WS_TABSTOP),
            (
                REPORT,
                "RICHEDIT50W",
                "Usage report",
                WS_TABSTOP
                    | WS_VSCROLL
                    | ES_MULTILINE as u32
                    | ES_AUTOVSCROLL as u32
                    | ES_READONLY as u32,
            ),
            (STATUS, "EDIT", "", ES_MULTILINE as u32 | ES_READONLY as u32),
        ] {
            children.push((id, child(hwnd, id, class, label, style)?));
        }
        Ok(children)
    }
    unsafe fn layout_controls(
        hwnd: HWND,
        controls: &[(i32, HWND)],
        dpi: u32,
        view: View,
        details: bool,
    ) -> [i32; 4] {
        let mut area: RECT = zeroed();
        GetClientRect(hwnd, &mut area);
        let s = |value| scale(value, dpi);
        let width = area.right;
        let place = |id, x, y, w, h| {
            MoveWindow(control(controls, id), x, y, w, h, 1);
        };
        place(TODAY, s(20), s(10), s(88), s(32));
        place(HISTORY, s(116), s(10), s(88), s(32));
        place(SETTINGS, s(212), s(10), s(88), s(32));
        place(REFRESH, width - s(108), s(10), s(88), s(32));
        place(PROVIDER, s(20), s(57), width - s(168), s(220));
        place(DATE, width - s(128), s(62), s(108), s(22));
        place(131, s(20), s(109), s(48), s(24));
        place(PERIOD, s(76), s(103), width - s(212), s(190));
        place(EXPORT, width - s(124), s(103), s(104), s(28));
        place(132, s(20), s(151), s(40), s(22));
        place(FROM, s(64), s(143), (width - s(170)) / 2, s(28));
        place(133, width / 2 + s(5), s(151), s(28), s(22));
        place(TO, width / 2 + s(35), s(143), width / 2 - s(55), s(28));
        let top = if view == View::History {
            s(190)
        } else {
            s(103)
        };
        let bottom = if view == View::Today { s(92) } else { s(48) };
        let report_height = (area.bottom - top - bottom).max(s(40));
        place(REPORT, s(20), top, width - s(40), report_height);
        let inset = RECT {
            left: s(2),
            top: 0,
            right: width - s(62),
            bottom: report_height,
        };
        SendMessageW(
            control(controls, REPORT),
            EM_SETRECT,
            0,
            &inset as *const _ as isize,
        );
        place(DETAILS, s(20), area.bottom - s(79), width - s(40), s(32));
        ShowWindow(
            control(controls, DETAILS),
            if view == View::Today {
                SW_SHOW
            } else {
                SW_HIDE
            },
        );
        set_text(
            control(controls, DETAILS),
            if details {
                "Back to &overview"
            } else {
                "&Models and source details"
            },
        );
        place(STATUS, s(20), area.bottom - s(34), width - s(40), s(26));
        for id in [PROVIDER, DATE] {
            ShowWindow(
                control(controls, id),
                if view == View::Settings {
                    SW_HIDE
                } else {
                    SW_SHOW
                },
            );
        }
        let report_visible = view != View::Settings;
        for id in [REPORT, STATUS] {
            ShowWindow(
                control(controls, id),
                if report_visible { SW_SHOW } else { SW_HIDE },
            );
        }
        for id in [PERIOD, FROM, TO, EXPORT, 131, 132, 133] {
            ShowWindow(
                control(controls, id),
                if view == View::History {
                    SW_SHOW
                } else {
                    SW_HIDE
                },
            );
        }
        for (id, tab_view) in [
            (TODAY, View::Today),
            (HISTORY, View::History),
            (SETTINGS, View::Settings),
        ] {
            SendMessageW(
                control(controls, id),
                BM_SETCHECK,
                if view == tab_view {
                    BST_CHECKED
                } else {
                    BST_UNCHECKED
                } as usize,
                0,
            );
        }
        [
            s(20),
            s(66),
            width - s(40),
            (area.bottom - s(82)).max(s(80)),
        ]
    }
    unsafe fn ui_font(dpi: u32) -> HFONT {
        CreateFontW(
            -scale(14, dpi),
            0,
            0,
            0,
            FW_NORMAL as i32,
            0,
            0,
            0,
            DEFAULT_CHARSET as u32,
            0,
            0,
            CLEARTYPE_QUALITY as u32,
            0,
            wide("Segoe UI").as_ptr(),
        )
    }
    struct Data {
        app: tauri::AppHandle,
        pane: native_settings::Pane,
        settings: Settings,
        provider_ids: Vec<String>,
        provider: String,
        view: View,
        period: Period,
        controls: Vec<(i32, HWND)>,
        dpi: u32,
        font: HFONT,
        details: bool,
        rendered: String,
        message: String,
        last_focus: HWND,
    }
    impl Drop for Data {
        fn drop(&mut self) {
            unsafe {
                DeleteObject(self.font);
            }
        }
    }
    impl Data {
        fn control(&self, id: i32) -> HWND {
            control(&self.controls, id)
        }
        unsafe fn fonts(&mut self) {
            let old = self.font;
            self.font = ui_font(self.dpi);
            for (id, hwnd) in &self.controls {
                if *id == REPORT {
                    SendMessageW(*hwnd, WM_USER + 225, self.dpi as usize, 96); // EM_SETZOOM
                    continue;
                }
                SendMessageW(*hwnd, WM_SETFONT, self.font as usize, 1);
            }
            DeleteObject(old);
        }
        unsafe fn providers(&mut self) {
            let combo = self.control(PROVIDER);
            self.provider_ids = std::iter::once("all".to_string())
                .chain(self.settings.providers.clone())
                .collect();
            if !self.provider_ids.contains(&self.provider) {
                self.provider = "all".into();
            }
            SendMessageW(combo, CB_RESETCONTENT, 0, 0);
            for id in &self.provider_ids {
                let name = match id.as_str() {
                    "claude" => "Claude",
                    "chatgpt" => "ChatGPT",
                    "cursor" => "Cursor",
                    _ => "All providers",
                };
                SendMessageW(combo, CB_ADDSTRING, 0, wide(name).as_ptr() as isize);
            }
            SendMessageW(
                combo,
                CB_SETCURSEL,
                self.provider_ids
                    .iter()
                    .position(|id| *id == self.provider)
                    .unwrap_or(0),
                0,
            );
        }
        unsafe fn layout(&self, hwnd: HWND) {
            let [x, y, width, height] =
                layout_controls(hwnd, &self.controls, self.dpi, self.view, self.details);
            self.pane.layout(x, y, width, height, self.dpi);
            self.pane.show(self.view == View::Settings);
        }
        unsafe fn render(&mut self, hwnd: HWND, reset_scroll: bool) {
            // Notifications carry no copied state: settings saves and worker publications can race.
            let snapshot = desktop::get_snapshot(self.app.state());
            let settings = desktop::get_settings(self.app.state());
            if self.settings != settings {
                self.settings = settings;
                self.providers();
                self.pane.update(&self.settings);
            }
            self.layout(hwnd);
            if self.view == View::Settings {
                return;
            }
            let mut text =
                "Reading local usage...\r\nSources will appear after the initial scan.".to_string();
            let mut status = self.message.clone();
            EnableWindow(self.control(EXPORT), 0);
            if let Some(snapshot) = &snapshot {
                let providers = selected(snapshot, &self.settings, &self.provider);
                text = if self.view == View::Today {
                    today_report(&providers, &self.settings, Utc::now())
                } else if let Some(available) = bounds(&providers) {
                    let custom = (
                        get_date(self.control(FROM)).unwrap_or(available.0),
                        get_date(self.control(TO)).unwrap_or(available.1),
                    );
                    let custom_enabled = self.period == Period::Custom;
                    for id in [FROM, TO] {
                        date_bounds(self.control(id), available);
                        EnableWindow(self.control(id), custom_enabled as i32);
                    }
                    match range(self.period, custom, available) {
                        Ok((start, end)) => {
                            if !custom_enabled {
                                set_date(self.control(FROM), start);
                                set_date(self.control(TO), end);
                            }
                            EnableWindow(self.control(EXPORT), 1);
                            history_report(&providers, start, end)
                        }
                        Err(error) => error.into(),
                    }
                } else {
                    "History will appear after the initial source scan.".into()
                };
                if let Some(message) = &snapshot.message {
                    let _ = writeln!(text, "\n{}", clean(message));
                }
                if status.is_empty() {
                    status = format!(
                        "{} source files / Updated {}",
                        providers.iter().map(|p| p.files).sum::<usize>(),
                        snapshot.updated_at.with_timezone(&Local).format("%H:%M:%S")
                    );
                }
            }
            let providers = snapshot
                .as_ref()
                .map(|snapshot| selected(snapshot, &self.settings, &self.provider))
                .unwrap_or_default();
            let mut client: RECT = zeroed();
            GetClientRect(hwnd, &mut client);
            text = if self.view == View::Today && !self.details {
                let width = (client.right * 96 / self.dpi as i32 - 66).max(240) * 15;
                let mut overview = overview_report(&providers, &self.settings, Utc::now(), width);
                if let Some(message) = snapshot
                    .as_ref()
                    .and_then(|snapshot| snapshot.message.as_ref())
                {
                    overview.pop();
                    let _ = write!(
                        overview,
                        "\\pard\\f0\\fs18\\cf4 {}\\par}}",
                        rtf_escape(&clean(message))
                    );
                }
                overview
            } else {
                rich_report(&text, &providers)
            };
            set_text(
                self.control(DATE),
                &Utc::now()
                    .with_timezone(&Local)
                    .format("%b %d, %Y")
                    .to_string(),
            );
            let report = self.control(REPORT);
            if self.rendered != text {
                let mut scroll: POINT = zeroed();
                if !reset_scroll {
                    SendMessageW(report, EM_GETSCROLLPOS, 0, &mut scroll as *mut _ as isize);
                }
                SendMessageW(report, WM_SETREDRAW, 0, 0);
                let mut begin: u32 = 0;
                let mut end: u32 = 0;
                SendMessageW(
                    report,
                    EM_GETSEL,
                    &mut begin as *mut _ as usize,
                    &mut end as *mut _ as isize,
                );
                set_rich_text(report, &text);
                SendMessageW(
                    report,
                    EM_SETSEL,
                    if reset_scroll { 0 } else { begin as usize },
                    if reset_scroll { 0 } else { end as isize },
                );
                SendMessageW(report, EM_SETSCROLLPOS, 0, &scroll as *const _ as isize);
                SendMessageW(report, WM_SETREDRAW, 1, 0);
                InvalidateRect(report, null(), 1);
                self.rendered = text;
            } else if reset_scroll {
                SendMessageW(report, EM_SETSEL, 0, 0);
                let scroll: POINT = zeroed();
                SendMessageW(report, EM_SETSCROLLPOS, 0, &scroll as *const _ as isize);
            }
            set_text(self.control(STATUS), &status);
        }
        unsafe fn export(&mut self) {
            let Some(start) = get_date(self.control(FROM)) else {
                self.message = "Choose a valid From date.".into();
                return;
            };
            let Some(end) = get_date(self.control(TO)) else {
                self.message = "Choose a valid To date.".into();
                return;
            };
            let provider = (self.provider != "all").then(|| self.provider.clone());
            self.message = match desktop::export_history(
                self.app.state(),
                start.to_string(),
                end.to_string(),
                provider,
            ) {
                Ok(path) => format!("Saved to {path}"),
                Err(error) => error,
            };
        }
    }

    unsafe fn create_window(procedure: WNDPROC) -> Result<HWND, String> {
        let controls = INITCOMMONCONTROLSEX {
            dwSize: size_of::<INITCOMMONCONTROLSEX>() as u32,
            dwICC: ICC_DATE_CLASSES,
        };
        if InitCommonControlsEx(&controls) == 0 {
            return Err("Cannot initialize Windows controls.".into());
        }
        // Load only the Windows system copy; retain it for the process lifetime.
        if LoadLibraryExW(
            wide("msftedit.dll").as_ptr(),
            null_mut(),
            LOAD_LIBRARY_SEARCH_SYSTEM32,
        )
        .is_null()
        {
            return Err("Cannot load Windows Rich Edit.".into());
        }
        let class = wide("CipherMeterPopover");
        let wc = WNDCLASSW {
            lpfnWndProc: procedure,
            hInstance: GetModuleHandleW(null()),
            lpszClassName: class.as_ptr(),
            hCursor: LoadCursorW(null_mut(), IDC_ARROW),
            hbrBackground: theme::brush(false),
            ..zeroed()
        };
        if RegisterClassW(&wc) == 0 && GetLastError() != ERROR_CLASS_ALREADY_EXISTS {
            return Err("Cannot register the native usage window.".into());
        }
        let hwnd = CreateWindowExW(
            EX_STYLE,
            class.as_ptr(),
            wide(&desktop::app_name()).as_ptr(),
            STYLE,
            0,
            0,
            450,
            640,
            null_mut(),
            null_mut(),
            GetModuleHandleW(null()),
            null(),
        );
        if hwnd.is_null() {
            return Err("Cannot create the native usage window.".into());
        }
        theme::caption(hwnd);
        Ok(hwnd)
    }
    unsafe fn create(app: tauri::AppHandle) -> Result<HWND, String> {
        let hwnd = create_window(Some(procedure))?;
        let result = (|| {
            let children = create_controls(hwnd)?;
            let pane = native_settings::create(hwnd, app.clone())?;
            let settings = desktop::get_settings(app.state());
            let mut data = Data {
                app,
                pane,
                settings,
                provider_ids: vec![],
                provider: "all".into(),
                view: View::Today,
                period: Period::Week,
                controls: children,
                dpi: GetDpiForWindow(hwnd).max(96),
                font: null_mut(),
                details: false,
                rendered: String::new(),
                message: String::new(),
                last_focus: null_mut(),
            };
            SendMessageW(data.control(REPORT), EM_SETLIMITTEXT, 0x7ffffffe, 0);
            SendMessageW(
                data.control(REPORT),
                EM_SETBKGNDCOLOR,
                0,
                theme::BACKGROUND as isize,
            );
            for name in ["Today", "Last 7 days", "This month", "Custom dates"] {
                SendMessageW(
                    data.control(PERIOD),
                    CB_ADDSTRING,
                    0,
                    wide(name).as_ptr() as isize,
                );
            }
            SendMessageW(data.control(PERIOD), CB_SETCURSEL, 1, 0);
            let today = Utc::now().with_timezone(&Local).date_naive();
            for (id, day) in [(FROM, today - Duration::days(6)), (TO, today)] {
                SendMessageW(
                    data.control(id),
                    DTM_SETFORMATW,
                    0,
                    wide("yyyy-MM-dd").as_ptr() as isize,
                );
                set_date(data.control(id), day);
            }
            data.fonts();
            data.providers();
            data.pane.update(&data.settings);
            data.layout(hwnd);
            Ok(data)
        })();
        match result {
            Ok(data) => {
                SetWindowLongPtrW(
                    hwnd,
                    GWLP_USERDATA,
                    Box::into_raw(Box::new(RefCell::new(data))) as isize,
                );
                Ok(hwnd)
            }
            Err(error) => {
                DestroyWindow(hwnd);
                Err(error)
            }
        }
    }
    unsafe fn place(hwnd: HWND, at_cursor: bool, dpi: u32) {
        let mut cursor: POINT = zeroed();
        GetCursorPos(&mut cursor);
        let monitor = if at_cursor {
            MonitorFromPoint(cursor, MONITOR_DEFAULTTONEAREST)
        } else {
            MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST)
        };
        let mut info: MONITORINFO = zeroed();
        info.cbSize = size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(monitor, &mut info) == 0 {
            return;
        }
        let mut desired = RECT {
            left: 0,
            top: 0,
            right: scale(500, dpi),
            bottom: scale(720, dpi),
        };
        AdjustWindowRectExForDpi(&mut desired, STYLE, 0, EX_STYLE, dpi);
        let margin = scale(8, dpi);
        let width =
            (desired.right - desired.left).min(info.rcWork.right - info.rcWork.left - margin * 2);
        let height =
            (desired.bottom - desired.top).min(info.rcWork.bottom - info.rcWork.top - margin * 2);
        let mut current: RECT = zeroed();
        GetWindowRect(hwnd, &mut current);
        let x = if at_cursor {
            info.rcWork.right - width - margin
        } else {
            current.left
        };
        let y = if at_cursor {
            info.rcWork.bottom - height - margin
        } else {
            current.top
        };
        SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            x.clamp(info.rcWork.left, info.rcWork.right - width),
            y.clamp(info.rcWork.top, info.rcWork.bottom - height),
            width,
            height,
            SWP_NOACTIVATE,
        );
    }
    unsafe fn hide(hwnd: HWND, data: &mut Data) {
        data.last_focus = GetFocus();
        data.pane.show(false);
        KillTimer(hwnd, 1);
        ShowWindow(hwnd, SW_HIDE);
    }
    unsafe extern "system" fn procedure(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if let Some(result) = theme::message(hwnd, message, wparam, lparam) {
            return result;
        }
        if message == WM_NCDESTROY {
            let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut RefCell<Data>;
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
            if !ptr.is_null() {
                drop(Box::from_raw(ptr));
            }
            return DefWindowProcW(hwnd, message, wparam, lparam);
        }
        if message == SHUTDOWN {
            DestroyWindow(hwnd);
            PostQuitMessage(0);
            return 0;
        }
        if !matches!(
            message,
            UPDATE
                | SHOW
                | HIDE
                | TOGGLE
                | WM_CLOSE
                | WM_ACTIVATE
                | WM_SIZE
                | WM_DPICHANGED
                | WM_DISPLAYCHANGE
                | WM_COMMAND
                | WM_NOTIFY
                | WM_TIMER
        ) {
            return DefWindowProcW(hwnd, message, wparam, lparam);
        }
        let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const RefCell<Data>;
        if ptr.is_null() {
            return DefWindowProcW(hwnd, message, wparam, lparam);
        }
        // Native controls synchronously notify their parent during updates.
        let Ok(mut data) = (*ptr).try_borrow_mut() else {
            return 0;
        };
        match message {
            WM_CLOSE | HIDE => hide(hwnd, &mut data),
            WM_ACTIVATE if wparam as u16 as u32 == WA_INACTIVE => {
                let next = lparam as HWND;
                if next.is_null()
                    || (next != hwnd
                        && IsChild(hwnd, next) == 0
                        && GetAncestor(next, GA_ROOTOWNER) != hwnd)
                {
                    hide(hwnd, &mut data);
                }
            }
            SHOW | TOGGLE => {
                if message == TOGGLE && IsWindowVisible(hwnd) != 0 {
                    hide(hwnd, &mut data);
                } else {
                    place(hwnd, true, data.dpi);
                    let dpi = GetDpiForWindow(hwnd).max(96);
                    if data.dpi != dpi {
                        data.dpi = dpi;
                        data.fonts();
                        place(hwnd, true, dpi);
                    }
                    data.render(hwnd, false);
                    ShowWindow(hwnd, SW_SHOW);
                    SetForegroundWindow(hwnd);
                    SetFocus(if IsWindow(data.last_focus) != 0 {
                        data.last_focus
                    } else {
                        data.control(PROVIDER)
                    });
                    SetTimer(hwnd, 1, 15000, None);
                }
            }
            UPDATE | WM_TIMER => {
                if IsWindowVisible(hwnd) != 0 {
                    data.render(hwnd, false);
                }
            }
            WM_SIZE => data.layout(hwnd),
            WM_DISPLAYCHANGE => {
                place(hwnd, false, data.dpi);
                data.layout(hwnd);
            }
            WM_DPICHANGED => {
                data.dpi = (wparam & 0xffff) as u32;
                data.fonts();
                let area = *(lparam as *const RECT);
                SetWindowPos(
                    hwnd,
                    null_mut(),
                    area.left,
                    area.top,
                    area.right - area.left,
                    area.bottom - area.top,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                );
                place(hwnd, false, data.dpi);
                data.layout(hwnd);
            }
            WM_NOTIFY => {
                let notification = &*(lparam as *const NMHDR);
                if notification.code == DTN_DATETIMECHANGE && data.period == Period::Custom {
                    data.message.clear();
                    data.render(hwnd, true);
                }
            }
            WM_COMMAND => {
                let id = (wparam & 0xffff) as i32;
                let code = (wparam >> 16) as u16;
                match id {
                    2000..=2099 => match data.pane.handle_command(id as u16) {
                        Ok(Some(_)) => data.render(hwnd, false),
                        Ok(None) => {}
                        Err(error) => data.message = error,
                    },
                    DETAILS if code == BN_CLICKED as u16 => {
                        data.details = !data.details;
                        data.message.clear();
                        data.render(hwnd, true);
                    }
                    TODAY | HISTORY | SETTINGS if code == BN_CLICKED as u16 => {
                        data.details = false;
                        data.view = match id {
                            TODAY => View::Today,
                            HISTORY => View::History,
                            _ => View::Settings,
                        };
                        data.message.clear();
                        data.render(hwnd, true);
                    }
                    PROVIDER if code == CBN_SELCHANGE as u16 => {
                        let index =
                            SendMessageW(data.control(PROVIDER), CB_GETCURSEL, 0, 0) as usize;
                        if let Some(provider) = data.provider_ids.get(index) {
                            data.provider = provider.clone();
                        }
                        data.message.clear();
                        data.render(hwnd, true);
                    }
                    PERIOD if code == CBN_SELCHANGE as u16 => {
                        data.period = match SendMessageW(data.control(PERIOD), CB_GETCURSEL, 0, 0) {
                            0 => Period::Today,
                            2 => Period::Month,
                            3 => Period::Custom,
                            _ => Period::Week,
                        };
                        data.message.clear();
                        data.render(hwnd, true);
                    }
                    EXPORT if code == BN_CLICKED as u16 => {
                        data.export();
                        data.render(hwnd, false);
                    }
                    REFRESH if code == BN_CLICKED as u16 => {
                        desktop::refresh(data.app.state());
                        data.message =
                            "Refresh requested. New source data appears automatically.".into();
                        data.render(hwnd, false);
                    }
                    IDCANCEL => hide(hwnd, &mut data),
                    _ => {}
                }
            }
            _ => {}
        }
        0
    }
    #[cfg(test)]
    pub(super) unsafe fn verify_rich_edit(rich: &str, expected: &[&str], name: &str) {
        #[link(name = "user32")]
        unsafe extern "system" {
            fn PrintWindow(hwnd: HWND, dc: HDC, flags: u32) -> i32;
        }
        use windows_sys::Win32::System::ApplicationInstallationAndServicing::*;
        // cargo test does not inherit the application's common-controls v6 manifest.
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("controls.manifest");
        std::fs::write(&path, r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0"><dependency><dependentAssembly><assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/></dependentAssembly></dependency></assembly>"#).unwrap();
        let source = wide(&path.to_string_lossy());
        let context = CreateActCtxW(&ACTCTXW {
            cbSize: size_of::<ACTCTXW>() as u32,
            lpSource: source.as_ptr(),
            ..zeroed()
        });
        assert_ne!(context, INVALID_HANDLE_VALUE);
        let mut cookie = 0;
        assert_ne!(ActivateActCtx(context, &mut cookie), 0);
        assert!(!LoadLibraryExW(
            wide("msftedit.dll").as_ptr(),
            null_mut(),
            LOAD_LIBRARY_SEARCH_SYSTEM32
        )
        .is_null());
        unsafe extern "system" fn preview(
            hwnd: HWND,
            message: u32,
            wparam: WPARAM,
            lparam: LPARAM,
        ) -> LRESULT {
            theme::message(hwnd, message, wparam, lparam)
                .unwrap_or_else(|| DefWindowProcW(hwnd, message, wparam, lparam))
        }
        let parent = create_window(Some(preview)).unwrap();
        let controls = create_controls(parent).unwrap();
        let report = control(&controls, REPORT);
        let combo = control(&controls, PROVIDER);
        SendMessageW(
            combo,
            CB_ADDSTRING,
            0,
            wide("All providers").as_ptr() as isize,
        );
        assert_eq!(SendMessageW(combo, CB_GETCOUNT, 0, 0), 1);
        assert_eq!(SendMessageW(combo, CB_SETCURSEL, 0, 0), 0);
        let period = control(&controls, PERIOD);
        SendMessageW(
            period,
            CB_ADDSTRING,
            0,
            wide("Last 7 days").as_ptr() as isize,
        );
        SendMessageW(period, CB_SETCURSEL, 0, 0);
        for id in [FROM, TO] {
            set_date(
                control(&controls, id),
                NaiveDate::from_ymd_opt(2026, 9, 12).unwrap(),
            );
        }
        set_text(control(&controls, DATE), "Sep 12, 2026");
        set_text(
            control(&controls, STATUS),
            "Updated just now                     Local tracking",
        );
        SendMessageW(report, EM_SETBKGNDCOLOR, 0, theme::BACKGROUND as isize);
        set_rich_text(report, rich);
        let mut text = vec![0u16; 32768];
        let read = GetWindowTextW(report, text.as_mut_ptr(), text.len() as i32);
        let text = String::from_utf16(&text[..read as usize]).unwrap();
        for expected in expected {
            assert!(
                text.contains(expected),
                "Missing {expected} in native report: {text}"
            );
        }
        assert!(!text.contains("\\rtf"));
        // Capture this control directly; the check never touches the user's running app.
        for dpi in [96, 144] {
            let mut area = RECT {
                left: 0,
                top: 0,
                right: scale(500, dpi),
                bottom: scale(720, dpi),
            };
            AdjustWindowRectExForDpi(&mut area, STYLE, 0, EX_STYLE, dpi);
            let (width, height) = (area.right - area.left, area.bottom - area.top);
            MoveWindow(parent, 0, 0, width, height, 0);
            let font = ui_font(dpi);
            for (id, hwnd) in &controls {
                if *id != REPORT {
                    SendMessageW(*hwnd, WM_SETFONT, font as usize, 0);
                }
            }
            let view = if name == "history" {
                View::History
            } else {
                View::Today
            };
            layout_controls(parent, &controls, dpi, view, name == "details");
            for (id, expected) in [
                (TODAY, i32::from(view == View::Today)),
                (HISTORY, i32::from(view == View::History)),
                (SETTINGS, 0),
            ] {
                assert_eq!(
                    SendMessageW(control(&controls, id), BM_GETCHECK, 0, 0),
                    expected as isize
                );
            }
            SendMessageW(report, WM_USER + 225, dpi as usize, 96); // EM_SETZOOM
            let screen = GetDC(report);
            let dc = CreateCompatibleDC(screen);
            let bitmap = CreateCompatibleBitmap(screen, width, height);
            let old = SelectObject(dc, bitmap);
            let area = RECT {
                left: 0,
                top: 0,
                right: width,
                bottom: height,
            };
            FillRect(dc, &area, theme::brush(false));
            ShowWindow(parent, SW_SHOWNOACTIVATE);
            UpdateWindow(parent);
            windows_sys::Win32::Graphics::Dwm::DwmFlush();
            assert_ne!(PrintWindow(parent, dc, 2), 0);
            ShowWindow(parent, SW_HIDE);
            SelectObject(dc, old);
            let mut info: BITMAPINFO = zeroed();
            info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
            info.bmiHeader.biWidth = width;
            info.bmiHeader.biHeight = -height;
            info.bmiHeader.biPlanes = 1;
            info.bmiHeader.biBitCount = 32;
            let mut pixels = vec![0u8; (width * height * 4) as usize];
            assert_ne!(
                GetDIBits(
                    dc,
                    bitmap,
                    0,
                    height as u32,
                    pixels.as_mut_ptr().cast(),
                    &mut info,
                    DIB_RGB_COLORS
                ),
                0
            );
            for pixel in pixels.chunks_exact_mut(4) {
                pixel.swap(0, 2);
                pixel[3] = 255;
            }
            let output =
                std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../.test-output/ui-refresh");
            std::fs::create_dir_all(&output).unwrap();
            image::save_buffer(
                output.join(format!("{name}-{dpi}.png")),
                &pixels,
                width as u32,
                height as u32,
                image::ColorType::Rgba8,
            )
            .unwrap();
            DeleteObject(bitmap);
            DeleteDC(dc);
            ReleaseDC(report, screen);
            for (id, hwnd) in &controls {
                if *id != REPORT {
                    SendMessageW(
                        *hwnd,
                        WM_SETFONT,
                        GetStockObject(DEFAULT_GUI_FONT) as usize,
                        0,
                    );
                }
            }
            DeleteObject(font);
        }
        DestroyWindow(parent);
        DeactivateActCtx(0, cookie);
        ReleaseActCtx(context);
    }

    pub fn start(app: tauri::AppHandle) -> Result<Handle, String> {
        let (sender, receiver) = mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("cipher-meter-popover".into())
            .spawn(move || unsafe {
                match create(app) {
                    Ok(hwnd) => {
                        if sender.send(Ok(hwnd as usize)).is_err() {
                            DestroyWindow(hwnd);
                            return;
                        }
                        let mut message: MSG = zeroed();
                        while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
                            if message.message == WM_KEYDOWN && message.wParam == VK_ESCAPE as usize
                            {
                                PostMessageW(hwnd, HIDE, 0, 0);
                            } else if IsDialogMessageW(hwnd, &message) == 0 {
                                TranslateMessage(&message);
                                DispatchMessageW(&message);
                            }
                        }
                    }
                    Err(error) => {
                        let _ = sender.send(Err(error));
                    }
                }
            })
            .map_err(|_| "Cannot start the native usage window thread.")?;
        let hwnd = receiver
            .recv()
            .map_err(|_| "Native usage window initialization stopped.")??;
        Ok(Handle { hwnd })
    }
}
#[cfg(windows)]
pub use native::{start, Handle};
