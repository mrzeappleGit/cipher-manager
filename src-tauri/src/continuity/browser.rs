//! One-shot Chrome requests. The pipe holds no hint until the desktop asks for it.
#[path = "browser_wire.rs"]
mod wire;
use super::{
    foreground::WindowIdentity,
    policy::Policy,
    sources::{digest, project, Scan},
    Error, Event, Result,
};
use std::{
    fs::File,
    path::{Path, PathBuf},
};
pub(super) use wire::valid_domain;
use wire::BrowserHint;

impl Policy {
    fn accept_browser(
        &self,
        input: BrowserHint,
        now: i64,
        before: &WindowIdentity,
        after: Option<WindowIdentity>,
    ) -> Option<Event> {
        let domain = input.domain;
        if !self.enabled("browser")
            || !(0..10_000).contains(&now.saturating_sub(input.at))
            || !valid_domain(&domain)
            || before.app != "chrome.exe"
            || before.hwnd == 0
            || before.pid == 0
            || Some(before) != after.as_ref()
        {
            return None;
        }
        let id = self.domains.get(&domain)?;
        let root = self.roots.iter().find(|path| project(path) == *id)?;
        if !root.is_dir() || !super::workspace::inside(root, root) || super::is_private(root) {
            return None;
        }
        let key = digest(&format!("{domain}:{id}"));
        let event = Event {
            source: "browser".into(),
            native_id: key.clone(),
            revision: input.at.to_string(),
            at: input.at,
            origins: [
                domain.clone(),
                format!("https://{domain}"),
                before.app.clone(),
                root.to_str()?.into(),
            ]
            .into(),
            project_hints: vec![id.clone()],
            kind: "domain".into(),
            local_ref: key,
            evidence: format!("Active site: {domain}"),
            indivisible: false,
        };
        self.allows(&event).then_some(event)
    }
}

#[derive(Default)]
pub(super) struct Bridge {
    #[cfg(windows)]
    pipe: Option<File>,
}

impl Bridge {
    pub(super) fn poll(&mut self, scan: &mut Scan<'_>) -> std::result::Result<(), &'static str> {
        if scan.policy.domains.is_empty() || scan.policy.excludes("chrome.exe") || !host_available()
        {
            *self = Self::default();
            return Err("disconnected");
        }
        #[cfg(windows)]
        {
            if self.pipe.is_none() {
                let (name, sid) = wire::pipe::endpoint().ok_or("disconnected")?;
                self.pipe = listen(&name, &sid);
            }
            let pipe = self.pipe.as_mut().ok_or("disconnected")?;
            if connected(pipe) {
                let event = receive(pipe, scan);
                use std::os::windows::io::AsRawHandle;
                use windows::Win32::{Foundation::HANDLE, System::Pipes::DisconnectNamedPipe};
                // Release the one-shot host and start listening again immediately.
                if unsafe { DisconnectNamedPipe(HANDLE(pipe.as_raw_handle())) }.is_err()
                    || connected(pipe)
                {
                    self.pipe = None;
                }
                if let Some(event) = event {
                    scan.stage(event);
                    return Ok(());
                }
            }
            // No heartbeat, browsing history, or inference about inactive tabs.
            Err("waiting")
        }
        #[cfg(not(windows))]
        Err("disconnected")
    }
}

#[cfg(windows)]
fn receive(pipe: &File, scan: &Scan<'_>) -> Option<Event> {
    if !wire::pipe::sibling(pipe, false, "continuity_browser.exe") {
        return None;
    }
    let before = super::foreground::identity().filter(|w| w.app == "chrome.exe")?;
    let input = request(pipe)?;
    scan.policy.accept_browser(
        input,
        chrono::Utc::now().timestamp_millis(),
        &before,
        super::foreground::identity(),
    )
}

#[cfg(windows)]
fn listen(name: &str, sid: &str) -> Option<File> {
    use std::os::windows::io::FromRawHandle;
    use windows::{
        core::HSTRING,
        Win32::{
            Foundation::{LocalFree, HLOCAL},
            Security::{
                Authorization::ConvertStringSecurityDescriptorToSecurityDescriptorW,
                PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES,
            },
            Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX},
            System::Pipes::*,
        },
    };
    // SAFETY: Only the current token user can connect. The descriptor lives
    // through CreateNamedPipe and the resulting file owns the sole handle.
    unsafe {
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            &HSTRING::from(format!("D:P(A;;GA;;;{sid})")),
            1,
            &mut descriptor,
            None,
        )
        .ok()?;
        let attrs = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor.0,
            bInheritHandle: false.into(),
        };
        let pipe = CreateNamedPipeW(
            &HSTRING::from(name),
            FILE_FLAG_FIRST_PIPE_INSTANCE | PIPE_ACCESS_DUPLEX,
            PIPE_NOWAIT | PIPE_TYPE_MESSAGE | PIPE_READMODE_MESSAGE | PIPE_REJECT_REMOTE_CLIENTS,
            1,
            16,
            wire::LIMIT as u32,
            0,
            Some(&attrs),
        );
        let _ = LocalFree(HLOCAL(descriptor.0));
        (!pipe.is_invalid()).then(|| File::from_raw_handle(pipe.0))
    }
}

