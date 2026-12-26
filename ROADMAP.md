# Roadmap — cipherManager (2026-11-01)

## Implemented AI workspace overhaul

Persistent missions now keep objectives, editable checklists, selected source excerpts, conversations, and run results together. Versioned project briefs are shared by project, and every run retains its original launch context. The overview, primary navigation, and dedicated Automations page expose work, attention, schedules, and results through one workspace.

The assistant uses native tool calling across Anthropic, OpenAI, Gemini, and capable compatible endpoints. Durable launch receipts prevent repeated requests from spawning duplicate processes. Job recovery distinguishes interrupted hosts from temporary connection failures; mission results still require user review. Failed mission hydration blocks writes until retry, and snapshots cannot reach live job controls.

Automated provider fixtures, mission/recovery tests, and browser checks cover the implementation. Live provider accounts, real agent task quality, and optional physical/native integrations require their own runtime validation.

Reviewed the current working tree, including work in progress. This updates the July 9 survey; “implemented” means present in code, not independently verified in the installed app. The release preparation below was implemented after the initial review.

The biggest opportunity is making the existing tools work reliably together: capture a meeting, track its actions, recall the evidence, and resume the work. There is already enough feature breadth to support that workflow.

## Implemented for the Windows beta

Portable publishing defaults, bundled server controls, atomic ordered state saves, startup hydration, retryable credential migration, job redaction, Acting-mode launch gates, checked scheduled tasks, confined vault writes and truthful automation launch bookkeeping are implemented with regression coverage. MIT licensing, a clean source exporter, redacted secret scans and Windows draft-release CI are prepared. See docs/testing-windows.md for validation scope; publication and integration/device checks remain separate.

## Implemented in Phase 24

