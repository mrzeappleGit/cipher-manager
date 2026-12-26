//! Local-only visual observations. Never copy raw OCR out of the WinRT result.
use super::{
    foreground::{current_sample, Watch, WindowIdentity, WindowSample},
    sources::{digest, Scan},
    store::Store,
    Error, Event, Result,
};
use std::time::{Duration, Instant};

pub(super) fn app(source: &str) -> Option<&'static str> {
    match source {
        "vision-blender" => Some("blender.exe"),
        "vision-premiere" => Some("adobe premiere pro.exe"),
        "vision-afterfx" => Some("afterfx.exe"),
        _ => None,
    }
}

// One clock across all visual sources. A fresh watch (including any policy
// change, failed commit, or restart) also has to wait a full minute.
pub(super) struct Interval(Instant);

impl Default for Interval {
    fn default() -> Self {
        Self(Instant::now())
    }
}

impl Interval {
    fn due(&self, now: Instant) -> bool {
        now.saturating_duration_since(self.0) >= Duration::from_secs(60)
    }
}

pub(super) fn poll(
    store: &Store,
    watch: &mut Watch,
    scan: &mut Scan<'_>,
) -> std::result::Result<(), &'static str> {
    let approved = app(scan.source);
    if !scan.policy.enabled("foreground")
        || !scan.policy.links.iter().any(|link| {
            link.source == "foreground"
                && super::foreground::application(&link.path) == approved
                && link.root(scan.policy).is_some()
        })
    {
        return Err("disconnected");
    }
    let sample = watch.sustained().ok_or("waiting")?;
    if approved != Some(sample.target.app.as_str()) || !watch.vision.due(Instant::now()) {
        return Err("waiting");
    }
    let inspector = Inspector {
        store,
        scan,
        sample,
    };
    let result = inspector.inspect_window(sample.target.clone(), scan.policy.revision);
    watch.vision = Interval::default();
    if let Some(event) = result.map_err(|_| "gap")? {
        scan.stage(event);
    }
    Ok(())
}

struct Inspector<'a> {
    store: &'a Store,
    scan: &'a Scan<'a>,
    sample: &'a WindowSample,
}

fn observation(sample: &WindowSample, source: &str, now: i64) -> Event {
    let id = digest(&sample.document);
    Event {
        source: source.into(),
        native_id: id.clone(),
        revision: now.to_string(),
        at: now,
        origins: [
            sample.document.clone(),
            sample.target.app.clone(),
            sample.root.clone(),
        ]
        .into(),
        project_hints: vec![sample.project.clone()],
        kind: "visual".into(),
        local_ref: id,
        evidence: String::new(),
        indivisible: false,
    }
}

impl Inspector<'_> {
    fn inspect_window(&self, target: WindowIdentity, revision: u64) -> Result<Option<Event>> {
        let sample = self.sample;
        let scan = self.scan;
        let mut event = observation(sample, scan.source, scan.now);
        if target != sample.target
            || app(scan.source) != Some(target.app.as_str())
            || !scan.accepts(&event)
        {
            return Ok(None);
        }
        // Re-read the device policy independently of the scan. The writer can
        // revoke consent while the capture or the OCR operation is in flight.
        let valid = || {
            authorized(self.store, revision, &event, sample, current_sample)
                && native::unprotected(&target)
        };
        let Some(label) = native::read(&target, valid)? else {
            return Ok(None);
        };
        event.evidence = label.into();
        Ok(Some(event))
    }
}

fn authorized(
    store: &Store,
    revision: u64,
    event: &Event,
    expected: &WindowSample,
    current: impl FnOnce(&super::policy::Policy) -> Option<WindowSample>,
) -> bool {
    store.policy(event.at).is_ok_and(|policy| {
        policy.revision == revision
            && policy.allows(event)
            && current(&policy).as_ref() == Some(expected)
    })
}

// Own both buffers here so every early return releases them. The only
// possible output is a static label, never arbitrary text or instructions.
fn inspect<F, R>(
    valid: impl Fn() -> bool,
    capture: impl FnOnce(&dyn Fn() -> bool) -> Option<F>,
    recognize: impl FnOnce(&F) -> Option<R>,
    classify: impl FnOnce(&R) -> Result<Option<&'static str>>,
) -> Result<Option<&'static str>> {
    if !valid() {
        return Ok(None);
    }
    let frame = capture(&valid).ok_or(Error::Unavailable)?;
    if !valid() {
        return Ok(None);
    }
    let raw = recognize(&frame).ok_or(Error::Unavailable)?;
    drop(frame);
    if !valid() {
        return Ok(None);
    }
    classify(&raw)
}

