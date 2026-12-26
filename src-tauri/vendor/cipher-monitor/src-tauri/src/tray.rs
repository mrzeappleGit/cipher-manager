use ab_glyph::{point, Font, FontRef, PxScale, ScaleFont};
use tauri::{image::Image, Manager};

pub fn compact(total: u64) -> (String, &'static str) {
    let (value, unit) = if total >= 1_000_000_000 {
        (total as f64 / 1e9, "B")
    } else if total >= 1_000_000 {
        (total as f64 / 1e6, "M")
    } else if total >= 1_000 {
        (total as f64 / 1e3, "K")
    } else {
        (total as f64, "")
    };
    let number = if value < 100. && !unit.is_empty() {
        format!("{value:.1}")
    } else {
        format!("{value:.0}")
    };
    (number, unit)
}

pub fn icon(total: u64, worst: Option<f64>, size: u32, complete: bool) -> Image<'static> {
    styled_icon(total, worst, size, complete, "tokens", 75, 90)
}
pub fn styled_icon(total: u64, worst: Option<f64>, size: u32, complete: bool, style: &str, warning: u8, critical: u8) -> Image<'static> {
    let mut pixels = vec![0; (size * size * 4) as usize];
    let color = match worst {
        Some(p) if p >= f64::from(critical) => [255, 65, 78],
        Some(p) if p >= f64::from(warning) => [255, 42, 147],
        _ => [0, 229, 255],
    };
    // A dark backing keeps the readout legible on both taskbar themes.
    for pixel in pixels.chunks_exact_mut(4) {
        pixel.copy_from_slice(&[10, 10, 12, 245]);
    }
    let font = FontRef::try_from_slice(include_bytes!(
        "../../public/fonts/ShareTechMono-Regular.ttf"
    ))
    .expect("bundled font");
    let (number, unit) = match style {
        "limits" => (worst.map(|p| format!("{p:.0}")).unwrap_or_else(|| "--".into()), "%"),
        "icon" => ("C".into(), ""),
        _ => compact(total),
    };
    let unit = if complete || style != "tokens" {
        unit.to_string()
    } else {
        format!("{unit}+")
    };
    let lines = if unit.is_empty() {
        vec![(number.as_str(), size as f32 * 0.90, size as f32 * 0.80)]
    } else {
        vec![
            (number.as_str(), size as f32 * 0.63, size as f32 * 0.54),
            (unit.as_str(), size as f32 * 0.51, size as f32 * 0.94),
        ]
    };
    for (text, height, baseline) in lines {
        let scale = PxScale::from(height);
        let scaled = font.as_scaled(scale);
        let width: f32 = text
            .chars()
            .map(|c| scaled.h_advance(font.glyph_id(c)))
            .sum();
        let mut x = (size as f32 - width) / 2.;
        for c in text.chars() {
            let glyph = font
                .glyph_id(c)
                .with_scale_and_position(scale, point(x, baseline));
            x += scaled.h_advance(glyph.id);
            if let Some(outline) = font.outline_glyph(glyph) {
                let bounds = outline.px_bounds();
                outline.draw(|gx, gy, coverage| {
                    let px = gx as i32 + bounds.min.x as i32;
                    let py = gy as i32 + bounds.min.y as i32;
                    if px >= 0 && py >= 0 && px < size as i32 && py < size as i32 {
                        let offset = ((py as u32 * size + px as u32) * 4) as usize;
                        for i in 0..3 {
                            pixels[offset + i] = (pixels[offset + i] as f32 * (1. - coverage)
                                + color[i] as f32 * coverage)
                                as u8;
                        }
                        pixels[offset + 3] = 255;
                    }
                });
            }
        }
    }
    Image::new_owned(pixels, size, size)
}

pub fn show(app: &tauri::AppHandle) {
    if let Some(window) = app.try_state::<crate::popover::Handle>() { window.show(); }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compact_numbers_and_icons_fit_both_dpi_sizes() {
        assert_eq!(compact(12_400_000), ("12.4".into(), "M"));
        for size in [16, 24] {
            let image = icon(12_400_000, Some(80.), size, false);
            assert_eq!(image.rgba().len(), (size * size * 4) as usize);
            assert!(image.rgba().chunks(4).any(|p| p[0] > 100));
        }
    }
}
