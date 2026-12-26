use crate::{desktop, settings::Settings};
use std::{
    cell::Cell,
    path::PathBuf,
    ptr::{null, null_mut},
};
use tauri::{AppHandle, Manager};
use windows_sys::Win32::{
    Foundation::{HINSTANCE, HWND},
    Graphics::Gdi::{CreateFontW, DeleteObject, CLEARTYPE_QUALITY, DEFAULT_CHARSET, HFONT},
    System::LibraryLoader::GetModuleHandleW,
    UI::{
        Controls::{BST_CHECKED, EM_SETLIMITTEXT},
        Input::KeyboardAndMouse::SetFocus,
        WindowsAndMessaging::*,
    },
};

const GENERAL: u8 = 0;
const SOURCES: u8 = 1;
const CURSOR: u8 = 2;
const EVERY_PAGE: u8 = 3;
const NAV: u16 = 2000;
const NOTIFICATIONS: u16 = 2010;
const WARNING: u16 = 2011;
const CRITICAL: u16 = 2012;
const REFRESH: u16 = 2015;
const TRAY: u16 = 2016;
const AVATAR: u16 = 2017;
const SAVE_GENERAL: u16 = 2018;
const TEST_ALERT: u16 = 2019;
const PROVIDERS: u16 = 2020;
const ROOTS: u16 = 2023;
const SAVE_SOURCES: u16 = 2026;
const PRICING: u16 = 2027;
const CURSOR_ENABLED: u16 = 2030;
const COOKIE: u16 = 2031;
const SAVE_CURSOR: u16 = 2032;
const FORGET_COOKIE: u16 = 2033;
const COOKIE_INFO: u16 = 2034;
const STATUS: u16 = 2090;
const IDS: [&str; 3] = ["claude", "chatgpt", "cursor"];
const NAMES: [&str; 3] = ["Claude", "ChatGPT", "Cursor"];
const STYLES: [&str; 3] = ["tokens", "limits", "icon"];
const SIZES: [u32; 3] = [50, 75, 100];

struct Control {
    hwnd: HWND,
    id: u16,
    page: u8,
    rect: [i32; 4], // Logical pixels; width 0 stretches to the right edge.
}

pub(crate) struct Pane {
    app: AppHandle,
    parent: HWND,
    instance: HINSTANCE,
    controls: Vec<Control>,
    page: u8,
    visible: Cell<bool>,
    font: Cell<HFONT>,
    font_dpi: Cell<u32>,
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}
fn percentage(text: &str) -> Result<u8, String> {
    text.trim()
        .parse::<u8>()
        .ok()
        .filter(|n| (1..=100).contains(n))
        .ok_or_else(|| "Enter a whole percentage from 1 to 100.".into())
}
fn folder_paths(text: &str) -> Result<Vec<PathBuf>, String> {
    let paths: Vec<_> = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(PathBuf::from)
        .collect();
    if paths.len() > 8
        || paths
            .iter()
            .any(|path| !path.is_absolute() || path.as_os_str().len() > 1024)
    {
        return Err("Enter up to 8 absolute folder paths per provider, one per line.".into());
    }
    Ok(paths)
}

