# DESIGN.md - cipherManager

The rules for how this app looks. If the code and this file disagree, this file wins.

## Context

- Artifact: a desktop app (Tauri) that is also served to a browser and a phone. 24 pages, open all day, one user. Three of them (Map, Goals & approvals, Ask about my work) are only in the desktop app, because they read the private history on that computer.
- Main job: see where the day stands, then act on it.
- Adjectives: nocturnal, alive, exact, unmistakably the owner's.
- Essence: their own city at night.
- Mode: dark only. Density: roomy on the city pages, balanced on the pages you work in, denser in tables.
- Must keep: every existing feature and address, keyboard access, reduced motion, no new packages.
- Must avoid: anything that looks AI-made. Every drawing is made in code, in one hand, from the owner's own numbers.

## Aesthetic

- Direction: Night city.
- Defining trait: the picture is the data. A project is a **building**, taller with every session it ever had. A session of the last seven days is one **lit window**. What waits for the user is a **pink square with a number**. The day is a **train line**: a platform is a meeting, the train's nose is now.
- Signature move: the city shrinks to one line of track. On the pages you work in, and once you scroll past the city, only the track with the train stays, and the eight signs hang from it.
- Cyan means light: lit windows, now, the place you are in, and the one main button. Nothing else is cyan.

## Typography

| Face | Used for | Token |
|---|---|---|
| Geist, 400 to 700 | everything you read | `font-body`, `font-display` |
| JetBrains Mono, 400 to 800 | code, commands, terminals, the exact input of something you approve, and the tall sign | `font-mono` |

Both are under the SIL Open Font License and ship inside the app. Fallbacks: Segoe UI, Cascadia Code. There are no italics: the face has none, and a slanted copy of it looks broken.

| Size | Use | Class |
|---|---|---|
| 14/20 | second lines, figures, column heads, boards | `text-xs` |
| 15/21 | second text, buttons, tables | `text-sm` |
| 16/22 | what you read | `text-base` |
| 18/24, semibold | names of groups | `text-lg`, `h2` |
| 22/28 | the clock, column heads of Calendar & tasks, titles of dialogs | `text-h` |
| 26/34 | pages of a place, titles | `text-xl` |

- Bigger sizes exist only on the city pages and in questions: 28 to 34 for the next step, 46 for a chosen project, up to 68 for the headline of the day. Three drawings have their own figures: the total on Usage (112) with its headings (30), and the storey numbers of a goal (45, 50 for the one that is next).
- From 22px up the letters stand closer: -0.015em at 22, -0.02em at 26, -0.035em at 46 and 68.
- No hand-written sizes (`text-[11px]`) and nothing under 14px.
- Weights: 400 text, 500 controls and names of things, 600 headings and what is current.
- Figures that stand under each other are tabular (`num`). In a sentence they are not.
- Sentence case everywhere. No spaced capitals.

## Colour

| Role | Token | Hex |
|---|---|---|
| Night: the page, fields, terminals | `bg` | `#0a0a0f` |
| Wall: signs, plates, dialogs, menus, whatever floats | `surface-1` | `#0e0f18` |
| Hover | `surface-2`, `surface-3` | `#171925` |
| Glass: what is chosen | `surface-4` | `#07171b` |
| Hairline between groups and rows | `outline` | `#232a36` |
| Edge of a control | `outline-2` | `#5b6e85` |
| Edge of a quiet sign | `edge` | `#3b4a5c` |
| Steel: hangers, rails, struts | `steel` | `#2f3947` |
| Text | `text` | `#ececf4` |
| Second text | `muted` | `#a9b4c4` |
| Third text: hints, past things, tabs that are not open | `faint` | `#8390a3` |
| Light | `cyan` | `#00f5ff` |
| Text on light | `on-cyan` | `#0a0a0f` |
| Light of projects that are not the chosen one | `away` | `#04a2aa` |
| Needs you: the square mark, and nothing else | `pink` | `#ff0055` |
| Failed, overdue, delete (text and outlines) | `error` | `#ff6b98` |
| Blocked, close to a limit | `warn` | `#e8d27a` |
| Done, ready | `good` | `#5be3c0` |

- Text, muted and faint are at least 5:1 on night, wall, hover and glass. Control edges are at least 3:1.
- Colour never stands alone: failed, blocked and done always have a mark and a word.
- Provider marks keep their own colour on a small icon only: Twitch, YouTube, Codex, Google.
- The city has a few more colours of its own (faces, blocks, viaduct, train). They live in `src/city.css` and are used nowhere else.

## Spacing, corners, light

