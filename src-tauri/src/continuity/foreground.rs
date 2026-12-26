//! Never inspect editable fields or send window text across the adapter boundary.
use super::{
    policy::Policy,
    sources::{digest, Scan},
    Event,
};
use std::path::Path;

pub(super) fn application(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "blend" => Some("blender.exe"),
        "prproj" => Some("adobe premiere pro.exe"),
        "aep" => Some("afterfx.exe"),
        _ => None,
    }
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct WindowSample {
    pub(super) target: WindowIdentity,
    pub(super) document: String,
    pub(super) root: String,
    pub(super) project: String,
}

#[derive(Default)]
pub(super) struct Watch {
    candidate: Option<(WindowSample, i64, i64, bool)>,
    #[cfg(test)]
    pub(super) fixture: Option<(WindowIdentity, String)>,
    pub(super) vision: super::vision::Interval,
}

impl Watch {
    pub(super) fn sustained(&self) -> Option<&WindowSample> {
        let (sample, _, _, emitted) = self.candidate.as_ref()?;
        emitted.then_some(sample)
    }

    fn observe_window(&mut self, sample: WindowSample, now: i64) -> Option<Event> {
        if let Some((current, since, last, emitted)) = &mut self.candidate {
            if *current == sample && (0..=7500).contains(&now.saturating_sub(*last)) {
                *last = now;
                if *emitted || now.saturating_sub(*since) < 30_000 {
                    return None;
                }
                *emitted = true;
                let name = Path::new(&sample.document).file_name()?.to_str()?;
                let id = digest(&sample.document);
                return Some(Event {
                    source: "foreground".into(),
                    native_id: id.clone(),
                    revision: now.to_string(),
                    at: now,
                    evidence: format!("Active document in {} — {name}", sample.target.app),
                    origins: [sample.document, sample.target.app, sample.root].into(),
                    project_hints: vec![sample.project],
                    kind: "focus".into(),
                    local_ref: id,
                    indivisible: false,
                });
            }
        }
        self.candidate = Some((sample, now, now, false));
        None
    }

    pub(super) fn poll(&mut self, scan: &mut Scan<'_>) -> Result<(), &'static str> {
        if !scan
            .policy
            .links
            .iter()
            .any(|l| l.source == "foreground" && l.root(scan.policy).is_some())
        {
            self.candidate = None;
            return Err("disconnected");
        }
        #[cfg(not(test))]
        let sample = current_sample(scan.policy);
        #[cfg(test)]
        let sample = self
            .fixture
            .take()
            .and_then(|(target, title)| classify(scan.policy, &target, || Some(title)));
        match sample {
            Some(sample) => {
                if let Some(event) = self.observe_window(sample, scan.now) {
                    scan.stage(event);
                }
            }
            None => self.candidate = None,
        }
        Ok(())
    }
}

#[derive(PartialEq, Eq, Clone)]
pub(super) struct WindowIdentity {
    pub(super) hwnd: isize,
    pub(super) pid: u32,
    pub(super) app: String,
}

#[cfg(windows)]
fn unlocked() -> bool {
    use windows::Win32::{Foundation::HANDLE, System::StationsAndDesktops::*};
    // SAFETY: Query only the input desktop name. Secure desktops, lock screens
    // and inaccessible or unexpected desktops all fail closed.
    unsafe {
        let Ok(desktop) = OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_READOBJECTS)
        else {
            return false;
        };
        let mut name = [0u16; 64];
        let result = GetUserObjectInformationW(
            HANDLE(desktop.0),
            UOI_NAME,
            Some(name.as_mut_ptr().cast()),
            std::mem::size_of_val(&name) as u32,
            None,
        );
        let _ = CloseDesktop(desktop);
        result.is_ok()
            && name
                .split(|&v| v == 0)
                .next()
                .is_some_and(|s| s.iter().copied().eq("Default".encode_utf16()))
    }
}

#[cfg(windows)]
pub(super) fn identity() -> Option<WindowIdentity> {
    use windows::Win32::{Foundation::HWND, UI::WindowsAndMessaging::GetWindowThreadProcessId};
    if !unlocked() {
        return None;
    }
    let hwnd = crate::scribe::uia::foreground_window();
    if hwnd == 0 {
        return None;
    }
    let mut pid = 0;
    // SAFETY: PID is written into a valid local u32, HWND is never dereferenced.
    unsafe {
        GetWindowThreadProcessId(HWND(hwnd as _), Some(&mut pid));
    }
    let app = crate::scribe::uia::process_exe(pid)?;
    Some(WindowIdentity { hwnd, pid, app })
}

#[cfg(not(windows))]
pub(super) fn identity() -> Option<WindowIdentity> {
    None
}

