# cipherManager 0.3.0-beta.2

Windows x64 beta for local agent history, notes and interactive sessions.

New since 0.3.0-beta.1:

- A new look, the Cartridge Journal, replaces the city. Today shows your projects as cartridges on a shelf above an open journal: where you stopped on the left, the next step and its checklist on the right.
- Dark mode. Switch between ivory and dark pages in the header, under More on a phone or in Settings. Each device remembers its own choice.
- The pages of a place are illustrated tabs, and the buttons of a page stand beside its title.
- Meetings at the same time have separate lines in the calendar.
- The desktop app can show a summary of pull request reviews from a Patchrook dashboard on your own Tailscale network. It is off until you enter an address.
- The Android source can copy a calendar feed into the phone's own calendar app. It needs cipherManager's calendar exporter, which is not part of this source.
- Updated Rust packages with known weaknesses, among them the ones for encrypted connections, JSON and the built-in SQLite.

## Installation and limitations

Use the Windows setup executable and compare its SHA-256 with SHA256SUMS.txt. This beta is unsigned unless the release explicitly states otherwise. The companion server must be stopped after active work finishes before upgrade/uninstall.

The installer does not include agent CLIs, media binaries, models or provider accounts. See dependencies.md in the source docs. Android, G2 and Stream Deck companions are experimental source-only integrations for this release.

Settings are shared using last-writer-wins semantics across clients. Atomic file replacement prevents partial writes; it is not collaborative merging. Turning Acting mode off prevents new guarded launches but does not stop existing processes or undo terminal input already sent.
