//! Shared by the desktop and native messaging sidecar. Nothing here touches app state.
use serde::{Deserialize, Serialize};

pub const ORIGIN: &str = "chrome-extension://ohbhioobbdcibkihpfjpdgojpbfgkncn/";
pub const LIMIT: usize = 384;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct BrowserHint {
    pub domain: String,
    pub at: i64,
}

pub fn valid_domain(domain: &str) -> bool {
    let Some((_, suffix)) = domain.rsplit_once('.') else {
        return false;
    };
    domain.len() <= 253
        && suffix.len() >= 2
        && suffix.bytes().all(|b| b.is_ascii_lowercase())
        && domain.split('.').all(|part| {
            (1..=63).contains(&part.len())
                && !part.starts_with('-')
                && !part.ends_with('-')
                && part
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

#[cfg(windows)]
pub mod pipe {
    use std::{fs::File, os::windows::io::AsRawHandle};
    use windows::{
        core::PWSTR,
        Win32::{
            Foundation::{CloseHandle, LocalFree, HANDLE, HLOCAL},
            Security::{
                Authorization::ConvertSidToStringSidW, GetTokenInformation, TokenUser, TOKEN_QUERY,
                TOKEN_USER,
            },
            System::{Pipes::*, Threading::*},
        },
    };

    fn sid(process: HANDLE) -> Option<String> {
        // SAFETY: TokenUser and its variable-length SID share an aligned buffer.
        // ConvertSid allocates its own string, released after the copy.
        unsafe {
            let mut token = HANDLE::default();
            OpenProcessToken(process, TOKEN_QUERY, &mut token).ok()?;
            let mut buffer = [0usize; 64];
            let mut size = 0;
            let result = GetTokenInformation(
                token,
                TokenUser,
                Some(buffer.as_mut_ptr().cast()),
                std::mem::size_of_val(&buffer) as u32,
                &mut size,
            );
            let _ = CloseHandle(token);
            result.ok()?;
            let user = &*buffer.as_ptr().cast::<TOKEN_USER>();
            let mut text = PWSTR::null();
            ConvertSidToStringSidW(user.User.Sid, &mut text).ok()?;
            let result = text.to_string().ok();
            let _ = LocalFree(HLOCAL(text.0.cast()));
            result
        }
    }

    pub fn endpoint() -> Option<(String, String)> {
        let user = sid(unsafe { GetCurrentProcess() })?;
        Some((format!(r"\\.\pipe\CipherContinuity-{user}"), user))
    }

    pub fn sibling(file: &File, server: bool, name: &str) -> bool {
        let mut pid = 0;
        let pipe = HANDLE(file.as_raw_handle());
        // SAFETY: File stays live, Win32 fills a local PID and bounded UTF-16 buffer.
        unsafe {
            let result = if server {
                GetNamedPipeServerProcessId(pipe, &mut pid)
            } else {
                GetNamedPipeClientProcessId(pipe, &mut pid)
            };
            if result.is_err() {
                return false;
            }
            let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                return false;
            };
            let mut path = [0u16; 1024];
            let mut len = path.len() as u32;
            let result = QueryFullProcessImageNameW(
                process,
                PROCESS_NAME_WIN32,
                PWSTR(path.as_mut_ptr()),
                &mut len,
            );
            let owner = sid(process);
            let _ = CloseHandle(process);
            result.is_ok()
                && owner.is_some()
                && owner == sid(GetCurrentProcess())
                && std::env::current_exe().is_ok_and(|exe| {
                    same_file::is_same_file(
                        exe.with_file_name(name),
                        String::from_utf16_lossy(&path[..len as usize]),
                    )
                    .unwrap_or(false)
                })
        }
    }
}