fn classify(
    policy: &Policy,
    target: &WindowIdentity,
    caption: impl FnOnce() -> Option<String>,
) -> Option<WindowSample> {
    if !policy.enabled("foreground") || policy.excludes(&target.app) {
        return None;
    }
    let mut allowed = policy
        .links
        .iter()
        .filter(|link| {
            link.source == "foreground" && application(&link.path) == Some(target.app.as_str())
        })
        .filter_map(|link| Some((link, link.root(policy)?)))
        .peekable();
    allowed.peek()?;
    // Read a top-level caption only for a specifically linked creative app.
    // A basename is ambiguous, so require a delimited, exact absolute path.
    let caption = caption()?.to_lowercase();
    let mut matches = allowed.filter_map(|(link, root)| {
        let path = link.path.to_str()?;
        let plain = path.strip_prefix(r"\\?\").unwrap_or(path).to_lowercase();
        let (left, right) = caption.split_once(&plain)?;
        if !(left.is_empty() || left.ends_with(['[', '(', ' ']))
            || !(right.is_empty() || right.starts_with([']', ')', '*']) || right.starts_with(" - "))
        {
            return None;
        }
        Some(WindowSample {
            target: target.clone(),
            document: path.into(),
            root: root.to_str()?.into(),
            project: link.project.clone(),
        })
    });
    let sample = matches.next()?;
    matches.next().is_none().then_some(sample)
}

#[cfg(windows)]
pub(super) fn current_sample(policy: &Policy) -> Option<WindowSample> {
    use windows::Win32::{Foundation::HWND, UI::WindowsAndMessaging::GetWindowTextW};
    let target = identity()?;
    let sample = classify(policy, &target, || {
        if identity()? != target {
            return None;
        }
        let mut text = [0u16; 1024];
        // SAFETY: GetWindowTextW writes at most text.len() wide characters.
        let len = unsafe { GetWindowTextW(HWND(target.hwnd as _), &mut text) } as usize;
        if len == 0 || len >= text.len() - 1 {
            return None;
        }
        String::from_utf16(&text[..len]).ok()
    })?;
    (identity()? == target).then_some(sample)
}

#[cfg(not(windows))]
pub(super) fn current_sample(_: &Policy) -> Option<WindowSample> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::continuity::{sources::project, store::Store, Change, Control};

    #[test]
    fn explicit_file_mapping_no_git_or_browser_title() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let file = root.join("edit.blend");
        std::fs::write(&file, b"synthetic").unwrap();
        let mut store = Store::open(&root.join("db")).unwrap();
        let at = 1_800_000_000_000;
        for (generation, change) in [
            Change::SelectedRoot {
                revision: 0,
                path: root.clone(),
            },
            Change::SelectedLink {
                source: "foreground".into(),
                project: project(&root),
                path: file.clone(),
            },
            Change::Source {
                source: "foreground".into(),
                enabled: true,
                import_days: None,
            },
        ]
        .into_iter()
        .enumerate()
        {
            store
                .apply_control(
                    Control {
                        generation: generation as u64,
                        change,
                    },
                    at,
                )
                .unwrap();
        }
        drop(store);
        let mut store = Store::open(&root.join("db")).unwrap();
        let policy = store.policy(at).unwrap();
        let mut target = WindowIdentity {
            hwnd: 1,
            pid: 2,
            app: "chrome.exe".into(),
        };
        assert!(classify(&policy, &target, || panic!("browser title read")).is_none());
        target.app = "blender.exe".into();
        assert!(classify(&policy, &target, || Some("edit.blend".into())).is_none());
        let title = format!(
            "Blender [{}]",
            file.to_string_lossy().trim_start_matches(r"\\?\")
        );
        let sample = classify(&policy, &target, || Some(title)).unwrap();
        assert_eq!(sample.project, project(&root));
        store
            .apply_control(
                Control {
                    generation: 3,
                    change: Change::Exclusion {
                        origin: "blender.exe".into(),
                        excluded: true,
                    },
                },
                at,
            )
            .unwrap();
        assert!(classify(&store.policy(at).unwrap(), &target, || panic!(
            "excluded title read"
        ))
        .is_none());
    }

    #[test]
    fn edit_switch() {
        let mut watch = Watch::default();
        let editor = "editor";
        let linked_project = "highlights";
        let mut focus = editor.to_string();
        let mut poll = |at, project: &str| {
            let sample = WindowSample {
                target: WindowIdentity {
                    hwnd: 1,
                    pid: 2,
                    app: "blender.exe".into(),
                },
                document: "scene.blend".into(),
                project: project.into(),
                root: "workspace".into(),
            };
            if let Some(event) = watch.observe_window(sample, at) {
                focus = event.project_hints[0].clone();
                assert_eq!(event.kind, "focus");
                assert!(!event.evidence.contains("complete"));
            }
            focus.clone()
        };
        poll(1000, linked_project);
        let focus_after_3s = poll(4000, linked_project);
        assert_eq!(focus_after_3s, editor);
        for at in (6000..31000).step_by(5000) {
            assert_eq!(poll(at, linked_project), editor);
        }
        let focus_after_30s = poll(31000, linked_project);
        assert_eq!(focus_after_30s, linked_project);
        poll(32000, editor);
        assert_eq!(
            poll(63000, editor),
            linked_project,
            "a missed interval resets dwell"
        );
    }
}
