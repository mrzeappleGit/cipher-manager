//! One Chrome port, one live desktop request, one bounded hint. Never log or retry.
#[cfg(windows)]
#[path = "../continuity/browser_wire.rs"]
mod wire;

#[cfg(windows)]
fn forward() -> Option<()> {
    use std::{
        fs::OpenOptions,
        io::{self, Read, Write},
        os::windows::fs::OpenOptionsExt,
    };
    use windows::Win32::Storage::FileSystem::{SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT};

    if std::env::args_os().nth(1)? != wire::ORIGIN {
        return None;
    }
    let mut pipe = OpenOptions::new()
        .read(true)
        .write(true)
        .security_qos_flags((SECURITY_IDENTIFICATION | SECURITY_SQOS_PRESENT).0)
        .open(wire::pipe::endpoint()?.0)
        .ok()?;
    if !wire::pipe::sibling(&pipe, true, "cipher-manager.exe") {
        return None;
    }
    let mut ready = [0];
    pipe.read_exact(&mut ready).ok()?;
    if ready != [1] {
        return None;
    }
    let mut out = io::stdout().lock();
    out.write_all(b"\x04\0\0\0true").ok()?;
    out.flush().ok()?;

    let mut input = io::stdin().lock();
    let mut size = [0; 4];
    input.read_exact(&mut size).ok()?;
    let mut buf = [0; wire::LIMIT];
    let msg = buf.get_mut(..u32::from_le_bytes(size) as usize)?;
    input.read_exact(msg).ok()?;
    let hint: wire::BrowserHint = serde_json::from_slice(msg).ok()?;
    if !wire::valid_domain(&hint.domain) {
        return None;
    }
    pipe.write_all(&serde_json::to_vec(&hint).ok()?).ok()?;
    pipe.read_exact(&mut ready).ok()
}

fn main() {
    #[cfg(windows)]
    let _ = forward();
}