- Base unit 4px. Tight inside a group (4 to 10), wide between groups (32 to 48). Page margins 48px, 24px under 1180px, 20px on a phone.
- Corners: signs, buttons, fields, plates and dialogs have the corner of the house plates in the city: upper left and lower right cut at 45 degrees, 7px on small buttons, 8 on buttons and fields, 10 on signs, 16 on large plates and dialogs. Browsers that can't cut round the same two corners. Everything else is square.
- Light: only lit windows and the tall sign have a halo, drawn as two flat lines around them. No shadows, no blur, no gradients.
- Things that float are solid wall with an edge over a flat dimmed page.
- A box means something: a sign, a field, a meeting on the track, a chosen thing, something to approve, a live surface. Lists and groups have none. Never a box inside a box.

## Layout

- **Head**, one row of words: the app's name, the field "Ask Cipher or jump to anything" (Ctrl+K), the clock, what is on now in cyan, what comes next. At the right only what is true at the moment: a lost connection, a recording, voice, the private history, running jobs, Acting mode. Below it the day as a thin track.
- **Signs**: eight places hang from the track, the same on every page: Today, Calendar & tasks, Agents, Goals, Projects, Notes, Create, System. The place you are in is lit. Projects carries the pink number of what waits in its buildings.
- **Pages of a place** stand below the signs in 26px, the open one in full white; it is the page's title. The page's own buttons stand at the right end of that row. A page below a page (a session, a mission, one project) has the way back and its own title there instead.
- **City pages**: Today, Calendar & tasks and the Map. The city fills the top, 544px high in a window of 900 and lower in a lower one, down to 60 percent. Its street runs into the page, the signs hang below it. When you scroll, the city moves away; the moment its track reaches the top it becomes the thin track of the head, train and platforms in the same places, and the signs stop below it.
- **Work pages**: head, signs, title row, then the content from 210px down. The content scrolls, the frame stays.
- Columns instead of boxes: two to four, separated by space or one dark line.
- Running text of three lines or more is at most `60ch` wide.
- A path that doesn't fit is shortened in the middle, so its last folder stays whole.
- **Phone** (under 820px): five signs at the bottom, Today, Calendar, Agents, Projects, More. "More" lists every other page, the source of the data and Refresh data. On top one row: the time, what is on now, Cipher. Today shows the two or three buildings that matter most.

## Parts and their states

| Part | Rest | Hover | Pressed or chosen | Unavailable |
|---|---|---|---|---|
| Main button (one per view) | cyan fill, night text, 44px tall as the lead of a page, 36 in a row of buttons | lighter cyan | same as hover | hairline edge, muted text, no fill |
| Button | `outline-2` edge, 36px (32 small, 44 on touch) | hover fill, lighter edge | glass fill, cyan edge | hairline edge, muted text |
| Text link | white with a thin `outline-2` line under it | the line turns cyan | | muted, no line |
| Delete | rose text and edge, says what goes | hover fill | | as Button |
| Choice of a few | words side by side; two beside buttons (Day, Week) are small buttons | text colour | cyan word with a 2px cyan line under it; as a button cyan edge, glass, cyan word | faint |
| Switch | a dark window with two panes | lighter frame | lit window | hairline frame |
| Field | night, `outline-2` edge, label above | lighter edge | one 2px cyan ring | hairline edge, muted text |
| Row | hairline above it, no box | hover fill | glass with a cyan edge | muted, still readable |
| Sign | wall, quiet edge | lighter edge | glass, cyan edge, cyan word | |

- Focus: one 2px cyan ring, 2px outside the control, in the control's own shape. Packed controls draw it inside. Never two rings.
- Status: a mark, then the word. Mint disc with a tick, rose triangle with a bar, yellow ring with a dash. "Done" and "planned" need no mark.
- Needs you: the pink square with the number, next to the name of what it counts, never without a word nearby.
- Tables: text left, numbers right, tabular, heads in 14px muted. Hairlines between rows.
- Dialog: wall, `outline-2` edge, 16px cut, title in 22px, close cross, middle part scrolls, buttons bottom right with the main one last, never taller than the window. The page behind dims flat. Once something is typed or changed, Escape, the cross and a click beside it ask "Discard your changes?", or the text is still there next time. Keep editing goes back to where you were.
- Loading: the frame stays, one line says what is loading. Empty: one plain sentence and the one button that fills it. Error: rose mark, what happened and why, Try again, in the place where it happened.
- Evidence: behind a text link that says how many ("Evidence (3)"). Each piece names its source and its time, then its own words, set in by one thin line like a quotation. What is out of date or in conflict says so with the yellow mark, never only by colour.
- Approval: before something leaves this computer or an agent starts, the exact text or command stands in a night field in mono, what will happen is said in one sentence, and the main button names it ("Approve and start Claude").