pub(crate) fn create(parent: HWND, app: AppHandle) -> Result<Pane, String> {
    let mut pane = Pane {
        app,
        parent,
        instance: unsafe { GetModuleHandleW(null()) },
        controls: vec![],
        page: GENERAL,
        visible: Cell::new(false),
        font: Cell::new(null_mut()),
        font_dpi: Cell::new(0),
    };
    for (index, label) in ["General", "Sources", "Cursor"].into_iter().enumerate() {
        pane.add(
            "BUTTON",
            label,
            NAV + index as u16,
            EVERY_PAGE,
            [0, 0, 0, 28],
            WS_TABSTOP
                | BS_AUTORADIOBUTTON as u32
                | BS_PUSHLIKE as u32
                | if index == 0 { WS_GROUP } else { 0 },
        )?;
    }
    pane.check(
        "Enable limit notifications",
        NOTIFICATIONS,
        GENERAL,
        [0, 46, 0, 24],
    )?;
    pane.label("Warning %", GENERAL, [0, 85, 120, 24])?;
    pane.edit(WARNING, GENERAL, [140, 81, 72, 28], ES_NUMBER as u32, 3)?;
    pane.label("Critical %", GENERAL, [0, 123, 120, 24])?;
    pane.edit(CRITICAL, GENERAL, [140, 119, 72, 28], ES_NUMBER as u32, 3)?;
    pane.label("Startup is managed in CipherManager Settings.", GENERAL, [0, 160, 0, 48])?;
    pane.label("Check limits", GENERAL, [0, 236, 125, 24])?;
    let intervals: Vec<_> = (1..=15)
        .map(|n| format!("Every {n} minute{}", if n == 1 { "" } else { "s" }))
        .collect();
    pane.combo(
        REFRESH,
        GENERAL,
        [140, 230, 0, 250],
        intervals.iter().map(String::as_str),
    )?;
    pane.label("Tray display", GENERAL, [0, 278, 125, 24])?;
    pane.combo(
        TRAY,
        GENERAL,
        [140, 272, 0, 130],
        ["Token count", "Limit percentage", "Icon"],
    )?;
    pane.label("Avatar size", GENERAL, [0, 320, 125, 24])?;
    pane.combo(
        AVATAR,
        GENERAL,
        [140, 314, 0, 130],
        ["Small", "Medium", "Large"],
    )?;
    pane.button("Save general", SAVE_GENERAL, GENERAL, [0, 372, 150, 32])?;
    pane.button("Test notification", TEST_ALERT, GENERAL, [162, 372, 0, 32])?;

    pane.label("Visible providers", SOURCES, [0, 43, 0, 22])?;
    for (index, name) in NAMES.into_iter().enumerate() {
        pane.check(
            name,
            PROVIDERS + index as u16,
            SOURCES,
            [index as i32 * 130, 70, 120, 24],
        )?;
        pane.label(
            &format!("Extra {name} folders (one per line)"),
            SOURCES,
            [0, 106 + index as i32 * 90, 0, 22],
        )?;
        pane.edit(
            ROOTS + index as u16,
            SOURCES,
            [0, 130 + index as i32 * 90, 0, 54],
            ES_MULTILINE as u32
                | ES_AUTOVSCROLL as u32
                | ES_AUTOHSCROLL as u32
                | ES_WANTRETURN as u32
                | WS_VSCROLL
                | WS_HSCROLL,
            8256,
        )?;
    }
    pane.button("Save sources", SAVE_SOURCES, SOURCES, [0, 390, 150, 32])?;
    pane.button("Open pricing file", PRICING, SOURCES, [162, 390, 0, 32])?;

    pane.check(
        "Read Cursor dashboard usage",
        CURSOR_ENABLED,
        CURSOR,
        [0, 46, 0, 24],
    )?;
    pane.label("Uses your Cursor login to read usage and monthly limits. Local tracking continues when disconnected.", CURSOR, [0, 84, 0, 56])?;
    pane.label("Session cookie (optional)", CURSOR, [0, 156, 0, 24])?;
    pane.edit(
        COOKIE,
        CURSOR,
        [0, 183, 0, 30],
        ES_PASSWORD as u32 | ES_AUTOHSCROLL as u32,
        8192,
    )?;
    pane.add("STATIC", "", COOKIE_INFO, CURSOR, [0, 226, 0, 42], 0)?;
    pane.label("Leave blank to keep a saved cookie or use your Cursor login. Saved cookies are encrypted by Windows.", CURSOR, [0, 280, 0, 58])?;
    pane.button("Save Cursor", SAVE_CURSOR, CURSOR, [0, 365, 150, 32])?;
    pane.button(
        "Forget saved cookie",
        FORGET_COOKIE,
        CURSOR,
        [162, 365, 0, 32],
    )?;
    pane.add(
        "EDIT",
        "",
        STATUS,
        EVERY_PAGE,
        [0, 0, 0, 54],
        ES_MULTILINE as u32 | ES_READONLY as u32 | WS_TABSTOP,
    )?;
    let settings = desktop::get_settings(pane.app.state());
    pane.update(&settings);
    if let Err(error) = pane.refresh_cursor() {
        pane.set_text(STATUS, &error);
    }
    pane.show(false);
    Ok(pane)
}

