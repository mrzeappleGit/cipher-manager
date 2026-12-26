//! Graphite surfaces and blue selection, shared by the native monitor pages.
use std::{mem::size_of, ptr::null, sync::OnceLock};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::{Dwm::*, Gdi::*},
    UI::{
        Controls::*, HiDpi::GetDpiForWindow, Input::KeyboardAndMouse::IsWindowEnabled,
        WindowsAndMessaging::*,
    },
};

pub const BACKGROUND: COLORREF = 0x0032271f; // #1f2732
const SURFACE: COLORREF = 0x00423328;
const TEXT: COLORREF = 0x00f7f2ee;
const MUTED: COLORREF = 0x00ccbaad;
const ACCENT: COLORREF = 0x00ffa658;
const BORDER: COLORREF = 0x00574639;
fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(Some(0)).collect()
}

pub fn brush(surface: bool) -> HBRUSH {
    // These two class/control brushes live for the process, like the registered window class.
    static BRUSHES: OnceLock<[usize; 2]> = OnceLock::new();
    BRUSHES.get_or_init(|| unsafe {
        [
            CreateSolidBrush(BACKGROUND) as usize,
            CreateSolidBrush(SURFACE) as usize,
        ]
    })[usize::from(surface)] as HBRUSH
}
pub fn style(class: &str, style: u32) -> u32 {
    if class == "COMBOBOX" {
        style | CBS_OWNERDRAWFIXED as u32 | CBS_HASSTRINGS as u32
    } else if class == "BUTTON" && style & 0xf == BS_PUSHBUTTON as u32 {
        style | BS_OWNERDRAW as u32
    } else {
        style
    }
}
pub unsafe fn control(hwnd: HWND, class: &str) {
    if class == "RICHEDIT50W" {
        // Hide the editing grid around the report's shaded limit bars.
        SendMessageW(hwnd, WM_USER + 204, 0x20000, 0x20000); // EM_SETEDITSTYLE, SES_HIDEGRIDLINES
    }
    SetWindowTheme(
        hwnd,
        wide(if class == "COMBOBOX" {
            "DarkMode_CFD"
        } else {
            "DarkMode_Explorer"
        })
        .as_ptr(),
        null(),
    );
}
pub unsafe fn caption(hwnd: HWND) {
    for (attribute, value) in [
        (DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND as u32),
        (DWMWA_USE_IMMERSIVE_DARK_MODE, 1u32),
        (DWMWA_CAPTION_COLOR, BACKGROUND),
        (DWMWA_TEXT_COLOR, TEXT),
        (DWMWA_BORDER_COLOR, BORDER),
    ] {
        // Older Windows versions ignore unsupported caption attributes.
        DwmSetWindowAttribute(
            hwnd,
            attribute as u32,
            &value as *const _ as _,
            size_of::<u32>() as u32,
        );
    }
}
unsafe fn rounded_surface(dc: HDC, rect: RECT, dpi: u32, color: COLORREF) {
    let brush = CreateSolidBrush(color);
    let old_brush = SelectObject(dc, brush);
    let old_pen = SelectObject(dc, GetStockObject(NULL_PEN));
    let radius = (12 * dpi.max(96) / 96) as i32;
    RoundRect(dc, rect.left, rect.top, rect.right, rect.bottom, radius, radius);
    SelectObject(dc, old_pen);
    SelectObject(dc, old_brush);
    DeleteObject(brush);
}
unsafe fn text(dc: HDC, value: &str, rect: RECT, color: COLORREF, format: u32) {
    SetBkMode(dc, TRANSPARENT as i32);
    SetTextColor(dc, color);
    let mut rect = rect;
    DrawTextW(
        dc,
        wide(value).as_ptr(),
        -1,
        &mut rect,
        DT_SINGLELINE | DT_VCENTER | format,
    );
}