## Drawings

- **Building**: made from the project's name, always the same way, so a project keeps its face. Height follows the sessions in all, compressed but in order; width follows them loosely. One lit window is one session of the last seven days, never more, never fewer. Dark windows are only architecture. Small houses stand at the left under the words, towers at the right.
- **Quiet projects** (no session in seven days) stand dark and flat behind the street, one block each. They have no boards; the list and the field find them.
- **Boards** carry a project's name. With up to ten projects all have one, with more only those where something needs the user. A board never covers a lit window, another board, the sign or words; where there is no room only its pink number stands on the roof. Pointing at a building shows its board.
- **Crane**: a job is running in that project.
- **Tall sign**: the time to the next meeting, minutes up to 99, hours and minutes from there on. No sign when nothing follows today.
- **Track**: 8 AM to 6 PM, stretched to whole hours that include every meeting and now. Pylons are full hours, platforms are booked time: past ones dark, the current one cyan, later ones pale.
- **Calendar**: meetings hang from the track as plates, as long as the meeting where that is enough for their words. The figures on the girder are the minutes left and the free time between two meetings.
- **Map**: the same street. Cables link projects, the pattern of a cable says what kind of link it is, cyan only that it belongs to the chosen project. The track shows the last days, its right end is now.
- **Goal**: a building under construction, one storey per stage, the first at the bottom. A storey is lit once its stage is accepted, the next one is bright and has the buttons, the rest is scaffold. A crane stands on a goal that is moving, a barrier in front of one that failed.
- **Usage**: one tower per day, one lit window for a round number of tokens that the page names. The weeks before are a skyline of narrow houses; pointing at one gives its week and its days.
- **Highlights**: the street is the stream. A clip is a house at its minute, as tall as its score, with the score on its board. Where boards would touch, the better clip keeps its board and the other shows it when you point at it.
- **Settings**: each part is a tower, each setting a floor, each switch a window. Lit is on.
- **Steps of a mission**: small windows in a row, lit is done, framed is current.
- A drawing never invents a value. If a figure would land on the wrong thing, the drawing gives way to the plain figures.
- Every drawing has the same facts as text for screen readers.

## Motion

- Colour changes on hover and press, 120 ms. The train moves with the clock, without an animation. Nothing else moves, except a spinner while something is loading.
- No entrance animation, no pulse, no blinking lights. Reduced motion switches the colour change off too.

## Icons

- lucide, 17px, 1.75 stroke. Only for a control without words, or next to a word that names a control.
- None on the signs, in front of headings, or on every row. No sparkle or wand for AI: say what the button does.

## Accessibility

- Text 4.5:1 or better, control outlines and chart marks 3:1 or better.
- Everything works by keyboard in the order you see it, focus is always visible, targets are at least 24px and 44px on touch.
- Nothing is hidden until hover on a touch screen. Colour is never the only sign.
- The focus never gets lost: signs and page names keep it when the page changes, a button that switches itself off while it works keeps it, what closes gives it back, and a button that goes away hands it to its group. F6 leads out of the agents' terminal, and from the search window's field to its filters.
- A press counts for what was under the pointer when it came: the second half of a double click never reaches a control that has moved there since, and a held Enter presses once.
- What is being typed or reviewed stays: nothing that arrives by itself closes a form, moves the focus, or pushes the row in use out of a shortened list.
- Known gaps, older than this look: a half typed correction still goes when another change to the private history is saved, an edited suggestion when a check of its source fails, and the private questions on Today when another project becomes the current one. Putting off or unpinning a handoff on Today, or removing the last clip, sends the focus back to the top; there is no skip link, the window title doesn't name the page, a finished job isn't announced, the recorder loses the focus from step to step, and jumping to another page with Ctrl+K leaves an open dialog without asking.

## Words

- Plain words. No slogans, no greeting headlines, no "AI-powered".
- Say each fact once. The mode, the token count and the date each have one home, and what stands under Needs you isn't listed again below it.
- One name per thing: Acting mode on or off, Jobs, Working folder, Show in folder, the local server, Workspace continuity for the feature, private history for what it keeps, handoff for a place where you left off. A source has a name (Claude, File saves), never its id. Shortcuts are written with plus signs (Ctrl+K).
- One time format (2:30 PM) and one date format (Dec 21, or Mon, Dec 21) everywhere. The days of the lit windows are "the last 7 days", because a week that starts on Monday is almost empty on a Monday.

## Changelog

- 2026-12-22: second look, Night city. Part one: the frame, Today, Calendar & tasks and Projects.
- 2026-12-23: part two: Agents, Goals, Notes, Create, System and the pages under them. The drawings of the first look (water, routes, sheets) and their colours are gone.