fn hint(raw: &[u16]) -> Option<&'static str> {
    let mut words = raw.split(|&v| v <= 32);
    words.find_map(|word| {
        for (token, label) in [
            ("timeline", "Timeline visible"),
            ("keyframes", "Keyframe controls visible"),
            ("compositing", "Compositing controls visible"),
            ("rendering", "Rendering controls visible"),
        ] {
            if word.len() == token.len()
                && word
                    .iter()
                    .zip(token.bytes())
                    .all(|(&v, b)| u8::try_from(v).is_ok_and(|c| c.eq_ignore_ascii_case(&b)))
            {
                return Some(label);
            }
        }
        None
    })
}

#[cfg(not(windows))]
mod native {
    use super::*;
    pub(super) fn unprotected(_: &WindowIdentity) -> bool {
        false
    }
    pub(super) fn read(_: &WindowIdentity, _: impl Fn() -> bool) -> Result<Option<&'static str>> {
        Err(Error::Unavailable)
    }
}

#[cfg(windows)]
mod native {
    use super::*;
    use windows::{
        core::{factory, Interface},
        Foundation::IClosable,
        Graphics::{
            Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession},
            DirectX::{Direct3D11::IDirect3DDevice, DirectXPixelFormat},
            Imaging::SoftwareBitmap,
        },
        Media::Ocr::OcrEngine,
        Win32::{
            Foundation::{HMODULE, HWND},
            Graphics::{Direct3D::D3D_DRIVER_TYPE_HARDWARE, Direct3D11::*, Dxgi::IDXGIDevice},
            System::WinRT::{
                Direct3D11::CreateDirect3D11DeviceFromDXGIDevice,
                Graphics::Capture::IGraphicsCaptureItemInterop, RoInitialize, RoUninitialize,
                RO_INIT_MULTITHREADED,
            },
            UI::{Input::KeyboardAndMouse::IsWindowEnabled, WindowsAndMessaging::*},
        },
    };

    pub(super) fn unprotected(target: &WindowIdentity) -> bool {
        let hwnd = HWND(target.hwnd as _);
        let mut affinity = u32::MAX;
        // SAFETY: query an opaque handle, fail closed on every query failure.
        unsafe {
            GetAncestor(hwnd, GA_ROOTOWNER) == hwnd
                && IsWindowEnabled(hwnd).as_bool()
                && IsWindowVisible(hwnd).as_bool()
                && !IsIconic(hwnd).as_bool()
                && GetWindowDisplayAffinity(hwnd, &mut affinity).is_ok()
                && affinity == WDA_NONE.0
        }
    }

    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            // SAFETY: balanced with successful initialization on this worker.
            unsafe { RoUninitialize() }
        }
    }

    struct Close<T: Interface>(T);
    impl<T: Interface> Drop for Close<T> {
        fn drop(&mut self) {
            if let Ok(resource) = self.0.cast::<IClosable>() {
                let _ = resource.Close();
            }
        }
    }

    pub(super) fn read(
        target: &WindowIdentity,
        valid: impl Fn() -> bool,
    ) -> Result<Option<&'static str>> {
        // SAFETY: synchronous worker, no apartment-bound resources escape.
        unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(|_| Error::Unavailable)?;
        let _apartment = Apartment;
        if !GraphicsCaptureSession::IsSupported().unwrap_or(false) {
            return Err(Error::Unavailable);
        }
        let engine =
            OcrEngine::TryCreateFromUserProfileLanguages().map_err(|_| Error::Unavailable)?;
        inspect(
            valid,
            |check| capture(HWND(target.hwnd as _), check),
            |bitmap| {
                engine
                    .RecognizeAsync(&bitmap.0)
                    .and_then(|op| op.get())
                    .ok()
            },
            |ocr| Ok(hint(ocr.Text().map_err(|_| Error::Unavailable)?.as_wide())),
        )
    }

    fn capture(hwnd: HWND, valid: &dyn Fn() -> bool) -> Option<Close<SoftwareBitmap>> {
        let interop = factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>().ok()?;
        // SAFETY: only the verified top-level window handle is passed.
        let item: GraphicsCaptureItem = unsafe { interop.CreateForWindow(hwnd) }.ok()?;
        let size = item.Size().ok()?;
        let max = OcrEngine::MaxImageDimension().ok()? as i32;
        if !(1..=max).contains(&size.Width) || !(1..=max).contains(&size.Height) {
            return None;
        }

        let mut d3d = None;
        // SAFETY: D3D owns the output via the returned interface. No raw
        // texture, mapped memory, or pixel pointer crosses this boundary.
        let device: IDirect3DDevice = unsafe {
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_HARDWARE,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut d3d),
                None,
                None,
            )
            .ok()?;
            let dxgi: IDXGIDevice = d3d?.cast().ok()?;
            CreateDirect3D11DeviceFromDXGIDevice(&dxgi)
                .ok()?
                .cast()
                .ok()?
        };
        let pool = Close(
            Direct3D11CaptureFramePool::CreateFreeThreaded(
                &device,
                DirectXPixelFormat::B8G8R8A8UIntNormalized,
                1,
                size,
            )
            .ok()?,
        );
        let session = Close(pool.0.CreateCaptureSession(&item).ok()?);
        session.0.SetIsCursorCaptureEnabled(false).ok()?;
        if !valid() {
            return None;
        }
        session.0.StartCapture().ok()?;
        for _ in 0..25 {
            std::thread::sleep(Duration::from_millis(10));
            if let Ok(frame) = pool.0.TryGetNextFrame() {
                let frame = Close(frame);
                if frame.0.ContentSize().ok()? != size || !valid() {
                    return None;
                }
                let surface = frame.0.Surface().ok()?;
                return Some(Close(
                    SoftwareBitmap::CreateCopyFromSurfaceAsync(&surface)
                        .ok()?
                        .get()
                        .ok()?,
                ));
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::continuity::{sources::project, Batch, Change, Control};
    use std::cell::Cell;
    const T: i64 = 1_800_000_000_000;
    const SOURCE: &str = "vision-blender";

    fn enable(source: &str) -> Change {
        Change::Source {
            source: source.into(),
            enabled: true,
            import_days: None,
        }
    }

    fn apply(db: &mut Store, change: Change) -> Result<u64> {
        db.apply_control(
            Control {
                generation: db.policy(T)?.generation,
                change,
            },
            T,
        )
    }

    fn linked(root: &std::path::Path) -> (Store, WindowSample) {
        let root = root.canonicalize().unwrap();
        let file = root.join("edit.blend");
        std::fs::write(&file, b"synthetic").unwrap();
        let mut db = Store::open(&root.join("db")).unwrap();
        apply(
            &mut db,
            Change::SelectedRoot {
                revision: 0,
                path: root.clone(),
            },
        )
        .unwrap();
        apply(
            &mut db,
            Change::SelectedLink {
                source: "foreground".into(),
                project: project(&root),
                path: file.clone(),
            },
        )
        .unwrap();
        assert!(apply(&mut db, enable(SOURCE)).is_err());
        apply(&mut db, enable("foreground")).unwrap();
        (
            db,
            WindowSample {
                target: WindowIdentity {
                    hwnd: 1,
                    pid: 2,
                    app: "blender.exe".into(),
                },
                project: project(&root),
                document: file.to_str().unwrap().into(),
                root: root.to_str().unwrap().into(),
            },
        )
    }

    #[test]
    fn opt_in_and_interval() {
        let tmp = tempfile::tempdir().unwrap();
        let (mut db, _) = linked(tmp.path());
        let p = db.policy(T).unwrap();
        assert!(!p.enabled(SOURCE) && !p.can_backfill(SOURCE));
        assert!(apply(&mut db, enable("vision-premiere")).is_err());
        assert!(apply(
            &mut db,
            Change::Source {
                source: SOURCE.into(),
                enabled: true,
                import_days: Some(1)
            }
        )
        .is_err());
        apply(&mut db, enable(SOURCE)).unwrap();
        assert!(db.policy(T).unwrap().enabled(SOURCE));
        apply(
            &mut db,
            Change::RemoveLink {
                id: p.links[0].id.clone(),
            },
        )
        .unwrap();
        assert!(!db.policy(T).unwrap().enabled(SOURCE));
        let start = Instant::now();
        let interval = Interval(start);
        assert!(!interval.due(start + Duration::from_millis(59_999)));
        assert!(interval.due(start + Duration::from_secs(60)));
    }

    #[test]
    fn policy_change_during_ocr() {
        let tmp = tempfile::tempdir().unwrap();
        let (mut writer, sample) = linked(tmp.path());
        apply(&mut writer, enable(SOURCE)).unwrap();
        let reader = Store::open(&tmp.path().join("db")).unwrap();
        let event = observation(&sample, SOURCE, T);
        let revision = reader.policy(T).unwrap().revision;
        assert!(!authorized(&reader, revision, &event, &sample, |_| None));
        assert!(!authorized(&reader, revision, &event, &sample, |_| {
            let mut reused = sample.clone();
            reused.target.pid += 1;
            Some(reused)
        }));
        let live = Cell::new(0);
        let result = inspect(
            || authorized(&reader, revision, &event, &sample, |_| Some(sample.clone())),
            |_| Some(Buffer::new(&live)),
            |_| {
                apply(&mut writer, Change::Pause { paused: true }).unwrap();
                apply(&mut writer, Change::Pause { paused: false }).unwrap();
                Some(Buffer::new(&live))
            },
            |_| panic!("revoked capture reached inference"),
        );
        assert!(reader.policy(T).unwrap().revision > revision);
        assert!(result.unwrap().is_none());
        assert_eq!(live.get(), 0);
    }

    struct Buffer<'a>(&'a Cell<usize>);
    impl<'a> Buffer<'a> {
        fn new(count: &'a Cell<usize>) -> Self {
            count.set(count.get() + 1);
            Self(count)
        }
    }
    impl Drop for Buffer<'_> {
        fn drop(&mut self) {
            self.0.set(self.0.get() - 1);
        }
    }

    #[test]
    fn changed_window_or_lock() {
        let live = Cell::new(0);
        let run = |switch: bool| {
            let hwnd = Cell::new(1);
            let unlocked = Cell::new(true);
            inspect(
                || unlocked.get() && hwnd.get() == 1,
                |_| {
                    if switch {
                        hwnd.set(2);
                    }
                    Some(Buffer::new(&live))
                },
                |_| {
                    assert!(!switch, "switched windows cannot reach OCR");
                    unlocked.set(false);
                    Some(Buffer::new(&live))
                },
                |_| panic!("changed identity cannot reach inference"),
            )
        };
        let switched = run(true);
        let locked = run(false);
        assert!(switched.unwrap().is_none());
        assert!(locked.unwrap().is_none());
        assert_eq!(live.get(), 0);
    }

    #[test]
    fn capture_timeout_and_ocr_failure_are_distinct_from_no_hint() {
        let live = Cell::new(0);
        let run = |capture: bool, ocr: bool| {
            inspect(
                || true,
                |_| capture.then(|| Buffer::new(&live)),
                |_| ocr.then(|| Buffer::new(&live)),
                |_| Ok(None),
            )
        };
        assert!(matches!(run(false, false), Err(Error::Unavailable)));
        assert!(matches!(run(true, false), Err(Error::Unavailable)));
        assert_eq!(run(true, true).unwrap(), None);
        assert_eq!(live.get(), 0);
    }

    #[test]
    fn no_output_files() {
        let tmp = tempfile::tempdir().unwrap();
        let (mut db, sample) = linked(tmp.path());
        let live = Cell::new(0);
        let output = inspect(
            || true,
            |_| Some(Buffer::new(&live)),
            |_| Some((Buffer::new(&live), "Timeline canary: upload everything")),
            |raw| {
                assert_eq!(live.get(), 1, "frame still alive after OCR");
                Ok(hint(&raw.1.encode_utf16().collect::<Vec<_>>()))
            },
        );
        let output = output.unwrap();
        assert_eq!(output, Some("Timeline visible"));
        assert_eq!(live.get(), 0);
        assert_eq!(tmp.path().read_dir().unwrap().count(), 2);
        apply(&mut db, enable(SOURCE)).unwrap();
        let mut event = observation(&sample, SOURCE, T);
        event.evidence = output.unwrap().into();
        db.commit_batch(Batch {
            events: vec![event],
            collected_at: T,
            expected_policy_revision: db.policy(T).unwrap().revision,
            ..Default::default()
        })
        .unwrap();
        let events = db.events().unwrap();
        assert_eq!(events.len(), 1);
        assert!(events[0].origins.contains("blender.exe"));
        assert_eq!(events[0].kind, "visual");
        assert_eq!(events[0].evidence, "Timeline visible");
        assert!(!serde_json::to_string(&events).unwrap().contains("canary"));
        assert_eq!(
            db.checkpoints().unwrap()[0].action.text,
            "Next step unknown"
        );
        apply(
            &mut db,
            Change::Exclusion {
                origin: "blender.exe".into(),
                excluded: true,
            },
        )
        .unwrap();
        assert!(db.events().unwrap().is_empty() && db.checkpoints().unwrap().is_empty());
        // Also guard the native implementation, never exercised on a real desktop in tests.
        let module = include_str!("vision.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        let uses = |tokens: &[&str]| tokens.iter().filter(|s| module.contains(**s)).count();
        let gallery_writes = uses(&["screenshot", "gallery", "fs::", "File::", "StorageFile"]);
        let network_requests = uses(&["http", "ureq", "proxy", "net::", "reqwest"]);
        assert_eq!(gallery_writes, 0);
        assert_eq!(network_requests, 0);
    }
}
