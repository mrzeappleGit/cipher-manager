# CipherMonitor integration

Bundled from CipherMeter 0.2.0. The provider engine, native tray, popover/settings, desktop avatar, and regression tests are retained here so CipherManager builds independently of the original project.

The library is initialized and shut down by CipherManager's Tauri lifecycle. It has no separate executable, startup registration, or Quit action. Native Monitor settings, alerts, pricing, avatar position, and optional encrypted Cursor settings live under `%APPDATA%/cipherManager/monitor`. This imported native subsystem owns its settings; CipherManager's existing global settings remain frontend-owned.

The Monitor page uses the in-memory snapshot on desktop. The authenticated local server reads an atomically replaced aggregate snapshot from the same fixed directory, with no prompts or credentials. The desktop app must be running for updates; the page marks stale snapshots and expired limits. Static snapshots do not include live Monitor data. Settings and avatar controls are desktop-only.

Source parsers, pricing, limit freshness, alerts, history, CSV export, DPI handling, and native controls retain the upstream checks. Run them from the repository root with `cargo test --manifest-path src-tauri/Cargo.toml -p cipher-meter`. Frontend period/freshness checks run with `npm test -- src/lib/monitor.test.ts`.

Provider requests use existing local logins for read-only usage endpoints. Cursor dashboard access remains off until explicitly enabled in Monitor's native settings. Credentials are never refreshed, rewritten, or returned to the frontend.

Share Tech Mono is bundled with its OFL notice in `public/fonts`. The desktop avatar is a plain ring drawn in code; `assets/avatar/{idle,active,warning,critical}.png` (384 x 576) replace it when they are there at build time. Local adaptations are limited to host lifecycle, namespaced tray actions, host-owned startup, isolated Monitor configuration, aggregate snapshot sharing, and snapshot deserialization.
