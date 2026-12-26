//! Usage-driven desktop companion. Rendering stays native; no persistent WebView.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mood {
    Idle,
    Active,
    Warning,
    Critical,
}

pub fn mood(worst: Option<f64>, active: bool) -> Mood {
    Reading {
        worst,
        active,
        ..Reading::default()
    }
    .mood()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn usage_states_and_threshold_boundaries() {
        assert_eq!(mood(None, false), Mood::Idle);
        assert_eq!(mood(None, true), Mood::Active);
        assert_eq!(mood(Some(74.99), true), Mood::Active);
        assert_eq!(mood(Some(75.), false), Mood::Warning);
        assert_eq!(mood(Some(89.99), true), Mood::Warning);
        assert_eq!(mood(Some(90.), false), Mood::Critical);
        assert_eq!(mood(Some(110.), true), Mood::Critical);
    }
}

use ab_glyph::{point, Font, FontRef, PxScale, ScaleFont};
use image::{imageops, Rgba, RgbaImage};

impl Mood {
    fn label(self) -> &'static str {
        match self {
            Self::Idle => "IDLE",
            Self::Active => "ACTIVE",
            Self::Warning => "WARNING",
            Self::Critical => "CRITICAL",
        }
    }
    fn color(self) -> [u8; 3] {
        match self {
            Self::Warning => [255, 42, 147],
            Self::Critical => [255, 65, 78],
            _ => [0, 229, 255],
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Reading {
    pub total: u64,
    pub complete: bool,
    pub worst: Option<f64>,
    pub active: bool,
    pub warning: u8,
    pub critical: u8,
}

impl Default for Reading {
    fn default() -> Self {
        Self {
            total: 0,
            complete: false,
            worst: None,
            active: false,
            warning: 75,
            critical: 90,
        }
    }
}

impl Reading {
    fn mood(self) -> Mood {
        match self.worst {
            Some(p) if p >= f64::from(self.critical) => Mood::Critical,
            Some(p) if p >= f64::from(self.warning) => Mood::Warning,
            _ if self.active => Mood::Active,
            _ => Mood::Idle,
        }
    }
}

#[cfg(avatar_art)]
fn sprites() -> Result<Vec<RgbaImage>, image::ImageError> {
    [
        include_bytes!("../../assets/avatar/idle.png").as_slice(),
        include_bytes!("../../assets/avatar/active.png").as_slice(),
        include_bytes!("../../assets/avatar/warning.png").as_slice(),
        include_bytes!("../../assets/avatar/critical.png").as_slice(),
    ]
    .iter()
    .map(|bytes| image::load_from_memory(bytes).map(|im| im.to_rgba8()))
    .collect()
}

/// A ring that fills clockwise as the mood gets worse.
#[cfg(not(avatar_art))]
fn sprites() -> Result<Vec<RgbaImage>, image::ImageError> {
    let ring = |mood: Mood, fill: f32| {
        let [r, g, b] = mood.color();
        RgbaImage::from_fn(384, 576, |x, y| {
            let (dx, dy) = (x as f32 - 192., y as f32 - 320.);
            let inside = (24. - (dx.hypot(dy) - 140.).abs()).clamp(0., 1.);
            let lit = (dx.atan2(-dy) / std::f32::consts::TAU).rem_euclid(1.) < fill;
            Rgba([r, g, b, (inside * if lit { 255. } else { 60. }) as u8])
        })
    };
    Ok(vec![
        ring(Mood::Idle, 0.15),
        ring(Mood::Active, 0.4),
        ring(Mood::Warning, 0.75),
        ring(Mood::Critical, 1.),
    ])
}

// 192x288 logical pixels. The same rasterizer is exercised at 100% and 150% in tests.
pub fn render(reading: Reading, dpi: u32) -> Result<RgbaImage, image::ImageError> {
    render_scaled(reading, dpi, 100)
}

pub fn render_scaled(
    reading: Reading,
    dpi: u32,
    size_percent: u32,
) -> Result<RgbaImage, image::ImageError> {
    Ok(paint(&sprites()?, reading, dpi, size_percent))
}

fn preset(size_percent: u32) -> u32 {
    match size_percent {
        50 | 75 | 100 => size_percent,
        _ => 100,
    }
}

fn scale(dpi: u32, size_percent: u32) -> f32 {
    dpi.clamp(96, 384) as f32 / 96. * preset(size_percent) as f32 / 100.
}

fn paint(sprites: &[RgbaImage], reading: Reading, dpi: u32, size_percent: u32) -> RgbaImage {
    let scale = scale(dpi, size_percent);
    let mood = reading.mood();
    let width = (192. * scale).round() as u32;
    let height = (288. * scale).round() as u32;
    let mut canvas = RgbaImage::new(width, height);
    let sprite = imageops::resize(
        &sprites[mood as usize],
        (256. * scale * 2. / 3.).round() as u32,
        (256. * scale).round() as u32,
        imageops::FilterType::Triangle,
    );
    imageops::overlay(
        &mut canvas,
        &sprite,
        ((width - sprite.width()) / 2) as i64,
        0,
    );
    let color = mood.color();
    let left = (12. * scale) as u32;
    let top = (250. * scale) as u32;
    for y in top..height {
        for x in left..width - left {
            let edge = y == top || y == height - 1 || x == left || x == width - left - 1;
            canvas.put_pixel(
                x,
                y,
                if edge {
                    Rgba([color[0] / 3, color[1] / 3, color[2] / 3, 255])
                } else {
                    Rgba([10, 10, 12, 255])
                },
            );
        }
    }
    let (number, unit) = crate::tray::compact(reading.total);
    let suffix = if reading.complete { "" } else { "+" };
    text(
        &mut canvas,
        &format!("{number}{unit}{suffix} TOKENS TODAY"),
        14. * scale,
        266. * scale,
        color,
    );
    let limit = reading
        .worst
        .map(|p| format!("{p:.0}% LIMIT"))
        .unwrap_or("LIMITS --".into());
    text(
        &mut canvas,
        &format!("{} / {limit}", mood.label()),
        11. * scale,
        281. * scale,
        [195, 198, 208],
    );
    canvas
}

fn text(canvas: &mut RgbaImage, value: &str, height: f32, baseline: f32, color: [u8; 3]) {
    let font = FontRef::try_from_slice(include_bytes!(
        "../../public/fonts/ShareTechMono-Regular.ttf"
    ))
    .expect("bundled font");
    let scaled = font.as_scaled(PxScale::from(height));
    let width: f32 = value
        .chars()
        .map(|c| scaled.h_advance(font.glyph_id(c)))
        .sum();
    let mut x = (canvas.width() as f32 - width) / 2.;
    for c in value.chars() {
        let glyph = font
            .glyph_id(c)
            .with_scale_and_position(height, point(x, baseline));
        x += scaled.h_advance(glyph.id);
        if let Some(outline) = font.outline_glyph(glyph) {
            let bounds = outline.px_bounds();
            outline.draw(|gx, gy, coverage| {
                let px = gx as i32 + bounds.min.x as i32;
                let py = gy as i32 + bounds.min.y as i32;
                if px >= 0 && py >= 0 && px < canvas.width() as i32 && py < canvas.height() as i32 {
                    let pixel = canvas.get_pixel_mut(px as u32, py as u32);
                    for i in 0..3 {
                        pixel[i] =
                            (pixel[i] as f32 * (1. - coverage) + color[i] as f32 * coverage) as u8;
                    }
                }
            });
        }
    }
}

fn premultiplied_bgra(image: RgbaImage) -> Vec<u8> {
    let mut pixels = image.into_raw();
    for p in pixels.chunks_exact_mut(4) {
        p.swap(0, 2);
        for i in 0..3 {
            p[i] = ((p[i] as u16 * p[3] as u16 + 127) / 255) as u8;
        }
    }
    pixels
}

#[cfg(test)]
mod render_tests {
    use super::*;
    #[test]
    fn configured_thresholds_drive_mood_and_pixels() {
        for (percent, expected) in [
            (59.99, Mood::Active),
            (60., Mood::Warning),
            (79.99, Mood::Warning),
            (80., Mood::Critical),
        ] {
            let reading = Reading {
                worst: Some(percent),
                active: true,
                warning: 60,
                critical: 80,
                ..Reading::default()
            };
            assert_eq!(reading.mood(), expected);
            let frame = render(reading, 96).unwrap();
            let color = expected.color();
            assert_eq!(
                *frame.get_pixel(12, 250),
                Rgba([color[0] / 3, color[1] / 3, color[2] / 3, 255])
            );
        }
    }

    #[test]
    fn size_presets_scale_pixels_at_each_dpi() {
        let reading = Reading {
            worst: Some(90.),
            ..Reading::default()
        };
        for dpi in [96, 144] {
            for size in [50, 75, 100] {
                let frame = render_scaled(reading, dpi, size).unwrap();
                assert_eq!(
                    frame.dimensions(),
                    (192 * dpi * size / 9600, 288 * dpi * size / 9600)
                );
                assert_eq!(frame.get_pixel(0, 0)[3], 0);
                assert!(frame.pixels().any(|p| p[3] == 255));
                assert_eq!(
                    frame.get_pixel(frame.width() / 2, frame.height() - 2)[3],
                    255
                );
            }
        }
        assert_eq!(
            render_scaled(reading, 96, 0).unwrap(),
            render(reading, 96).unwrap()
        );
    }

    #[test]
    fn all_sprites_have_alpha_and_badges_scale_at_100_and_150_percent() {
        let sprites = sprites().unwrap();
        assert_eq!(sprites.len(), 4);
        for sprite in &sprites {
            assert_eq!(sprite.dimensions(), (384, 576));
            assert!(sprite.pixels().any(|p| p[3] == 0));
            assert!(sprite.pixels().any(|p| p[3] > 240));
        }
        for dpi in [96, 144] {
            for (worst, active) in [
                (None, false),
                (Some(20.), true),
                (Some(75.), true),
                (Some(90.), true),
            ] {
                let frame = paint(
                    &sprites,
                    Reading {
                        total: 12_400_000,
                        complete: false,
                        worst,
                        active,
                        ..Reading::default()
                    },
                    dpi,
                    100,
                );
                assert_eq!(frame.dimensions(), (192 * dpi / 96, 288 * dpi / 96));
                assert_eq!(frame.get_pixel(0, 0)[3], 0);
                let bgra = premultiplied_bgra(frame);
                assert!(bgra
                    .chunks_exact(4)
                    .all(|p| p[..3].iter().all(|c| *c <= p[3])));
            }
        }
    }
}

#[cfg(windows)]
mod native {
    use super::*;
    use serde::{Deserialize, Serialize};
    use std::{
        cell::RefCell,
        fs,
        mem::{size_of, zeroed},
        path::PathBuf,
        ptr::{null, null_mut},
        sync::{Arc, Mutex},
    };
    use tauri::Manager;
    use windows_sys::Win32::{
        Foundation::*,
        Graphics::Gdi::*,
        System::LibraryLoader::GetModuleHandleW,
        UI::{Controls::*, HiDpi::*, WindowsAndMessaging::*},
    };

    const UPDATE: u32 = WM_APP + 71;
    const TOGGLE: u32 = WM_APP + 72;
    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }

    #[derive(Serialize, Deserialize)]
    #[serde(default)]
    struct Settings {
        position: Option<[i32; 2]>,
        visible: bool,
    }
    impl Default for Settings {
        fn default() -> Self {
            Self {
                position: None,
                visible: true,
            }
        }
    }
    struct State {
        reading: Reading,
        size_percent: u32,
        tooltip: String,
    }

    struct Data {
        app: tauri::AppHandle,
        latest: Arc<Mutex<State>>,
        sprites: Vec<RgbaImage>,
        painted: Option<(Reading, u32, u32)>,
        tooltip: HWND,
        tooltip_text: Vec<u16>,
        settings: Settings,
        path: PathBuf,
    }
    impl Data {
        fn save(&self) {
            if let Ok(json) = serde_json::to_vec(&self.settings) {
                let _ = fs::write(&self.path, json);
            }
        }
    }

    pub struct Handle {
        hwnd: usize,
        latest: Arc<Mutex<State>>,
    }
    impl Handle {
        pub fn update(&self, reading: Reading) {
            let mut latest = self.latest.lock().unwrap_or_else(|e| e.into_inner());
            if latest.reading != reading {
                latest.reading = reading;
                // No payload pointers cross threads; the window reads the latest complete value.
                unsafe {
                    PostMessageW(self.hwnd as HWND, UPDATE, 0, 0);
                }
            }
        }
        pub fn configure(&self, size_percent: u32, tooltip: String) {
            let size_percent = preset(size_percent);
            let tooltip = bounded_tooltip(&tooltip);
            let mut latest = self.latest.lock().unwrap_or_else(|e| e.into_inner());
            if latest.size_percent != size_percent || latest.tooltip != tooltip {
                latest.size_percent = size_percent;
                latest.tooltip = tooltip;
                unsafe {
                    PostMessageW(self.hwnd as HWND, UPDATE, 0, 0);
                }
            }
        }
        pub fn toggle(&self) {
            unsafe {
                PostMessageW(self.hwnd as HWND, TOGGLE, 0, 0);
            }
        }
        pub fn close(&self) {
            unsafe {
                DestroyWindow(self.hwnd as HWND);
            }
        }
    }

    // Native per-pixel alpha window: no WebView or animation timer while the avatar sits idle.
    // Microsoft: https://learn.microsoft.com/windows/win32/api/winuser/nf-winuser-updatelayeredwindow
    pub fn start(app: &tauri::AppHandle, path: PathBuf) -> Result<(), Box<dyn std::error::Error>> {
        let sprites = sprites()?;
        let settings: Settings = fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let latest = Arc::new(Mutex::new(State {
            reading: Reading::default(),
            size_percent: 100,
            tooltip: "Usage limits unavailable".into(),
        }));
        unsafe {
            let class = wide("cipher-meter-avatar");
            let instance = GetModuleHandleW(null());
            let wc = WNDCLASSW {
                style: CS_DBLCLKS,
                lpfnWndProc: Some(procedure),
                hInstance: instance,
                lpszClassName: class.as_ptr(),
                hCursor: LoadCursorW(null_mut(), IDC_HAND),
                ..zeroed()
            };
            if RegisterClassW(&wc) == 0 && GetLastError() != ERROR_CLASS_ALREADY_EXISTS {
                return Err(std::io::Error::last_os_error().into());
            }
            let [x, y] = settings.position.unwrap_or([0, 0]);
            let hwnd = CreateWindowExW(
                WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE,
                class.as_ptr(),
                wide(&format!("{} avatar", crate::desktop::app_name())).as_ptr(),
                WS_POPUP,
                x,
                y,
                192,
                288,
                null_mut(),
                null_mut(),
                instance,
                null(),
            );
            if hwnd.is_null() {
                return Err(std::io::Error::last_os_error().into());
            }
            let mut tooltip_text = wide("Usage limits unavailable");
            let tooltip = match create_tooltip(hwnd, &mut tooltip_text) {
                Ok(tooltip) => tooltip,
                Err(error) => {
                    DestroyWindow(hwnd);
                    return Err(error);
                }
            };
            let data = Box::new(RefCell::new(Data {
                app: app.clone(),
                latest: latest.clone(),
                sprites,
                painted: None,
                tooltip,
                tooltip_text,
                settings,
                path,
            }));
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, Box::into_raw(data) as isize);
            let cell = &*(GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const RefCell<Data>);
            {
                let mut d = cell.borrow_mut();
                place(
                    hwnd,
                    d.settings.position.is_none(),
                    GetDpiForWindow(hwnd),
                    100,
                );
                if !draw(hwnd, &mut d, GetDpiForWindow(hwnd)) {
                    drop(d);
                    DestroyWindow(hwnd);
                    return Err("Cannot draw the desktop avatar".into());
                }
                if d.settings.visible {
                    ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                }
            }
            app.manage(Handle {
                hwnd: hwnd as usize,
                latest,
            });
        }
        Ok(())
    }

    fn bounded_tooltip(text: &str) -> String {
        text.chars()
            .filter(|c| !c.is_control() || *c == '\n')
            .take(512)
            .collect()
    }

    fn bounded_position(x: i32, y: i32, w: i32, h: i32, area: RECT) -> (i32, i32) {
        (
            x.clamp(area.left, (area.right - w).max(area.left)),
            y.clamp(area.top, (area.bottom - h).max(area.top)),
        )
    }

    unsafe fn tool_info(hwnd: HWND, text: &mut [u16]) -> TTTOOLINFOW {
        TTTOOLINFOW {
            cbSize: size_of::<TTTOOLINFOW>() as u32,
            uFlags: TTF_IDISHWND,
            hwnd,
            uId: hwnd as usize,
            lpszText: text.as_mut_ptr(),
            ..zeroed()
        }
    }

    unsafe fn create_tooltip(
        hwnd: HWND,
        text: &mut [u16],
    ) -> Result<HWND, Box<dyn std::error::Error>> {
        let controls = INITCOMMONCONTROLSEX {
            dwSize: size_of::<INITCOMMONCONTROLSEX>() as u32,
            dwICC: ICC_WIN95_CLASSES,
        };
        if InitCommonControlsEx(&controls) == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        let tooltip = CreateWindowExW(
            WS_EX_TOPMOST | WS_EX_NOACTIVATE,
            TOOLTIPS_CLASSW,
            null(),
            WS_POPUP | TTS_ALWAYSTIP | TTS_NOPREFIX,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            hwnd,
            null_mut(),
            GetModuleHandleW(null()),
            null(),
        );
        if tooltip.is_null() {
            return Err(std::io::Error::last_os_error().into());
        }
        let info = tool_info(hwnd, text);
        if SendMessageW(tooltip, TTM_ADDTOOLW, 0, &info as *const _ as isize) == 0 {
            DestroyWindow(tooltip);
            return Err("Cannot attach avatar tooltip".into());
        }
        SendMessageW(tooltip, TTM_SETMAXTIPWIDTH, 0, 360);
        Ok(tooltip)
    }

    unsafe fn place(hwnd: HWND, initial: bool, dpi: u32, size_percent: u32) {
        let mut info: MONITORINFO = zeroed();
        info.cbSize = size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut info) == 0 {
            return;
        }
        let mut rect: RECT = zeroed();
        GetWindowRect(hwnd, &mut rect);
        let scale = scale(dpi, size_percent);
        let (w, h, gap) = (
            (192. * scale).round() as i32,
            (288. * scale).round() as i32,
            (16. * scale).round() as i32,
        );
        let area = info.rcWork;
        let max_x = (area.right - w).max(area.left);
        let max_y = (area.bottom - h).max(area.top);
        let (x, y) = if initial {
            (max_x - gap, max_y - gap)
        } else {
            (rect.left, rect.top)
        };
        let (x, y) = bounded_position(x, y, w, h, area);
        SetWindowPos(hwnd, null_mut(), x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE);
    }

    unsafe fn draw(hwnd: HWND, data: &mut Data, dpi: u32) -> bool {
        let (reading, size_percent) = {
            let latest = data.latest.lock().unwrap_or_else(|e| e.into_inner());
            (latest.reading, latest.size_percent)
        };
        if data.painted == Some((reading, dpi, size_percent)) {
            return true;
        }
        if data.painted.map(|(_, old_dpi, size)| (old_dpi, size)) != Some((dpi, size_percent)) {
            place(hwnd, false, dpi, size_percent);
        }
        let frame = paint(&data.sprites, reading, dpi, size_percent);
        let (w, h) = frame.dimensions();
        let pixels = premultiplied_bgra(frame);
        let dc = CreateCompatibleDC(null_mut());
        if dc.is_null() {
            return false;
        }
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w as i32,
                biHeight: -(h as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                ..zeroed()
            },
            ..zeroed()
        };
        let mut bits = null_mut();
        let bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        if bitmap.is_null() {
            DeleteDC(dc);
            return false;
        }
        std::ptr::copy_nonoverlapping(pixels.as_ptr(), bits as *mut u8, pixels.len());
        let old = SelectObject(dc, bitmap);
        let size = SIZE {
            cx: w as i32,
            cy: h as i32,
        };
        let origin = POINT { x: 0, y: 0 };
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: 255,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };
        let ok = UpdateLayeredWindow(
            hwnd,
            null_mut(),
            null(),
            &size,
            dc,
            &origin,
            0,
            &blend,
            ULW_ALPHA,
        ) != 0;
        SelectObject(dc, old);
        DeleteObject(bitmap);
        DeleteDC(dc);
        if ok {
            data.painted = Some((reading, dpi, size_percent));
            let (number, unit) = crate::tray::compact(reading.total);
            let suffix = if reading.complete { "" } else { "+" };
            let limit = reading
                .worst
                .map(|p| format!("{p:.0}% highest limit"))
                .unwrap_or("Limits unavailable".into());
            SetWindowTextW(
                hwnd,
                wide(&format!(
                    "{} avatar | {} | {number}{unit}{suffix} tokens today | {limit}",
                    crate::desktop::app_name(),
                    reading.mood().label()
                ))
                .as_ptr(),
            );
        }
        ok
    }

    unsafe extern "system" fn procedure(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match message {
            WM_NCHITTEST => return HTCAPTION as isize,
            WM_MOUSEACTIVATE => return MA_NOACTIVATE as isize,
            WM_NCDESTROY => {
                let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut RefCell<Data>;
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                if !ptr.is_null() {
                    drop(Box::from_raw(ptr));
                }
                return DefWindowProcW(hwnd, message, wparam, lparam);
            }
            UPDATE | TOGGLE | WM_CLOSE | WM_NCRBUTTONUP | WM_NCLBUTTONDBLCLK | WM_EXITSIZEMOVE
            | WM_DPICHANGED | WM_DISPLAYCHANGE | WM_NCMOUSEMOVE | WM_NCLBUTTONDOWN => {}
            _ => return DefWindowProcW(hwnd, message, wparam, lparam),
        }
        let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const RefCell<Data>;
        if ptr.is_null() {
            return DefWindowProcW(hwnd, message, wparam, lparam);
        }
        // Window operations can synchronously re-enter this procedure. Never alias mutable data.
        let Ok(mut data) = (*ptr).try_borrow_mut() else {
            PostMessageW(hwnd, UPDATE, 0, 0);
            return 0;
        };
        let size_percent = data
            .latest
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .size_percent;
        match message {
            UPDATE => {
                let text = wide(
                    &data
                        .latest
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .tooltip,
                );
                if text != data.tooltip_text {
                    data.tooltip_text = text;
                    let info = tool_info(hwnd, &mut data.tooltip_text);
                    SendMessageW(
                        data.tooltip,
                        TTM_UPDATETIPTEXTW,
                        0,
                        &info as *const _ as isize,
                    );
                }
                if data.settings.visible {
                    let dpi = GetDpiForWindow(hwnd);
                    draw(hwnd, &mut data, dpi);
                }
            }
            WM_NCMOUSEMOVE => {
                // The avatar uses native caption dragging, so hover arrives as a nonclient event.
                // https://learn.microsoft.com/windows/win32/controls/ttm-relayevent
                let event = MSG {
                    hwnd,
                    message,
                    wParam: wparam,
                    lParam: lparam,
                    time: GetMessageTime() as u32,
                    pt: POINT {
                        x: lparam as i16 as i32,
                        y: (lparam >> 16) as i16 as i32,
                    },
                };
                SendMessageW(data.tooltip, TTM_RELAYEVENT, 0, &event as *const _ as isize);
                drop(data);
                return DefWindowProcW(hwnd, message, wparam, lparam);
            }
            WM_NCLBUTTONDOWN => {
                SendMessageW(data.tooltip, TTM_POP, 0, 0);
                drop(data);
                return DefWindowProcW(hwnd, message, wparam, lparam);
            }
            TOGGLE | WM_CLOSE | WM_NCRBUTTONUP => {
                data.settings.visible = message == TOGGLE && !data.settings.visible;
                if data.settings.visible {
                    place(hwnd, false, GetDpiForWindow(hwnd), size_percent);
                    draw(hwnd, &mut data, GetDpiForWindow(hwnd));
                    ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                } else {
                    SendMessageW(data.tooltip, TTM_POP, 0, 0);
                    ShowWindow(hwnd, SW_HIDE);
                }
                data.save();
            }
            WM_NCLBUTTONDBLCLK => {
                let app = data.app.clone();
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || crate::tray::show(&handle));
            }
            WM_DPICHANGED => {
                // https://learn.microsoft.com/windows/win32/hidpi/wm-dpichanged
                let rect = *(lparam as *const RECT);
                SetWindowPos(
                    hwnd,
                    null_mut(),
                    rect.left,
                    rect.top,
                    rect.right - rect.left,
                    rect.bottom - rect.top,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                );
                let dpi = (wparam & 0xffff) as u32;
                place(hwnd, false, dpi, size_percent);
                draw(hwnd, &mut data, dpi);
            }
            WM_DISPLAYCHANGE => {
                place(hwnd, false, GetDpiForWindow(hwnd), size_percent);
                draw(hwnd, &mut data, GetDpiForWindow(hwnd));
            }
            WM_EXITSIZEMOVE => {
                place(hwnd, false, GetDpiForWindow(hwnd), size_percent);
                let mut rect: RECT = zeroed();
                GetWindowRect(hwnd, &mut rect);
                data.settings.position = Some([rect.left, rect.top]);
                data.save();
            }
            _ => {}
        }
        0
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn tooltip_is_bounded_and_resize_keeps_avatar_in_work_area() {
            assert_eq!(
                bounded_tooltip("Claude\0\r\n5-hour: 91%"),
                "Claude\n5-hour: 91%"
            );
            assert_eq!(
                bounded_tooltip(&"\u{1F600}".repeat(1024)).chars().count(),
                512
            );
            let area = RECT {
                left: -1920,
                top: 0,
                right: 0,
                bottom: 1040,
            };
            for dpi in [96, 144] {
                for size in [50, 75, 100] {
                    let scale = scale(dpi, size);
                    let (w, h) = ((192. * scale) as i32, (288. * scale) as i32);
                    assert_eq!(bounded_position(20, 2000, w, h, area), (-w, 1040 - h));
                    assert_eq!(bounded_position(-3000, -200, w, h, area), (-1920, 0));
                }
            }
            assert_eq!(bounded_position(0, 0, 3000, 2000, area), (-1920, 0));
        }
    }
}
#[cfg(windows)]
pub use native::{start, Handle};