**Meeting follow-through** links actions to their source in Calendar & tasks. My list and meeting notes share completion. Event prep and the meeting prep assistant tool show outstanding work from related notes and tasks. Reordered actions keep their status, and you can match substantial rewrites explicitly. See [meeting follow-through](docs/dependencies.md#meeting-follow-through) for matching rules and storage.

## Implemented in Phase 25

**Connected search** opens Search, Universal search and Recall transcript hits at the matching message when an anchor is available. Universal search, Recall and meeting prep open linked notes in Knowledge, with Obsidian available on demand. The reader shows incoming wiki and Markdown links, source excerpts, scan status and a way back to the previous note. See [connected search](docs/dependencies.md#connected-search) for supported links and scan limits.

## Implemented in Phase 26

**Source health** distinguishes the local server, desktop app, snapshot, preview and connection problems. Live web startup waits for a verified server. Universal search and Recall show partial matches while other sources load and support retrying only failed reads. The assistant’s search tool flags incomplete results. See [source health](docs/dependencies.md#source-health) for the recovery behavior and timeout limits.

## Implemented in Phase 27

**Keyboard navigation** keeps the highlighted command selected while projects, apps and files load. The navigation, the Ctrl+K field and Universal search share one screen list. Desktop users can now jump straight to Ask about my work. See [keyboard navigation](docs/dependencies.md#keyboard-navigation) for shortcuts and search terms.

## Implemented in Phase 28

**Terminal reliability** pauses input if an interactive write fails or times out. Agents keeps a separate in-memory line for each attached session on the page. Check the terminal before retrying a line or resuming typing. Reconnecting never resends a failed write. See [terminal delivery](docs/dependencies.md#terminal-delivery) for recovery and draft lifetime.

## Later / speculative

- **Reduce initial loading work if phone measurements justify it** — measure real-phone startup, then load more pages on demand, as `src/App.tsx` already does for some of them. · effort: S–M · V/E/C: 3/2/3 · `src/App.tsx`, `src/pages/Dashboard.tsx`
- **A content calendar or another task provider** — retained from the previous survey; implement when a concrete recurring workflow cannot be handled by current Schedule/Deck features. · effort: M–L · V/E/C: 2/4/2 · `src/pages/Schedule.tsx`, `src/pages/Deck.tsx`

V/E/C = value, effort, confidence, each 1–5; higher effort means more work. Security and execution-control correctness take priority over pure value-to-effort. S is localized; M crosses a few existing layers; L includes substantial integration/platform work. These are relative sizes, not time commitments.

## Implemented inventory (unranked)

- Usage analytics, activity and project drill-down — `src/pages/Dashboard.tsx`, `src/pages/Projects.tsx`.
- Claude, Codex and Antigravity history ingestion — `src-tauri/src/claude.rs`, `src-tauri/src/codex.rs`, `src-tauri/src/antigravity.rs`.
- Calendar, Asana tasks, personal to-dos, meeting prep and quick scripts — `src/pages/Deck.tsx`.
- Vault/document reader, contract doctor and reviewable memory inbox — `src/pages/Documents.tsx`.
- Keyword and semantic recall with answer sources — `src/pages/Ask.tsx`, `src-tauri/src/brain.rs`.
- Transcript search, the Ctrl+K field and cross-source Universal search — `src/pages/Search.tsx`, `src/components/FieldDialog.tsx`, `src/lib/universal.ts`.
- Headless jobs, automations, audit history and Windows scheduled tasks — `src/lib/jobs.ts`, `src/pages/Skills.tsx`, `src-tauri/src/commands.rs`.
- Interactive agent terminals hosted by serve — `src/pages/Agents.tsx`, `src-tauri/src/agents.rs`.
- Meeting capture, transcription, notes, people pages and action import — `src/lib/meetingRec.ts`, `src/lib/people.ts`.
- Voice commands, spoken responses and follow-ups — `src/lib/voice.ts`, `src-tauri/src/voice.rs`.
- Live clips, VOD highlights, captions and compilations — `src/pages/Highlights.tsx`, `src-tauri/src/sizzle.rs`.
- Screenshots, global shortcuts and Scribe — `src/pages/Screenshots.tsx`, `src/App.tsx`, `src-tauri/src/scribe/mod.rs`.
- Shared settings, OS credentials, remote access, cloud snapshot and G2 pairing — `src/lib/appState.ts`, `src-tauri/src/secrets.rs`, `src/pages/Settings.tsx`, `src-tauri/src/snapshot.rs`, `src-tauri/src/g2.rs`.

The previous “Now” items are implemented: phone vault routes in serve and the remote-access Settings card. Voice result speech, follow-ups and phone job notifications are present too. They should no longer appear as new feature proposals. The in-app roadmap now records the implemented beta preparation; unimplemented product improvements remain above.

## Comparable-tool check

- [Raycast Search Bar](https://manual.raycast.com/search-bar) makes apps, commands, files, events and quicklinks reachable through one search. cipherManager has the foundations; the relevant improvement is reliable, complete navigation and correct result destinations.
- [Obsidian Backlinks](https://obsidian.md/help/Plugins/Backlinks) exposes references into the active note with surrounding context. cipherManager generates wiki-links in people pages, and its reader shows the notes that link to the open one.

These comparisons inform workflow proposals, not a requirement to match either product feature for feature.

## Explicitly out of scope

- A broad backend rewrite or splitting commands.rs solely because it is large — the shared-command layout is deliberate; fix common boundaries where callers already converge.
- New state-management, test or search frameworks — installed tools and existing helpers cover these improvements.
- External vector database or custom embedding model — no demonstrated need beyond the local index.
- Multi-user/cloud-hosted brain, continuous screen-history capture or a new graph editor — substantial expansion without a demonstrated workflow gap.
- More integrations before execution, persistence and recall are dependable — preserve existing content calendar and task provider ideas without committing to them yet.
- Destructive unattended skills — retain the prior roadmap's restriction; execution-control work must not expand authorization.
- Discord self-bots, marketplace submission for the personal Stream Deck plugin and an iOS-native app — remain outside the previously agreed scope.
