//! CipherMonitor runs in the desktop process; web clients read its aggregate cache.

#[tauri::command]
pub fn monitor_snapshot(app: tauri::AppHandle) -> Result<Option<cipher_meter::desktop::Snapshot>, String> {
    cipher_meter::desktop::snapshot(&app)
}

#[tauri::command]
pub fn monitor_control(app: tauri::AppHandle, action: String) -> Result<(), String> {
    cipher_meter::desktop::control(&app, &action)
}

pub fn cached_snapshot() -> Result<Option<cipher_meter::desktop::Snapshot>, String> {
    cipher_meter::desktop::cached_snapshot()
}
