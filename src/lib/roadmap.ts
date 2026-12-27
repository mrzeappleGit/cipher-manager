// Roadmap data for the Cipher suite. Edit here to update the Roadmap tab —
// it's plain structured data, no backend needed.

export type RoadmapStatus = "shipped" | "in-progress" | "planned";

export interface RoadmapItem {
  title: string;
  detail?: string;
  status: RoadmapStatus;
}

export interface RoadmapPhase {
  name: string;
  note?: string;
  items: RoadmapItem[];
}

export interface RoadmapProject {
  id: string;
  name: string;
  tagline: string;
  phases: RoadmapPhase[];
}

const s = (title: string, detail?: string): RoadmapItem => ({ title, detail, status: "shipped" });
const plan = (title: string, detail?: string): RoadmapItem => ({ title, detail, status: "planned" });

export const ROADMAP: RoadmapProject[] = [
  {
    id: "cipherManager",
    name: "cipherManager",
    tagline: "Personal AI workspace for missions, knowledge, and agent work",
    phases: [
      {
        name: "Phase 32: Journal chapters",
        note: "Cartridge Journal across all eight places",
        items: [
          s("Patchrook", "Check GitHub review activity and AI calls on the desktop. Open the dashboard to inspect a review or manage the watcher."),
          s("Dark mode", "Switch between ivory and dark pages in the desktop header, in More on a phone or in General settings. Each device remembers its own choice."),
          s("Chapter navigation", "Illustrated tabs group related pages. Page actions sit beside the title, and More opens the full index on a phone."),
          s("Workspace pages", "The calendar, project map, sessions, notes and settings share the journal’s paper and bookmarks."),
          s("Visual summaries", "Cartridges show project activity and highlight scores. The calendar timeline, goal steps and usage charts keep their own scales."),
        ],
      },
      {
        name: "Phase 31: Cartridge Journal",
        note: "Today on desktop and phone",
        items: [
          s("Project shelf", "Choose a cartridge to see your last session. Each label counts sessions from the last seven days."),
          s("Project journal", "See where you stopped, open the source and check off mission steps. Start a draft checklist when the project has no open mission."),
          s("Reading view", "Fold the shelf into tabs. With focus in the journal, press R to switch views or the arrow keys to change projects."),
          s("Compact navigation", "The eight places and Ask Cipher share the desktop header."),
        ],
      },
      {
        name: "Phase 30: Night city",
        note: "Every page, on desktop and phone",
        items: [
          s("Projects as buildings", "The map shows your projects as a street at night. One lit window is one session in the last 7 days."),
          s("The day as a train line", "Meetings are platforms and the train is now."),
          s("Eight places", "Every page has its place on one row of signs. The pages of a place stand side by side below it."),
          s("One field for everything", "Press Ctrl+K to ask Cipher or to jump to a page, a project or a file."),
          s("A tower for every day", "Usage shows the tokens of the last 28 days as a street and the weeks as a skyline."),
        ],
      },
      {
        name: "Phase 29: Night chart",
        note: "Every page, dialog and small window",
        items: [
          s("One look everywhere", "All pages share one set of colors, sizes and parts."),
          s("Your day on one page", "Today shows your meetings, the work you left off and your token use."),
          s("Project map as a chart", "Projects are islands, the links between them are routes, and the timeline runs along the top."),
        ],
      },
      {
        name: "Phase 28: Terminal reliability",
        note: "Agents, Terminal input, Mobile drafts",
        items: [
          s("Delivery warnings", "See when a line or keystroke may have been lost. Cipher pauses input and discards later queued keys."),
          s("Draft recovery", "Keep a line until the terminal accepts it. Switch between sessions without mixing their drafts."),
          s("Send again yourself", "Check the terminal, then send the edited line again or resume typing without sending anything."),
        ],
      },
      {
        name: "Phase 27: Keyboard navigation",
        note: "Command palette, Finder, Sidebar",
        items: [
          s("Stable selection", "Press Ctrl+K to search. Keep the highlighted command as projects, apps and files load."),
          s("Screen shortcuts", "Find screens by name or familiar terms like notes, terminal and blockers. Jump straight to Ask about my work on desktop."),
          s("Keyboard controls", "Use arrows, Home and End to move. Enter opens the selection and Escape returns focus to where you started."),
        ],
      },
      {
        name: "Phase 26: Source health",
        note: "Finder, Recall history, Search, Connection status",
        items: [
          s("Partial results", "Read matches as they arrive. See which sources are still searching, missing or unavailable."),
          s("Try one source again", "Ask one failed source again, or all of them, and keep the results you already have."),
          s("Connection recovery", "Distinguish a live server from a saved snapshot, a preview, a dropped connection or a pairing request."),
        ],
      },
      {
        name: "Phase 25: Connected search",
        note: "Search, Finder, Recall history, Knowledge",
        items: [
          s("Jump to the message", "Open a transcript result at the matching message when it has a saved anchor."),
          s("Read notes in Cipher", "Open notes from Finder, Recall or meeting prep. Open in Obsidian remains available."),
          s("Backlinks", "See which notes link to the current one, inspect an excerpt and follow the link without losing your place."),
        ],
      },
      {
        name: "Phase 24: Meeting follow-through",
        note: "Calendar & tasks, Meeting notes and My list",
        items: [
          s("Linked actions", "Add a meeting action to My list and open the original note from the task."),
          s("Remembered completion", "Keep progress through reordered summaries and cleared tasks. Match a reworded action to an existing task."),
          s("Outstanding follow-ups", "Open an event's prep brief to review earlier commitments, add a task or mark it done."),
        ],
      },
      {
        name: "Phase 23: Ask Cipher about my work",
        note: "desktop, Ask Cipher",
        items: [
          s("Private work brief", "Ask about current projects, stopping points, blockers and next steps in one place."),
          s("Project questions", "Name a project or choose it from the list to narrow the answer."),
          s("Linked evidence", "Inspect dated excerpts and open the related session, mission or calendar when available."),
          s("Local answers", "Search available work history and saved memories without sending a question to a chat provider."),
        ],
      },
      {
        name: "Phase 22: Autonomous workspace",
        note: "desktop, Goals & approvals",
        items: [
          s("Prepare work while away", "Schedule private project handoffs and meeting briefs while Cipher is running."),
          s("Automation suggestions", "Review patterns in recent work and set limits before enabling a suggested draft schedule."),
          s("Coordinate agents", "Assign ordered stages to Claude, Codex or Gemini and select what to pass to the next stage."),
          s("Long-term goals", "Track accepted results, due dates and remaining stages across sessions."),
          s("Launch approvals", "Review the prompt, agent and working folder before each stage. Accept the result to unlock the next one."),
        ],
      },
      {
        name: "Phase 21: Persistent AI memory",
        note: "desktop, Project memory",
        items: [
          s("Preferences and habits", "Review explicit preferences and repeated work patterns before saving them to a project or globally."),
          s("Architectural and creative decisions", "Remember technical choices and creative direction with their original evidence."),
          s("Memory review", "Check possible conflicts and older knowledge, then replace or forget entries."),
          s("Evolving project summaries", "See current goals, results, blockers and next steps alongside confirmed memories."),
          s("Approved agent context", "Preview selected memories and copy a reviewed handoff for Claude, Codex or Antigravity."),
        ],
      },
      {
        name: "Phase 20: Proactive intelligence",
        note: "desktop, Today",
        items: [
          s("Daily priorities", "See pinned work, approaching meetings, deadlines and next steps ranked for today."),
          s("Stalled work", "Revisit unfinished steps or blockers after three days without recorded activity."),
          s("Recurring problems", "Compare similar failure reports across projects and inspect the original evidence."),
          s("Past solutions", "Find earlier fixes you confirmed for similar problems, with the saved rationale."),
          s("Dependency updates", "Recheck a blocker when work finishes in a project you marked as a dependency."),
        ],
      },
      {
        name: "Phase 19: Living knowledge graph",
        note: "desktop",
        items: [
          s("Linked work", "Explore tasks, files, conversations, decisions and people from enabled sources on the project map."),
          s("Project clusters", "Group projects by saved relationships, similar work, shared resources and dependencies."),
          s("Shared resources and dependencies", "Follow shared work, review possible dependencies and save directional links."),
          s("Work timeline", "Scrub through retained observations and return to the live workspace."),
          s("Local matching feedback", "Saved and hidden connections adjust the ranking of similar AI matches on this PC."),
        ],
      },
      {
        name: "Resume work on desktop",
        note: "opt-in",
        items: [
          s("Private checkpoints", "Remember recent sessions, linked missions, selected folders and Git changes locally. Pause, exclude or forget activity."),
          s("Project map", "Explore handoffs, save private links and see related work with optional local AI matching. Review the excerpts behind a match or hide it."),
          s("Creative projects and notes", "Link Blender, Premiere Pro or After Effects files and dated Markdown notes to a local project, even without Git."),
          s("Chrome domains", "Connect the optional extension and local host to recognize approved HTTPS domains. Private tabs are skipped."),
          s("Optional window analysis", "Enable each creative app separately. Local screenshot analysis saves only short hints and discards images and recognized text."),
          s("Resume work", "Review the last outcome, evidence and next step on Today or a project. Pin or correct a suggestion and see competing Deck commitments."),
          s("Ask privately", "Search decisions, preferences, reusable solutions and linked notes offline. Review excerpts before optional local highlights."),
          s("Reviewed handoffs", "Prepare a private handoff or approve one copy for a chat draft, mission, shared brief or memory inbox."),
          s("While you were away", "Grant a daily handoff or linked meeting brief while Cipher runs on desktop. Review drafts and missed work privately on Today."),
        ],
      },
      {
        name: "Mission workspace",
        note: "implemented",
        items: [
          s("Mission control", "Responsive overview, persistent objectives, editable plans, source previews, and result review."),
          s("Shared project briefs", "Versioned project context, isolated mission conversations, and immutable context snapshots per run."),
          s("Multi-provider tools", "Native Anthropic, OpenAI, Gemini and compatible function calling through one permission-aware tool registry."),
          s("Recoverable execution", "Durable launch receipts, duplicate-request protection, restored jobs, and truthful interrupted/uncertain states."),
          s("Quiet attention", "Source-derived review/blocked items and persistent dismissal; automation forecasts reuse existing schedules."),
          s("One look everywhere", "Every page, dialog and small window drawn as a sea chart at night, on the desktop and on the phone."),
          s("Protected workspace recovery", "Failed mission hydration blocks writes until retry; snapshots cannot launch or cancel live jobs."),
        ],
      },
      {
        name: "Windows beta preparation",
        note: "release candidate",
        items: [
          s("Portable setup", "Publishing and companion endpoints require your own configuration."),
          s("Bundled local server", "Explicit start, status and authenticated stop with active-work protection."),
          s("Persistence and execution safety", "Awaited hydration, atomic writes, retryable secret migration and backend Acting-mode checks."),
          s("Public source preparation", "MIT license, clean source export, secret scans and draft-only Windows release workflow."),
          plan("Release validation", "Complete clean Windows installation, upgrade, desktop UI and optional integration checks before publication."),
        ],
      },
      {
        name: "Foundation",
        note: "shipped",
        items: [
          s("CipherCore neon UI", "Imported design system: fonts, tokens, glows, shell."),
          s("Usage analytics", "Tokens, models, projects, and cost reference from ~/.claude."),
          s("Usage core", "Data-driven particle sphere: density by activity, hubs = projects."),
          s("Activity map", "Calendar heatmap of daily usage."),
          s("Transcript browser + search", "Browse sessions and full-text search history."),
          s("Disk cleanup", "Find and archive/delete heavy sessions."),
          s("Web server + snapshot", "Run in a browser locally or share a static snapshot."),
        ],
      },
      {
        name: "Phase 1: Command & glance",
        note: "shipped",
        items: [
          s("Command palette (⌘K)", "Jump to any project/screen and run actions."),
          s("Live token tracker", "Rolling last-5h / 24h tokens and messages."),
          s("File link-out", "Reveal a transcript's .jsonl in the OS file manager."),
        ],
      },
      {
        name: "Phase 2: Knowledge surfaced",
        note: "shipped",
        items: [
          s("Documents trail", "Plans, per-project memory, and AI summaries with a reader."),
          s("Directives", "Pick up where you left off + optional AI suggest-focus."),
          s("Insights feed", "Peak day, concentration, dormant projects, cache reuse."),
        ],
      },
      {
        name: "Phase 3: Assistant touches",
        note: "shipped",
        items: [
          s("Ask your history (RAG)", "Retrieval over transcripts → cited answers."),
          s("Read-aloud", "Web Speech + ElevenLabs TTS across summaries, Ask, rundown."),
          s("Desktop notifications", "Alert when a background AI task finishes."),
          s("The rundown", "Spoken briefing from recent activity + insights."),
        ],
      },
      {
        name: "Phase 4: Agentic OS",
        note: "shipped",
        items: [
          s("Skills registry", "Reads ~/.claude/skills; one-click cards grouped by domain."),
          s("Execution engine", "Headless claude -p runner with streamed output."),
          s("Acting-mode gate", "Off by default; confirm prompt + working dir before running."),
          s("Job cancel", "Stop a running job; process reaped and marked canceled."),
          s("Audit log", "Every run persisted to ~/.claude/cipher-jobs/audit.jsonl."),
          s("Roadmap tab", "This view, a unified roadmap across the Cipher suite."),
          s("Quick-action launcher", "Resume in Claude Code from a project's page (terminal at its folder)."),
          s("Skill-creator flow", "Describe a skill; a headless run writes the SKILL.md for you."),
          s("Skill editor", "Edit SKILL.md in-app (incl. per-skill model); writes confined to ~/.claude/skills."),
          s("Morning briefs", "Deck snapshot feeds the brief; briefs listed on Documents with read-aloud."),
          s("Free-prompt runner", "Run any ad-hoc prompt with a working dir, not just a skill."),
          s("Automations scheduler", "Once-a-day scheduled prompts/skills while the app is open."),
          s("Memory / vault browser", "Read-only markdown vault on the Documents page; skill runs write reports."),
          s("Voice input", "Mic on Ask: ElevenLabs Scribe or OpenAI Whisper via your existing keys."),
          s("System tray + autostart", "Close hides to tray; reminders/automations keep running. Launch-at-login toggle."),
        ],
      },
      {
        name: "Phase 5: Memory layer",
        note: "shipped",
        items: [
          s("Vault write command", "write_vault_file, confined to the vault dir (no escapes, .md only)."),
          s("Vault structure contract", "The vault's CLAUDE.md: existing folders documented, output/<kind>/ for generated reports."),
          s("Skills file into the vault", "Morning brief writes to output/briefs/; Documents merges vault + legacy briefs."),
          s("Obsidian deep links", "Open any vault doc in Obsidian (obsidian://) from Documents."),
        ],
      },
      {
        name: "Phase 6: The router (Jarvis)",
        note: "shipped",
        items: [
          s("Assistant input", "Global floating panel: text + mic; voice queries speak their answers."),
          s("Regex fast-path", "Rundown/brief/deck queries answered deterministically: no AI, no cost."),
          s("Model router", "One provider call classifies: run a skill (acting-gated, skill's model) or answer directly."),
          s("Read-before-generate", "Fresh brief → read it; missing → morning-brief job starts, finish toast closes the loop."),
        ],
      },
      {
        name: "Phase 7: Cards & optimization",
        note: "shipped",
        items: [
          s("Result cards", "Finished jobs pop a dismissible card: output tail + Obsidian links to vault files the run wrote."),
          s("Skill analytics", "Per-skill runs, avg duration, and failures from audit.jsonl on each card."),
          s("Improve this skill", "SKILL.md + recent run outputs → provider; proposed rewrite lands in the editor for review."),
        ],
      },
      {
        name: "Phase 8: Architecture builder",
        note: "shipped",
        items: [
          s("OS architect flow", "Brain-dump (talk or type) → proposed domain/skill checklist → one headless run writes every SKILL.md."),
          s("Automation suggestions", "Proposed daily tasks land in Automations disabled, with time and model, to opt in."),
        ],
      },
      {
        name: "Phase 9: Automations grow up",
        note: "shipped",
        items: [
          s("Day-of-week scheduling", "Per-automation day picker (weekday-only briefs and the like)."),
          s("Closed-app automations", "Task Scheduler pipes the prompt into headless claude via a hidden launcher; app creates/toggles/deletes the tasks."),
          s("Automations land", "Claude runs get --add-dir to the vault; harvest proposals come back as a cipher-proposals block the app files into the Memory Inbox; failed launches back off, then park for the day, and each row shows its last outcome."),
        ],
      },
      {
        name: "Phase 10: Go mobile",
        note: "the web server becomes the phone app",
        items: [
          s("Serve access token", "Non-loopback binds require a token (?token= grants a cookie); localhost stays open."),
          s("Remote access card", "Serve health and internet check, Tailscale URL, phone-pairing QR, APK link."),
          s("Meeting notes on the phone", "Read-only vault over serve: summaries, tasks-for-me, and rescue rows from the couch."),
          s("PWA install", "Manifest, icons, and a service worker so add-to-home-screen makes it a fullscreen app."),
          s("Android app", "Installable WebView APK (mobile/android) that points at the PC's server: real app, own icon."),
          s("Responsive pass", "Mobile nav drawer; Assistant/Jobs fit a phone; Tailscale HTTPS reaches it anywhere."),
          s("Quick scripts", "Drop .bat/.ps1 into cipher-manager/scripts; one tap on the Deck runs them on the PC. Your own named scripts."),
          s("Phone push (ntfy)", "Finished jobs/automations ping the phone: briefs and harvests land while you're away."),
          s("Home-screen widgets", "Next-up countdown that ticks offline, plus a paged brief with deep links and a gated skill button. Pairs as a G2 client."),
          s("Server relay", "Phone reaches the PC with no VPN app: a reverse SSH tunnel to your own server, HTTPS in front, token on every request."),
        ],
      },
      {
        name: "Phase 12: Meeting recorder",
        note: "replaces the Obsidian Whisper plugin",
        items: [
          s("Record mic + system audio", "WASAPI loopback captures Teams/Zoom natively, no virtual cables."),
          s("Transcribe → vault note", "Chunk-safe STT (Scribe/Whisper), AI summary + action items, git-synced to output/meetings/."),
          s("Auto-record meetings", "Opt-in: starts with the calendar event, silence-aware stop for overruns."),
          s("Speaker diarization", "Two-track: your mic is always “Me”; remote voices get Speaker N + who-is-who renaming."),
          s("Local WhisperX (GPU)", "Point at a local ASR container; docker auto-starts per transcription and stops after."),
          s("Import audio", "Native file picker (or the event modal) runs any recording through the same pipeline."),
          s("Meeting notes on the Deck", "Summaries inline with read-aloud, AI redo buttons, and your action items → to-dos."),
          s("Never lose a recording", "Record boots Docker Desktop itself and pre-warms the container; unprocessed recordings resurface on the Deck with one-click rescue."),
          s("Meeting screen capture", "Record a chosen window during meetings; Ollama describes slides/screenshares and the notes land inline in the transcript. Plus a Dashboard herdr launcher."),
          s("Video speaker ID", "Teams active-speaker tiles name the diarized voices: sampled every 30s, majority-voted, AI text guess as fallback."),
        ],
      },
      {
        name: "Phase 13: Clip pipeline",
        note: "clip and download tools folded in",
        items: [
          s("CLIP IT", "Create a real Twitch clip of the live stream with a label + note; log with reel export."),
          s("!clip chat command", "IRC-over-WebSocket listener answers broadcaster/mods with the clip URL."),
          s("Latest VODs picker", "Fill the sizzle source from your recent VODs: stream → highlights in one page."),
          s("Visual highlight AI", "Make clips scans the whole VOD with local Qwen3-VL (Ollama): scores, reasons, and boundaries; loudness stays as tie-breaker."),
          s("Clip editor", "Facecam vertical layout (drag the cam/game boxes), burned animated captions (WhisperX/Whisper, 3 presets), and a visual timeline trim with source preview."),
          s("Cloud AI scoring", "Highlights and meeting vision can run on Gemini/GPT/Claude APIs: model picker, keys from Settings, pennies per VOD on Gemini Flash."),
          s("Cloud snapshot", "Hourly + on-quit read-only cache at your configured SSH destination: age badge, ntfy failure alert"),
          s("Cloud connector", "Lets a cloud assistant read your notes and the latest snapshot, read-only, after you sign in."),
        ],
      },
      {
        name: "Phase 14: Smarter brain",
        note: "recall spans everything you know",
        items: [
          s("Vault-aware recall", "Ask searches meeting notes, briefs, and your notes beside the transcripts, cited together."),
          s("Semantic recall", "Local embeddings (Ollama on the GPU) rank vault chunks by meaning; vectors cached on disk."),
          s("People pages", "output/people/<name>.md per person: action items + meetings, rebuilt after every note; 1:1 button on events."),
          s("Memory-harvest skill", "A nightly automation distils sessions + meetings into durable, deduped notes."),
          s("Weekly review", "A Friday automation: the week's meetings, memory, and open items → review note."),
          s("Embed transcripts too", "Semantic recall over session excerpts, not just the vault. Ask merges both."),
          s("Outcome-aware recall", "Session index embeds assistant conclusions; Ask cites the exact message."),
          s("Contract doctor", "Deterministic vault routing check: drift findings + preview-then-apply patch."),
          s("Memory inbox", "Harvest proposes; you approve. Provenance frontmatter, source links, diffs, dedupe."),
          s("Memory auto-lands", "With auto-promote on, new harvested notes are approved by the app when the run finishes. Redaction and provenance kept; rewrites still wait in the inbox."),
          s("Recall that degrades, not dies", "A dead or remote embeddings server falls back to keyword vault search with a notice; 3s connect timeout."),
          s("Your notes folder", "Recall, search and meeting prep read the whole notes folder, not just the app's own vault subfolder."),
          s("Save a note", "“Note that…” by chat, voice or phone files your words to output/notes/ where recall finds them."),
          s("Meeting prep briefs", "Event modal assembles open action items per person, last meeting's summary, related notes."),
          s("Actions → to-dos", "Your action items auto-flow into the Deck to-do list when a meeting note files (deduped)."),
        ],
      },
      {
        name: "Phase 16: Multi-tool cockpit",
        note: "Claude, Codex, and Antigravity in one place",
        items: [
          s("Read Codex history", "~/.codex sessions merge into projects, session viewer, usage stats, and search."),
          s("Codex conversation titles", "Projects, session details, and search use saved Codex names, including renamed conversations."),
          s("Project groups", "Group related folders in collapsible sections, move items between groups, and search by group name. Saved across desktop and web clients."),
          s("CipherMonitor", "Provider usage, cost estimates, history and current limits, with the native usage tray, desktop avatar, settings and alerts."),
          s("Codex semantic recall", "Codex digests join the embeddings index. Ask and voice recall span both tools."),
          s("Codex job engine", "Run headless jobs with codex exec; engine picker on skill runs and the free-prompt runner."),
          s("Gemini job engine", "Run headless jobs with gemini --yolo; third option in the engine picker."),
          s("Antigravity history", "Google Antigravity conversations (history.jsonl) merge into projects, search, and semantic recall."),
          s("Agent sessions", "Interactive PTY terminals hosted by serve: resume any past conversation, new project/chat in-app, phone attach."),
        ],
      },
      {
        name: "Phase 17: Desk tools",
        note: "the small things you'd otherwise alt-tab for",
        items: [
          s("Screenshots tab", "Region / window / full-screen capture, each copied to the clipboard and saved to a folder you pick; gallery with lightbox, re-copy, reveal, delete."),
          s("Capture hotkey", "Global Ctrl+Alt+S grabs a region even with the app in the tray."),
          s("Universal search", "⌘K also finds installed apps and local files (Windows Search index), and answers sums and unit conversions inline."),
          s("Universal search window", "Finder-style panel in its own window: scope bar, date filter, sortable Name/Kind/Where/Date/Size columns, keyboard nav. Spans sessions, vault notes, projects, docs, skills, local files, apps and screenshots."),
          s("Global search hotkey", "Ctrl+Alt+Space summons the search window from any application; results open in the main window or the OS."),
        ],
      },
      {
        name: "Phase 18: AI shell",
        note: "the assistant becomes the OS",
        items: [
          s("Home is the shell", "One conversation with ambient tiles (next up, jobs, due); the usage dashboard moved to Usage."),
          s("Tool-calling agent", "Anthropic tool use over the app's own functions: agenda, brief, to-dos, search, recall, notes, prep, jobs, navigation, recording, Home Assistant, web search."),
          s("Tiered approvals", "Reads run freely; small writes need Acting mode; scripts, skills, Claude jobs and door/lock commands ask Approve/Deny, by voice too."),
          s("One thread everywhere", "Ask Cipher, the Ctrl+K field, the wake word and the phone continue one conversation; finished jobs report back into it."),
        ],
      },
      {
        name: "Phase 15: Voice assistant",
        note: "say “Cipher” and it does things",
        items: [
          s("Wake word (Porcupine)", "Always-listening ear in Rust; custom “Cipher” keyword, pauses during meeting recordings."),
          s("Intent router", "Instant app actions (record, scripts, to-dos, agenda) → Home Assistant conversation → Claude job fallback."),
          s("Spoken replies", "TTS + toast for every answer; status pill shows listening/awake/thinking."),
          s("Speak job results", "Voice-started Claude jobs read their result aloud on completion (concise-answer prompt)."),
          s("Voice follow-ups", "After an HA reply the mic re-arms: “and the kitchen too” works; silent windows cancel quietly."),
          s("Ask my history by voice", "“Cipher, how did we fix X?” Semantic recall over vault + sessions, answered aloud."),
          s("Vault curator", "Sunday librarian pass flags stale/duplicate/contradictory notes; all automations now push to the phone."),
        ],
      },
      {
        name: "Phase 11: Cloud sync",
        note: "shared settings and vault backup",
        items: [
          s("Shared config store", "Settings/automations/todos mirrored to ~/.claude/cipher-manager; web clients inherit the desktop config."),
          s("Vault git sync", "Commit/pull/push the vault's GitHub backup: automatic after skill runs write reports, manual from Documents."),
        ],
      },
      {
        name: "Cipher suite, folded in",
        note: "one app for everything",
        items: [
          s("Deck (CipherDeck)", "Calendar + tasks dashboard ported in: ICS feeds, Asana, live up-next, agenda, week ahead."),
          s("Highlights (cipherSizzle)", "Auto-cut the loudest VOD moments; native Rust port, jobs-engine pipeline."),
          s("Highlights workspace", "Clip grid with excitement sort + tier tags, Adjust start & end re-cut, and a compilation builder."),
          s("Even G2 glasses HUD (v1)", "even-g2/ Even Hub plugin + /api/g2 facade: paired read-only HUD (NOW/BRIEF/DECK/PROJECTS/STATUS), 6-digit pairing approved in Settings, sha256 scoped tokens. Hardware checks pending."),
          s("Schedule maker + creator card", "Stream schedule tool and Twitch/YouTube stats on the dashboard."),
          s("Meeting recorder (Whisper plugin)", "The Obsidian plugin's job, in-app with system audio. See Phase 12."),
          s("Clip pipeline", "Live clips + chat command + VOD picker. See Phase 13."),
          s("Home Assistant card", "Deck card: light/switch toggles, scene buttons, sensor glances, on PC + phone; entities picked in Settings."),
          s("Echo announcements", "Meeting heads-up, a named morning rundown and an end-of-day recap spoken on an Echo through Home Assistant, gated by an HA script, muted while Twitch is live."),
          s("Scribe (CipherScribe)", "System-wide spelling, grammar and style: remembered dictionary/rule ignores and per-app levels, quiet indicator, rewrite preview with Apply/Copy/Cancel, guarded Undo, automatic recheck after corrections, movable remembered indicator, 15-minute hide, Fix all and Ctrl+Alt+G/R."),
          plan("More folded in", "Next candidate: a content calendar. See ROADMAP.md."),
        ],
      },
    ],
  },
  {
    id: "cipherDeck",
    name: "CipherDeck",
    tagline: "Native calendar + tasks dashboard (Rust / egui)",
    phases: [
      {
        name: "Dashboard",
        note: "shipped",
        items: [
          s("Native Rust app", "Single self-contained executable built with egui/eframe."),
          s("Live clock + up-next hero", "Countdown to the next event front and center."),
          s("Today's agenda", "The day's meetings at a glance."),
          s("Tasks grouped", "Overdue / Today / Upcoming buckets."),
          s("Stats + week ahead", "At-a-glance counts and the coming week."),
        ],
      },
      {
        name: "Integrations",
        note: "shipped",
        items: [
          s("Calendar feeds (ICS)", "Outlook/Google .ics with TZID handling."),
          s("Asana tasks", "My Tasks or a project, paginated, incl. overdue."),
          s("Recurring events", "RRULE expansion (BYDAY, COUNT, UNTIL, EXDATE)."),
          s("Sample-data fallback", "Runs out of the box; falls back if a feed is down."),
          s("Offline cache", "Last live data shown instantly on launch."),
        ],
      },
      {
        name: "Desktop polish",
        note: "shipped",
        items: [
          s("Meeting notifications", "Desktop toast + taskbar flash + in-app banner."),
          s("Actionable", "Join-call button and click-through to Asana."),
          s("System tray", "Show / Refresh / Quit; close hides to tray."),
          s("Launch-at-login + start-minimized", "Windows autostart options."),
          s("In-app Settings", "Edit everything without touching config.toml."),
        ],
      },
      {
        name: "Planned",
        note: "seeded, edit in src/lib/roadmap.ts",
        items: [
          plan("More task sources", "Todoist / Google Tasks alongside Asana."),
          plan("Cross-platform autostart", "Launch-at-login on macOS and Linux."),
          plan("Custom themes", "Beyond dark and light: accent presets and layouts."),
          plan("Focus / agenda widgets", "Compact always-on-top or tray-popover view."),
        ],
      },
    ],
  },
];

export const STATUS_LABEL: Record<RoadmapStatus, string> = { shipped: "Shipped", "in-progress": "In progress", planned: "Planned" };

export function countByStatus(projects: RoadmapProject[]): Record<RoadmapStatus, number> {
  const out: Record<RoadmapStatus, number> = { shipped: 0, "in-progress": 0, planned: 0 };
  for (const p of projects) {
    for (const ph of p.phases) {
      for (const it of ph.items) out[it.status]++;
    }
  }
  return out;
}