pub unsafe fn message(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> Option<LRESULT> {
    if matches!(
        message,
        WM_CTLCOLORSTATIC | WM_CTLCOLORBTN | WM_CTLCOLOREDIT | WM_CTLCOLORLISTBOX
    ) {
        let surface = matches!(message, WM_CTLCOLOREDIT | WM_CTLCOLORLISTBOX);
        SetTextColor(
            wparam as HDC,
            if IsWindowEnabled(lparam as HWND) == 0 {
                MUTED
            } else {
                TEXT
            },
        );
        SetBkColor(wparam as HDC, if surface { SURFACE } else { BACKGROUND });
        return Some(brush(surface) as LRESULT);
    }
    if message == WM_MEASUREITEM {
        let item = &mut *(lparam as *mut MEASUREITEMSTRUCT);
        if item.CtlType == ODT_COMBOBOX {
            item.itemHeight = 26 * GetDpiForWindow(hwnd).max(96) / 96;
            return Some(1);
        }
    }
    if message == WM_DRAWITEM {
        let item = &*(lparam as *const DRAWITEMSTRUCT);
        if item.CtlType == ODT_BUTTON || item.CtlType == ODT_COMBOBOX {
            let saved = SaveDC(item.hDC);
            SelectObject(item.hDC, SendMessageW(item.hwndItem, WM_GETFONT, 0, 0) as HGDIOBJ);
            FillRect(item.hDC, &item.rcItem, brush(false));
            rounded_surface(
                item.hDC,
                item.rcItem,
                GetDpiForWindow(hwnd),
                if item.itemState & ODS_SELECTED != 0 { BORDER } else { SURFACE },
            );
            let mut label = vec![0u16; 4097];
            let count = if item.CtlType == ODT_COMBOBOX {
                if item.itemID == u32::MAX {
                    0
                } else {
                    let length =
                        SendMessageW(item.hwndItem, CB_GETLBTEXTLEN, item.itemID as usize, 0);
                    if !(0..4096).contains(&length) {
                        0
                    } else {
                        SendMessageW(
                            item.hwndItem,
                            CB_GETLBTEXT,
                            item.itemID as usize,
                            label.as_mut_ptr() as isize,
                        ) as i32
                    }
                }
            } else {
                GetWindowTextW(item.hwndItem, label.as_mut_ptr(), label.len() as i32)
            };
            let mut rect = item.rcItem;
            rect.left += 10 * GetDpiForWindow(hwnd).max(96) as i32 / 96;
            rect.right -= 8;
            text(
                item.hDC,
                &String::from_utf16_lossy(&label[..count.max(0) as usize]),
                rect,
                if item.itemState & ODS_DISABLED != 0 {
                    MUTED
                } else if item.itemState & ODS_SELECTED != 0 {
                    ACCENT
                } else {
                    TEXT
                },
                if item.CtlType == ODT_BUTTON {
                    DT_CENTER
                } else {
                    DT_LEFT | DT_END_ELLIPSIS
                },
            );
            if item.itemState & ODS_FOCUS != 0 {
                DrawFocusRect(item.hDC, &item.rcItem);
            }
            RestoreDC(item.hDC, saved);
            return Some(1);
        }
    }
    if message == WM_NOTIFY {
        let header = &*(lparam as *const NMHDR);
        let id = header.idFrom as i32;
        if header.code == NM_CUSTOMDRAW
            && ((101..=103).contains(&id) || (2000..=2002).contains(&id))
        {
            let draw = &*(lparam as *const NMCUSTOMDRAW);
            if draw.dwDrawStage == CDDS_PREPAINT {
                let saved = SaveDC(draw.hdc);
                SelectObject(draw.hdc, SendMessageW(header.hwndFrom, WM_GETFONT, 0, 0) as HGDIOBJ);
                let selected =
                    SendMessageW(header.hwndFrom, BM_GETCHECK, 0, 0) == BST_CHECKED as isize;
                FillRect(draw.hdc, &draw.rc, brush(false));
                if selected || draw.uItemState & CDIS_HOT != 0 {
                    rounded_surface(draw.hdc, draw.rc, GetDpiForWindow(hwnd), SURFACE);
                }
                let mut label = [0u16; 64];
                let count = GetWindowTextW(header.hwndFrom, label.as_mut_ptr(), label.len() as i32);
                text(
                    draw.hdc,
                    &String::from_utf16_lossy(&label[..count.max(0) as usize]),
                    draw.rc,
                    if selected { ACCENT } else { MUTED },
                    DT_CENTER,
                );
                if draw.uItemState & CDIS_FOCUS != 0 {
                    DrawFocusRect(draw.hdc, &draw.rc);
                }
                RestoreDC(draw.hdc, saved);
                return Some(CDRF_SKIPDEFAULT as LRESULT);
            }
        }
    }
    None
}
