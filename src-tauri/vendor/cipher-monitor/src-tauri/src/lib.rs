#[cfg(feature = "desktop")]
pub mod avatar;
#[cfg(feature = "desktop")]
pub mod desktop;
pub mod providers;
#[cfg(feature = "desktop")]
pub mod tray;
pub mod usage;

pub mod settings;

#[cfg(feature = "desktop")]
pub mod popover;
#[cfg(feature = "desktop")]
mod native_settings;

#[cfg(all(feature = "desktop", windows))]
mod native_theme;
