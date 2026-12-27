# DESIGN.md - cipherManager

The rules for how this app looks. If the code and this file disagree, this file wins.

## Cartridge Journal

Today opens on a project shelf with up to six cartridges in order of recent activity. Each label shows the project's session count for the last seven days. Its illustration identifies the project, and its height reflects activity. Use the arrow keys within the journal to select a project. Reading view (R) folds the shelf into coloured index tabs.

The left page shows where work stopped and links to the source. Keep warnings visible when evidence is stale or conflicts. The right page holds the next step, the linked mission's checklist and references. Check marks update that mission. Saving a new checklist creates a draft. A saved phone copy stays read-only. Below 761px, switch between Journal and Next session on a single page.

## The workspace

Cipher runs as a Tauri desktop app, connects to a separate local server for phone access and can show a saved snapshot. Keep the same navigation names and addresses across these modes. Project map, Goals & approvals and Ask about my work depend on the private history on this PC. Keep their desktop gates intact.

The eight places share a compact navy header with Ask Cipher, the clock, calendar status and the existing connection and acting controls. A place with multiple pages has a shelf of illustrated cartridge tabs. The selected tab has a mint underline and an accessible current state. Keep its parent tab selected when opening a mission, project or transcript. Today already has its own project shelf and a link to Daily recaps. Calendar has a single page.

Use the shared `Page` for each work surface. Put the title next to the stitched bookmark, followed by any back link, summary and actions. A subtle paper texture, stacked edges and teal cover separate the page from the navy background. Keep cards within the paper reserved for material that needs its own boundary, such as the terminal or a selected project. Prefer rules between ordinary rows.

On screens narrower than 820px the top line keeps the time and the bottom bar holds Today, Calendar, Agents, Projects and More. More lists every available chapter. The secondary tab strip scrolls horizontally and follows the current page. Actions wrap below the title. Scroll long lists and reading panes independently when the screen is split. On small screens the attached terminal gets the available height and keeps a way back to Sessions.

## Type and colour

- Use Georgia for page titles, journal entries and major section headings, Geist for controls and body text, and JetBrains Mono for times, counts and code. The app includes local copies of Geist and JetBrains Mono.
- Light mode uses ivory paper `#faf7e9`, ink `#182f3a` and teal `#006d64`. Dark mode uses slate paper `#17283b`, warm ink `#f3f1e8` and mint `#72ead2`. Both keep the navy desk, project artwork, teal binding and shaded fold. Use semantic variables for text, fields, borders, warnings, focus and chart marks.
- Start in light mode. The desktop header, More on a phone and Settings → General change the same local preference. `src/lib/theme.ts` sets `data-theme` before React mounts and listens for changes in other windows. Keep the appearance independent of shared workspace data.
- Use `journal-paper` for a standalone reading surface and `journal-night` for dark charts and terminal output on paper. The calendar and project graphics carry their own labels. The schedule editor uses paper while the exported graphic retains its own palette.
- Shared tokens and controls live in `src/index.css`. The page and navigation rules live in `src/frame.css`, `src/journal-header.css` and `src/journal-workspace.css`. Today’s spread uses `src/journal.css`. Keep page-specific layout in the relevant section’s stylesheet.

## Illustrations and data

- Use the project artwork from `CartridgeArt` consistently on Today, in the project shelf and map, and in session views. Keep the artwork stable for a project even when its sort order changes. Chapter tabs and the mobile index use `ChapterLabel`. Artwork is decorative where the visible text already names the destination.
- Calendar places meetings on a time axis and gives overlapping events separate lanes. Keep exact times and actions in the written agenda. The project map keeps connections and filters alongside its cartridges.
- The session index links to actual transcript entries. Keep goal approvals in order and show the current mission step with a written count. In Usage the blocks measure tokens. In Highlights a cartridge's height reflects its score, and its marker on the time ruler identifies the clip's start. Keep clip options reachable by arrow keys and Enter.
- Make empty, loading, paused, private, stale and offline states explicit. Show actual data or a helpful empty state. Treat drafts, disabled actions and read-only copies consistently.

## Motion and icons

Keep interaction feedback short and respect reduced motion. Use Lucide for control icons, with a visible name or accessible label. Supply a written status wherever there is an indicator.

## Accessibility

- Text 4.5:1 or better, control outlines and chart marks 3:1 or better.
- Everything works by keyboard in the order you see it, focus is always visible, targets are at least 24px and 44px on touch.
- Nothing is hidden until hover on a touch screen. Colour is never the only sign.
- The focus never gets lost: navigation and page names keep it when the page changes, a button that switches itself off while it works keeps it, what closes gives it back, and a button that goes away hands it to its group. F6 leads out of the agents' terminal, and from the search window's field to its filters.
- A press counts for what was under the pointer when it came: the second half of a double click never reaches a control that has moved there since, and a held Enter presses once.
- What is being typed or reviewed stays: nothing that arrives by itself closes a form, moves the focus, or pushes the row in use out of a shortened list.
- An older focus audit recorded several gaps. A half-typed correction still goes when another change to the private history is saved, an edited suggestion when a check of its source fails, and the private questions on Today when another project becomes the current one. Putting off or unpinning a handoff on Today, or removing the last clip, sends the focus back to the top. There is no skip link, the window title doesn't name the page, a finished job isn't announced, the recorder loses the focus from step to step, and jumping to another page with Ctrl+K leaves an open dialog without asking.

## Words

- Plain words. No slogans, no greeting headlines, no "AI-powered".
- Say each fact once. The mode, the token count and the date each have one home, and what stands under Needs you isn't listed again below it.
- Use consistent names throughout. Acting mode on or off, Jobs, Working folder, Show in folder, the local server, Workspace continuity for the feature, private history for what it keeps, handoff for a place where you left off. A source has a name (Claude, File saves), never its id. Shortcuts are written with plus signs (Ctrl+K).
- One time format (2:30 PM) and one date format (Dec 21, or Mon, Dec 21) everywhere. Use “last 7 days” for the rolling count on the shelf.

## Changelog

- 2026-12-24 — Added dark mode to the journal, chapter pages, dialogs and companion windows.

- 2026-12-23 — Extended Cartridge Journal to all eight places, the project and mission details, search, Scribe and the phone index.
- 2026-12-23 — Introduced the project shelf, open journal and compact navigation on Today.
- 2026-12-22 — Night City followed Night Chart.
