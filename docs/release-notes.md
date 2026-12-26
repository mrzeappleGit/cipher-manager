# cipherManager 0.3.0-beta.1

Windows x64 beta for local agent history, notes and interactive sessions.

New since 0.2.0-beta.1:

- The whole interface is redrawn as a city at night.
- Ask Cipher is one conversation on its own page, in the Ctrl+K field on every page and on paired devices. It can use the app's own tools. Small changes need Acting mode, and scripts and jobs ask you first.
- Missions keep a goal, its plan, chosen sources, runs and results together.
- On the desktop, a private work history on this PC lets you pick up where you left off, see how projects connect and ask about your own work with linked sources. Each source starts off.
- CipherMonitor shows provider usage, cost estimates, history and plan limits, with a tray icon, a desktop avatar and alerts.
- Automations show their latest outcome, back off after failed starts and can file their results in your notes folder.
- Meeting reminders, a morning rundown and an end-of-day recap can be spoken through Home Assistant.
- A phone can reach the app through a server you control. Every address on that route needs the access token or, for the read-only widget and glasses pages, the token of a device you paired.
- Codex entries use saved conversation titles, including renames, across Projects, session details and search.
- Updated packages with known security problems. Proton mail support is gone.

## Installation and limitations

Use the Windows setup executable and compare its SHA-256 with SHA256SUMS.txt. This beta is unsigned unless the release explicitly states otherwise. The companion server must be stopped after active work finishes before upgrade/uninstall.

The installer does not include agent CLIs, media binaries, models or provider accounts. See dependencies.md in the source docs. Android, G2 and Stream Deck companions are experimental source-only integrations for this release.

Settings are shared using last-writer-wins semantics across clients. Atomic file replacement prevents partial writes; it is not collaborative merging. Turning Acting mode off prevents new guarded launches but does not stop existing processes or undo terminal input already sent.