impl Pane {
    fn add(
        &mut self,
        class: &str,
        text: &str,
        id: u16,
        page: u8,
        rect: [i32; 4],
        style: u32,
    ) -> Result<(), String> {
        let hwnd = unsafe {
            CreateWindowExW(
                if class == "EDIT" && id != STATUS {
                    WS_EX_CLIENTEDGE
                } else {
                    0
                },
                wide(class).as_ptr(),
                wide(text).as_ptr(),
                WS_CHILD | crate::native_theme::style(class, style),
                0,
                0,
                1,
                1,
                self.parent,
                id as usize as HMENU,
                self.instance,
                null(),
            )
        };
        if hwnd.is_null() {
            return Err("Could not create the native settings controls.".into());
        }
        unsafe {
            crate::native_theme::control(hwnd, class);
        }
        self.controls.push(Control {
            hwnd,
            id,
            page,
            rect,
        });
        Ok(())
    }
    fn label(&mut self, text: &str, page: u8, rect: [i32; 4]) -> Result<(), String> {
        self.add("STATIC", text, 0, page, rect, 0)
    }
    fn button(&mut self, text: &str, id: u16, page: u8, rect: [i32; 4]) -> Result<(), String> {
        self.add("BUTTON", text, id, page, rect, WS_TABSTOP)
    }
    fn check(&mut self, text: &str, id: u16, page: u8, rect: [i32; 4]) -> Result<(), String> {
        self.add(
            "BUTTON",
            text,
            id,
            page,
            rect,
            WS_TABSTOP | BS_AUTOCHECKBOX as u32 | WS_GROUP,
        )
    }
    fn edit(
        &mut self,
        id: u16,
        page: u8,
        rect: [i32; 4],
        style: u32,
        limit: usize,
    ) -> Result<(), String> {
        self.add("EDIT", "", id, page, rect, WS_TABSTOP | style)?;
        unsafe {
            SendMessageW(self.control(id), EM_SETLIMITTEXT, limit, 0);
        }
        Ok(())
    }
    fn combo<'a>(
        &mut self,
        id: u16,
        page: u8,
        rect: [i32; 4],
        items: impl IntoIterator<Item = &'a str>,
    ) -> Result<(), String> {
        self.add(
            "COMBOBOX",
            "",
            id,
            page,
            rect,
            WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST as u32,
        )?;
        for text in items {
            unsafe {
                SendMessageW(
                    self.control(id),
                    CB_ADDSTRING,
                    0,
                    wide(text).as_ptr() as isize,
                );
            }
        }
        Ok(())
    }
    fn control(&self, id: u16) -> HWND {
        self.controls
            .iter()
            .find(|c| c.id == id)
            .expect("settings control")
            .hwnd
    }
    fn set_text(&self, id: u16, text: &str) {
        unsafe {
            SetWindowTextW(self.control(id), wide(text).as_ptr());
        }
    }
    fn text(&self, id: u16) -> Result<String, String> {
        let length = unsafe { GetWindowTextLengthW(self.control(id)) };
        if !(0..=8256).contains(&length) {
            return Err("Settings input is too long.".into());
        }
        let mut value = vec![0u16; length as usize + 1];
        let read =
            unsafe { GetWindowTextW(self.control(id), value.as_mut_ptr(), value.len() as i32) };
        let result = String::from_utf16(&value[..read as usize])
            .map_err(|_| "Settings input must be valid text.".into());
        value.fill(0);
        result
    }
    fn checked(&self, id: u16) -> bool {
        unsafe { SendMessageW(self.control(id), BM_GETCHECK, 0, 0) == BST_CHECKED as isize }
    }
    fn set_checked(&self, id: u16, checked: bool) {
        unsafe {
            SendMessageW(self.control(id), BM_SETCHECK, usize::from(checked), 0);
        }
    }
    fn selected(&self, id: u16, count: usize) -> Result<usize, String> {
        let index = unsafe { SendMessageW(self.control(id), CB_GETCURSEL, 0, 0) };
        if index < 0 || index as usize >= count {
            Err("Choose a setting from each dropdown.".into())
        } else {
            Ok(index as usize)
        }
    }
    fn select(&self, id: u16, index: usize) {
        unsafe {
            SendMessageW(self.control(id), CB_SETCURSEL, index, 0);
        }
    }

    pub(crate) fn update(&mut self, settings: &Settings) {
        self.set_checked(NOTIFICATIONS, settings.notifications);
        self.set_text(WARNING, &settings.warning.to_string());
        self.set_text(CRITICAL, &settings.critical.to_string());
        self.select(REFRESH, settings.refresh_minutes.saturating_sub(1) as usize);
        self.select(
            TRAY,
            STYLES
                .iter()
                .position(|style| *style == settings.tray_style)
                .unwrap_or(0),
        );
        self.select(
            AVATAR,
            SIZES
                .iter()
                .position(|size| *size == settings.avatar_size)
                .unwrap_or(2),
        );
        for (index, id) in IDS.into_iter().enumerate() {
            self.set_checked(
                PROVIDERS + index as u16,
                settings.providers.iter().any(|value| value == id),
            );
            let roots = settings
                .extra_roots
                .get(id)
                .map(|paths| {
                    paths
                        .iter()
                        .map(|path| path.to_string_lossy())
                        .collect::<Vec<_>>()
                        .join("\r\n")
                })
                .unwrap_or_default();
            self.set_text(ROOTS + index as u16, &roots);
        }
    }
    fn refresh_cursor(&self) -> Result<(), String> {
        match desktop::get_cursor_settings(self.app.state()) {
            Ok(info) => {
                self.set_checked(CURSOR_ENABLED, info.enabled);
                self.set_text(
                    COOKIE_INFO,
                    if info.cookie_set {
                        "A saved cookie is available. Its value is never displayed."
                    } else {
                        "No saved cookie. Your existing Cursor login is the fallback."
                    },
                );
                Ok(())
            }
            Err(error) => {
                self.set_text(
                    COOKIE_INFO,
                    "Saved Cursor settings cannot be read. Forget can clear the saved cookie.",
                );
                Err(error)
            }
        }
    }
    fn command(&mut self, id: u16) -> Result<Option<Settings>, String> {
        if (NAV..=NAV + 2).contains(&id) {
            if self.page == CURSOR && id != NAV + u16::from(CURSOR) {
                self.set_text(COOKIE, "");
            }
            self.page = (id - NAV) as u8;
            self.set_text(STATUS, "");
            self.show(self.visible.get());
            return Ok(None);
        }
        match id {
            SAVE_GENERAL | SAVE_SOURCES => {
                let mut settings = desktop::get_settings(self.app.state());
                if id == SAVE_GENERAL {
                    settings.notifications = self.checked(NOTIFICATIONS);
                    settings.warning = percentage(&self.text(WARNING)?)?;
                    settings.critical = percentage(&self.text(CRITICAL)?)?;
                    settings.refresh_minutes = self.selected(REFRESH, 15)? as u8 + 1;
                    settings.tray_style = STYLES[self.selected(TRAY, STYLES.len())?].into();
                    settings.avatar_size = SIZES[self.selected(AVATAR, SIZES.len())?];
                } else {
                    settings.providers = IDS
                        .iter()
                        .enumerate()
                        .filter(|(index, _)| self.checked(PROVIDERS + *index as u16))
                        .map(|(_, id)| (*id).into())
                        .collect();
                    for (index, provider) in IDS.into_iter().enumerate() {
                        settings.extra_roots.insert(
                            provider.into(),
                            folder_paths(&self.text(ROOTS + index as u16)?)?,
                        );
                    }
                }
                desktop::save_settings(self.app.clone(), self.app.state(), settings.clone())?;
                self.set_text(STATUS, "Settings saved.");
                Ok(Some(settings))
            }
            TEST_ALERT => {
                desktop::test_notification(self.app.clone())?;
                self.set_text(
                    STATUS,
                    "Test notification sent. Windows controls whether it is shown.",
                );
                Ok(None)
            }
            PRICING => {
                desktop::open_pricing(self.app.state())?;
                self.set_text(
                    STATUS,
                    "Opened pricing.json. Save that file to apply price changes.",
                );
                Ok(None)
            }
            SAVE_CURSOR => {
                let cookie = self.text(COOKIE)?;
                self.set_text(COOKIE, "");
                desktop::save_cursor_settings(
                    self.app.state(),
                    self.checked(CURSOR_ENABLED),
                    (!cookie.trim().is_empty()).then_some(cookie),
                    false,
                )?;
                self.refresh_cursor()?;
                self.set_text(STATUS, "Cursor settings saved. Usage will refresh shortly.");
                Ok(None)
            }
            FORGET_COOKIE => {
                self.set_text(COOKIE, "");
                desktop::save_cursor_settings(
                    self.app.state(),
                    self.checked(CURSOR_ENABLED),
                    None,
                    true,
                )?;
                self.refresh_cursor()?;
                self.set_text(
                    STATUS,
                    "Saved cookie removed. An enabled connection can still use your Cursor login.",
                );
                Ok(None)
            }
            _ => Ok(None),
        }
    }
    pub(crate) fn handle_command(&mut self, id: u16) -> Result<Option<Settings>, String> {
        let result = self.command(id);
        if let Err(error) = &result {
            self.set_text(STATUS, error);
            unsafe {
                SetFocus(self.control(STATUS));
            }
        }
        result
    }
    pub(crate) fn show(&self, visible: bool) {
        self.visible.set(visible);
        for control in &self.controls {
            unsafe {
                ShowWindow(
                    control.hwnd,
                    if visible && (control.page == EVERY_PAGE || control.page == self.page) {
                        SW_SHOW
                    } else {
                        SW_HIDE
                    },
                );
            }
        }
        for index in 0..3 {
            self.set_checked(NAV + index, self.page == index as u8);
        }
        if !visible {
            self.set_text(COOKIE, "");
        }
    }
    /// x/y/width/height are physical client pixels; internal offsets scale from 96 DPI.
    pub(crate) fn layout(&self, x: i32, y: i32, width: i32, height: i32, dpi: u32) {
        let scale = |n: i32| ((i64::from(n) * i64::from(dpi) + 48) / 96) as i32;
        if self.font_dpi.get() != dpi {
            let font = unsafe {
                CreateFontW(
                    -scale(14),
                    0,
                    0,
                    0,
                    400,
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
            };
            if !font.is_null() {
                for control in &self.controls {
                    unsafe {
                        SendMessageW(control.hwnd, WM_SETFONT, font as usize, 1);
                    }
                }
                let old = self.font.replace(font);
                if !old.is_null() {
                    unsafe {
                        DeleteObject(old);
                    }
                }
                self.font_dpi.set(dpi);
            }
        }
        for control in &self.controls {
            let [cx, cy, cw, ch] = control.rect;
            let (left, top, w, h) = if (NAV..=NAV + 2).contains(&control.id) {
                let index = i32::from(control.id - NAV);
                let tab_width = (width - scale(12)) / 3;
                (index * (tab_width + scale(6)), 0, tab_width, scale(28))
            } else if control.id == STATUS {
                (0, height - scale(54), width, scale(54))
            } else {
                (
                    scale(cx),
                    scale(cy),
                    if cw == 0 {
                        width - scale(cx)
                    } else {
                        scale(cw)
                    },
                    scale(ch),
                )
            };
            unsafe {
                MoveWindow(control.hwnd, x + left, y + top, w.max(1), h.max(1), 1);
            }
        }
    }
}
impl Drop for Pane {
    fn drop(&mut self) {
        for control in &self.controls {
            unsafe {
                DestroyWindow(control.hwnd);
            }
        }
        let font = self.font.get();
        if !font.is_null() {
            unsafe {
                DeleteObject(font);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_form_inputs_reject_invalid_percentages_and_folder_lists() {
        assert_eq!(percentage(" 75 ").unwrap(), 75);
        for value in ["", "0", "101", "-1", "1.5", "256"] {
            assert!(percentage(value).is_err());
        }
        let dir = tempfile::tempdir().unwrap();
        let input = format!("\r\n {} \r\n", dir.path().display());
        assert_eq!(
            folder_paths(&input).unwrap(),
            vec![dir.path().to_path_buf()]
        );
        assert!(folder_paths("relative\\folder").is_err());
        assert!(folder_paths(
            &std::iter::repeat_n(dir.path().display().to_string(), 9)
                .collect::<Vec<_>>()
                .join("\n")
        )
        .is_err());
        assert!(folder_paths(" \n ").unwrap().is_empty());
    }
}