#[cfg(windows)]
fn connected(file: &File) -> bool {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::{ERROR_PIPE_LISTENING, HANDLE},
        System::Pipes::ConnectNamedPipe,
    };
    // Nonblocking. A dropped client also needs to release the pipe instance.
    unsafe { ConnectNamedPipe(HANDLE(file.as_raw_handle()), None) }
        .is_err_and(|e| e.code() != ERROR_PIPE_LISTENING.to_hresult())
}

#[cfg(windows)]
fn request(mut pipe: &File) -> Option<BrowserHint> {
    use std::{
        io::{Read, Write},
        os::windows::io::AsRawHandle,
        time::{Duration, Instant},
    };
    use windows::Win32::{Foundation::HANDLE, System::Pipes::PeekNamedPipe};
    pipe.write_all(&[1]).ok()?;
    let mut buf = [0; wire::LIMIT];
    let start = Instant::now();
    while start.elapsed() < Duration::from_millis(300) {
        let mut size = 0;
        // Peek first. An empty nonblocking read can look like EOF on Windows.
        unsafe {
            PeekNamedPipe(
                HANDLE(pipe.as_raw_handle()),
                None,
                0,
                None,
                Some(&mut size),
                None,
            )
        }
        .ok()?;
        if size != 0 {
            let message = buf.get_mut(..size as usize)?;
            pipe.read_exact(message).ok()?;
            return serde_json::from_slice(message).ok();
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    None
}

pub(super) fn extension_path() -> Option<PathBuf> {
    Some(
        std::env::current_exe()
            .ok()?
            .with_file_name("continuity-extension"),
    )
}

const HOST: &str = "com.cipher.continuity";

// A silent tab conveys no information. Missing local prerequisites, however,
// are detectable without asking Chrome for a heartbeat or browsing history.
#[cfg(all(windows, not(test)))]
fn host_available() -> bool {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let Ok(root) = super::store::private_root() else {
        return false;
    };
    let manifest = root.join("com.cipher.continuity.json");
    let path = format!(r"Software\Google\Chrome\NativeMessagingHosts\{HOST}");
    let registered = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(path)
        .and_then(|key| key.get_value::<String, _>(""));
    registered.is_ok_and(|path| Path::new(&path) == manifest)
        && manifest.is_file()
        && std::env::current_exe()
            .is_ok_and(|exe| exe.with_file_name("continuity_browser.exe").is_file())
}

#[cfg(any(not(windows), test))]
fn host_available() -> bool {
    false
}

fn registration(
    install: bool,
    root: &Path,
    exe: &Path,
    update: impl FnOnce(Option<&Path>) -> std::io::Result<()>,
) -> std::io::Result<()> {
    let manifest = root.join("com.cipher.continuity.json");
    if install {
        if !exe.is_file() {
            return Err(std::io::ErrorKind::NotFound.into());
        }
        let body = serde_json::json!({
            "name":HOST,"description":"Cipher continuity","path":exe,
            "type":"stdio","allowed_origins":[wire::ORIGIN],
        });
        let tmp = tempfile::NamedTempFile::new_in(root)?;
        serde_json::to_writer(tmp.as_file(), &body)?;
        tmp.persist(&manifest)?;
        update(Some(&manifest))
    } else {
        update(None)?;
        match std::fs::remove_file(&manifest) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            other => other,
        }
    }
}

#[cfg(all(windows, not(test)))]
pub(super) fn register(install: bool) -> Result<()> {
    use winreg::{enums::*, RegKey};
    let root = super::store::private_root()?;
    let exe = std::env::current_exe()
        .map_err(|_| Error::Unavailable)?
        .with_file_name("continuity_browser.exe");
    registration(install, &root, &exe, |manifest| {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let path = format!(r"Software\Google\Chrome\NativeMessagingHosts\{HOST}");
        match hkcu.open_subkey(&path) {
            Ok(key) => {
                let existing: String = key.get_value("")?;
                if Path::new(&existing) != root.join("com.cipher.continuity.json") {
                    return Err(std::io::ErrorKind::AlreadyExists.into());
                }
                if manifest.is_none() {
                    return hkcu.delete_subkey(&path);
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e),
        }
        if let Some(manifest) = manifest {
            hkcu.create_subkey(&path)?
                .0
                .set_value("", &manifest.as_os_str())?;
        }
        Ok(())
    })
    .map_err(|_| Error::Unavailable)
}

#[cfg(any(not(windows), test))]
pub(super) fn register(_: bool) -> Result<()> {
    Err(Error::Unavailable)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::continuity::{store::Store, Change, Control};

    const T: i64 = 1_800_000_000_000;
    fn setup() -> (tempfile::TempDir, Store) {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let mut store = Store::open(&root.join("db")).unwrap();
        for (generation, change) in [
            Change::SelectedRoot {
                revision: 0,
                path: root.clone(),
            },
            Change::Domain {
                domain: "edit.example".into(),
                project: Some(project(&root)),
            },
            Change::Source {
                source: "browser".into(),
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
                    T,
                )
                .unwrap();
        }
        (tmp, store)
    }
    fn chrome() -> WindowIdentity {
        WindowIdentity {
            hwnd: 1,
            pid: 2,
            app: "chrome.exe".into(),
        }
    }
    fn hint(domain: &str) -> BrowserHint {
        BrowserHint {
            domain: domain.into(),
            at: T,
        }
    }

    #[test]
    fn missing_host_is_disconnected_without_a_browser_poll() {
        use crate::continuity::sources::{Collector, ContextInput, RevisionCache};
        let (_tmp, store) = setup();
        let mut cache = RevisionCache::default();
        let batch = Collector::new(&store, &[], &mut cache)
            .collect(ContextInput::default(), T)
            .unwrap();
        assert_eq!(batch.statuses["browser"], "disconnected");
        assert!(batch.events.is_empty() && batch.cursors.is_empty());
    }

    #[test]
    fn isolated_host_registration() {
        let tmp = tempfile::tempdir().unwrap();
        let exe = tmp.path().join("continuity_browser.exe");
        std::fs::write(&exe, b"fixture").unwrap();
        let mut registered = None;
        registration(true, tmp.path(), &exe, |path| {
            registered = path.map(Path::to_owned);
            Ok(())
        })
        .unwrap();
        let path = registered.clone().unwrap();
        let body: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(body["allowed_origins"], serde_json::json!([wire::ORIGIN]));
        assert_eq!(body["path"], serde_json::json!(exe));
        registration(false, tmp.path(), &exe, |value| {
            registered = value.map(Path::to_owned);
            Ok(())
        })
        .unwrap();
        assert!(registered.is_none() && !path.exists());
    }

    #[test]
    #[cfg(windows)]
    fn isolated_pipe_round_trip_and_disconnect() {
        use std::io::{Read, Write};
        let (base, sid) = wire::pipe::endpoint().unwrap();
        let name = format!("{base}-fixture-{}", std::process::id());
        let pipe = listen(&name, &sid).unwrap();
        assert!(!connected(&pipe));
        let mut client = File::options().read(true).write(true).open(&name).unwrap();
        assert!(connected(&pipe));
        assert!(!wire::pipe::sibling(
            &pipe,
            false,
            "expected-missing-host.exe"
        ));
        let exe = std::env::current_exe().unwrap();
        assert!(wire::pipe::sibling(
            &client,
            true,
            exe.file_name().unwrap().to_str().unwrap()
        ));
        let responder = std::thread::spawn(move || {
            let mut trigger = [0];
            client.read_exact(&mut trigger).unwrap();
            assert_eq!(trigger, [1]);
            client
                .write_all(br#"{"domain":"edit.example","at":1800000000000}"#)
                .unwrap();
            client
        });
        let input = request(&pipe).unwrap();
        assert_eq!((input.domain.as_str(), input.at), ("edit.example", T));
        drop(responder.join().unwrap());
        assert!(request(&pipe).is_none());
    }

    #[test]
    fn exact_mapping_and_exclusion_erase_evidence() {
        let (_tmp, mut store) = setup();
        let policy = store.policy(T).unwrap();
        assert!(!policy.can_backfill("browser"));
        for domain in [
            "127.0.0.1",
            "edit.example.",
            "*.example",
            "a..b",
            "edit.example:443",
            "edit.example?q",
            "-a.example",
        ] {
            assert!(!valid_domain(domain));
        }
        let event = policy
            .accept_browser(hint("edit.example"), T, &chrome(), Some(chrome()))
            .unwrap();
        let generation = store
            .commit_batch(crate::continuity::Batch {
                expected_policy_revision: policy.revision,
                events: vec![event],
                collected_at: T,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(store.events().unwrap().len(), 1);
        assert_eq!(store.checkpoints().unwrap()[0].last_user_at, None);
        store
            .apply_control(
                Control {
                    generation,
                    change: Change::Exclusion {
                        origin: "edit.example".into(),
                        excluded: true,
                    },
                },
                T + 1,
            )
            .unwrap();
        assert!(store.events().unwrap().is_empty() && store.checkpoints().unwrap().is_empty());
        assert!(store
            .policy(T + 2)
            .unwrap()
            .accept_browser(
                BrowserHint {
                    domain: "edit.example".into(),
                    at: T + 2
                },
                T + 2,
                &chrome(),
                Some(chrome())
            )
            .is_none());
    }

    #[test]
    fn reject_private_and_redirect() {
        let (_tmp, store) = setup();
        let policy = store.policy(T + 10_000).unwrap();
        let accept = |h| policy.accept_browser(h, T + 1, &chrome(), Some(chrome()));
        let accepted_private = serde_json::from_str::<BrowserHint>(
            r#"{"domain":"edit.example","at":1800000000000,"incognito":true}"#,
        )
        .ok()
        .and_then(accept)
        .iter()
        .count();
        assert_eq!(accepted_private, 0);
        let after_redirect = accept(hint("other.example")).iter().count();
        assert_eq!(after_redirect, 0);
        let event = accept(hint("edit.example")).unwrap();
        assert_eq!(event.project_hints, [project(&policy.roots[0])]);
        assert_eq!(event.kind, "domain");
        assert!(!event.evidence.contains('/'));
        assert!(policy
            .accept_browser(hint("edit.example"), T + 10_000, &chrome(), Some(chrome()))
            .is_none());
        assert!(policy
            .accept_browser(hint("edit.example"), T, &chrome(), None)
            .is_none());
        assert!(policy
            .accept_browser(
                hint("edit.example"),
                T,
                &chrome(),
                Some(WindowIdentity {
                    hwnd: 3,
                    ..chrome()
                })
            )
            .is_none());
    }

    #[test]
    fn host_disconnected() {
        let (_tmp, mut store) = setup();
        let paused = Change::Pause { paused: true };
        store
            .apply_control(
                Control {
                    generation: 3,
                    change: paused,
                },
                T + 1,
            )
            .unwrap();
        let policy = store.policy(T + 2).unwrap();
        let queued_after_pause = policy
            .accept_browser(hint("edit.example"), T + 2, &chrome(), Some(chrome()))
            .iter()
            .count();
        assert_eq!(queued_after_pause, 0);
        store
            .apply_control(
                Control {
                    generation: 4,
                    change: Change::Pause { paused: false },
                },
                T + 3,
            )
            .unwrap();
        assert!(store
            .policy(T + 4)
            .unwrap()
            .accept_browser(hint("edit.example"), T + 4, &chrome(), Some(chrome()))
            .is_none());
        assert!(store.events().unwrap().is_empty());
    }
}
