# Windows installation and optional integrations

The Windows x64 NSIS installer includes the desktop app and its matching `serve.exe` local server. It does not install agent CLIs, model runtimes, media tools or integration credentials. WebView2 is required by Tauri; the installer handles its installation when needed. Internet access may be needed for that first installation.

Open Settings → Local server and choose **Start server** for interactive agent sessions or the local web app at `http://127.0.0.1:4600`. Starting is explicit and binds only to loopback. The app verifies the server identity and version; an unrelated process on port 4600 is reported rather than killed. Start/stop controls are desktop-only.

Closing or quitting the desktop UI leaves the server and its agent sessions running. Use **Stop server** explicitly after ending active agent sessions, jobs and recordings. The authenticated shutdown checks for active work and refuses to interrupt it. If a request is still finishing, retry after it completes. The server is a user process, not a Windows Service; rebooting Windows stops it. Existing custom login launchers are independent of this setting.

Before upgrading or uninstalling, finish active work and stop the server from Settings. Quit the desktop app from its tray menu, then run the installer or Windows uninstall. Never replace an in-use `serve.exe`; Windows may report it locked. After upgrading, start the new bundled server. A compatible older server is identified by version and can be stopped explicitly; an older server without the lifecycle protocol must be stopped using its original launcher. User data and credentials belong to the Windows account; back them up separately before changing machines. See testing-windows.md for the recorded Sandbox upgrade/uninstall checks and remaining manual checks.

| Optional feature | Install/configure only if used |
| --- | --- |
| Claude Code, Codex or Gemini sessions and jobs | Install the chosen CLI separately, sign in using its own setup, and make it available on PATH. For Claude Code you can also set the path under Settings → AI & agents while Acting mode is on. The app does not bundle CLI licenses or accounts. |
| Local web/phone access | The bundled server covers local use. Remote access requires a deliberate network bind and its access token. Tailscale is optional for private remote access; use the pairing controls rather than exposing the server publicly. |
| Clips, video/screen recording and media conversion | Install FFmpeg, and yt-dlp for videos from a Twitch or YouTube address, and make both available on PATH. Audio capture/transcription requirements depend on the selected recording path. |
| Local AI and screen descriptions | Install Ollama, download the models you select, and configure the local endpoint. GPU acceleration depends on the model and your hardware. |
| Project map AI links | Download the local model with `ollama pull all-minilm:latest`. Run Ollama on `127.0.0.1:11434` with `OLLAMA_NO_CLOUD=1` in its environment. See [Automatic project links](#automatic-project-links). |
| Local meeting transcription | WhisperX is optional; the existing local workflow uses Docker Desktop and an appropriate WhisperX image/GPU setup. Alternatively configure a supported hosted transcription provider. |
| Voice wake word | Configure a Porcupine access key and the appropriate native runtime/model files. These optional licensed assets are not included in the installer. |
| Schedule/snapshot publishing or other SSH workflows | Install Windows OpenSSH client, configure your own host alias and destination paths, and verify your connection. No SSH host, private key or remote account is supplied. |
| Calendar, Asana, AI, speech or home automation | Supply your own endpoints/accounts/tokens in Settings. Each service remains optional. External service access follows the configured integration. |

For a source build, install Node.js/npm, the Rust MSVC toolchain and Visual Studio C++ Build Tools. Run `npm install`, then `npm run release` to prepare both frontends, build and stage the matching server, and produce the NSIS installer. `npm run prepare:bundle` prepares the server without building the installer. No publishing or signing happens automatically.

Debug `cargo check`/`cargo test` do not require a prebuilt sidecar. In development, the start control uses a sibling `serve.exe` or falls back to `src-tauri/target/release/serve.exe`. Release builds require the staged sidecar and never substitute a missing server silently.

## Automatic project links

On the Windows desktop, enable **AI links** in **Projects → Map**. While the map is open, Cipher compares short goal and outcome excerpts from enabled Codex, Claude and Antigravity sessions. It refreshes when the eligible work changes. The comparison covers up to seven days, subject to your retention setting, with at most eight excerpts per project and 144 total. It requires recent work in at least two projects.

Dotted lines show similar work. Select a project and expand **Why this match?** to compare the two excerpts. Each project can have up to three AI matches. Select **Link** to keep a connection beyond the matching window. **Hide AI match** suppresses that pair until you restore it under **Hidden AI matches**. A separate dashed line can still show that you worked on both projects within an hour.

Cipher keeps the model vectors in memory. Pausing collection or turning off **AI links** removes automatic matches from view. Saved links and hidden pairs stay on this PC. If local inference is unavailable, check that the running Ollama process reports cloud features disabled and select **Try again**. Cipher never falls back to a remote model.

## Terminal delivery

Interactive input in **Agents** requires Acting mode and a running session. Keystrokes, quick keys and the mobile line use the same ordered queue. **Send** keeps the line visible until the local server confirms that it wrote and flushed the bytes. That confirmation says nothing about the outcome of a command.

A rejected write, a 15-second timeout or detaching during a write can leave delivery uncertain. Cipher cancels the request where possible, drops later queued input and pauses typing. Some or all of the input may have arrived. **Check the terminal before you go on** to avoid running a command twice. Reconnection only restores access.

- **Send the line again** submits the current draft once. You can edit it first. Individual keystrokes have no replay button.
- **Resume typing** unpauses input without sending anything. The draft remains available.

Drafts stay in memory while you switch sessions on the Agents page. You can select and copy a draft after the session exits. Removing the session, leaving Agents, refreshing or restarting clears it. Cipher never writes drafts to settings or cloud sync.

## Keyboard navigation

**Ctrl+K** or **⌘K** opens the one field, **Ask Cipher or jump to anything**. The conversation is on the left and **Jump to** on the right. Type a screen name or a familiar term. Try **notes** for Knowledge, **terminal** for Agents or **preferences** for Settings. On desktop, **work map**, **approvals** and **blockers** open Project map, Goals & approvals and Ask about my work. Universal search (in the **Ctrl+K** list, or **Ctrl+Alt+Space**) uses the same screen names and aliases. Detail pages still need a specific project, session or mission.

The words beside the field say what **Enter** will do. A name chooses its first match. Three or more words, or a question mark, make it a question: Enter then asks Cipher, unless you choose something in the list with **↑** and **↓**. **Create a mission** appears there too. When nothing matches, Enter asks Cipher. **Ctrl+Enter** always asks, and **Shift+Enter** makes a new line. **Home** and **End** go to the first and last result. **Escape** closes the dialog and returns focus to the previous control when it is still present. What you typed is there the next time, until you restart the app.

While **Only on this PC** is on, questions are answered from your private work history. No chat provider sees them, and they aren't stored. Desktop only.

As results arrive, the selection follows the same item. Changing the search immediately removes files from the previous query. File search starts after three characters and a short pause. Project and app lists reuse successful loads and retry failed loads on the next open.

## Source health

**System → Usage**, and **More** on a phone, identify **Desktop**, **Local server**, **Saved snapshot** or **Sample data**. The desktop label describes the native app. Search reports individual source failures separately. The production web client verifies the local Cipher server before loading workspace stores. **Offline** means the server could not be verified. **Pairing required** means the server denied access. Use the pairing link from remote access settings if needed, then choose **Try again**. Only the development preview and test builds use demo mode.

A server check has a five-second deadline. An open browser checks again when it becomes visible, when network status changes and every 30 seconds while visible. A later connection loss leaves the workspace mounted so drafts remain available. Connection checks never resend failed commands. Retry an affected read separately, and verify the outcome of any interrupted write before repeating it.

**Universal search** and **Recall history** show matches as each source finishes. Missing setup, timed-out reads and failed searches are marked separately. Select **Try again** beside a source, or try all unavailable sources at once. An unconfigured notes folder needs to be set up in Settings. In Universal search, press **Tab** from the search box to reach **Try again** when a source is unavailable. The assistant’s search tool identifies incomplete searches too.

Each source gets 15 seconds per attempt. Slow native reads may continue afterward, but late responses are ignored. With embeddings enabled, Recall runs keyword and meaning searches independently and removes duplicates. It uses the configured answer provider for the submitted question when available. Retrying a source can contact its configured search or embedding service, but does not generate another AI answer. Choose **Generate answer from these results** to include recovered matches.

## Connected search

Choose a transcript result in **Search**, **Universal search** or **Recall history** to focus and briefly highlight its matching message. A reference without a message identifier opens the transcript. A stale reference shows a notice. Keyword search uses the existing sources for each screen. Claude supplies native message IDs. Codex and Antigravity results use local identifiers based on the session, role, timestamp, content and occurrence. A new semantic result can point to the first prompt in a group. Existing unanchored entries stay usable without reindexing.

In Universal search, press **Enter** on a note or document to open it in **Knowledge**. **Ctrl+Enter** still reveals its file in Explorer. Recall and meeting prep also open notes in Cipher. **Open in Obsidian** is available in the live reader. Results are checked against the configured folder’s current listing. When a wider read-only notes folder is configured, a Recall result stays in that folder even if a file in the writing vault has the same name. After a folder change, search again.

**Linked from** shows other notes linking to the open note. Select a source to read it and use **Back to previous note** to return. **Escape** returns to the list. A scan reads Markdown in the same folder tree on the host and sends nothing to an AI provider. It supports single-line wiki links such as `[[Plans/Launch#Tasks|Launch]]` and inline Markdown links such as `[Launch](../Plans/Launch.md)`. Bare wiki names require a unique filename in a complete listing. Plain mentions, code samples and external URLs do not count as links.

The scan uses the vault index of up to 2,000 files, skips notes above 200,000 bytes, reads up to 16 MiB and shows up to 100 referring notes. An incomplete scan shows a warning. **Try again** repeats it without closing the document. A static phone snapshot cannot run a live scan.

## Meeting follow-through

Open **Calendar & tasks → Meeting notes** with a configured vault. Open a recent note to add one action or all visible new actions. **Show … for others** includes work assigned to other people. Recording imports automatically add actions assigned to you and items without an owner. Use the meeting title under a task in **My list** to open the source in Knowledge. The link requires the same vault and a source that still appears in its index.

Check off or reopen a task in either place. Open a calendar event and select **Prepare from my notes** to review **Outstanding follow-ups**. The brief looks for a related earlier note by title, checks actions associated with matching people against their source notes, and includes related open tasks even if a later summary omits them. You can add an action, complete a task, or open the original note. People pages show completion when next rebuilt. Changing a task alone never edits the original meeting note or triggers a vault sync.

Cipher matches the vault, note path and action text including its owner. Reordering, case, spacing, standard arrows and minor formatting changes preserve status. For substantial edits, use **Match a reworded action** before adding the new wording. Choose the earlier task from the same note while it is still in My list. Moving a note or changing vaults can break the match. Older plain to-dos remain independent because they lack a source.

The shared Deck store keeps the relative note name, meeting title, date and action identifiers with linked tasks. Clearing a completed task or removing an open task retains an opaque record of its status without the task text or meeting details. On the corresponding note, untick it or choose **Add** to restore it. The phone snapshot’s task list includes only the existing task fields. Vault documents remain subject to your existing sync settings.

## Ask Cipher about my work

On desktop, select **Ask about my work** on Today or in Ask Cipher. Choose **Give me a work brief** for current work, your last stopping point, blockers and recommended next steps. Choose one project in **Scope** or name it in a question such as “Where did I leave off on Atlas and what should I do next?” If two projects share a name, choose one explicitly.

Open **Evidence** to inspect dated excerpts. For supported sources, follow the link to the session, mission or Calendar & tasks. A session link opens the transcript. Some sources, including file observations, have only an excerpt. Check dates on older results. “No open blockers recorded” only describes the available evidence.

The private view recognizes common English work questions and uses local keyword search for other questions. It reads enabled sources and confirmed memories on this PC. Suggestions follow the priorities on Today and hidden items. A project-specific question leaves out unrelated calendar and task suggestions. Cipher omits dismissed, deferred, conflicting and reassigned handoffs and sources that need review or a refresh.

Questions and answers stay in the open view. Changing scope, clearing the view, pausing history or changing the history policy discards them. No question is sent to a model, added to chat history or used to launch work. **Ask Cipher** under the title returns to the regular assistant, which uses the configured provider.

## Goals and approvals

Open **Goals** on desktop. Give a goal a working folder and up to eight ordered stages. A due date marks overdue work at the end of that local day. The optional template assigns planning to Claude, implementation to Codex and review to Claude. Saving a goal creates draft missions and leaves every agent idle.

1. Choose **Review launch**. Check the full prompt, working folder, model and command settings. For later stages, choose whether to include review notes or an edited excerpt of the previous result. The handoff starts empty. Refresh the preview after editing it.
2. **Approve and start** requires Acting mode. Each preview expires after five minutes and authorizes a single launch. The agent uses its configured CLI permissions and may write files or send context to the provider. Cipher asks it to stop before consequential actions. Cipher cannot enforce approval for individual commands inside that process.
3. Open **Details and results** to check the output. Choose **Accept result** to advance progress and unlock the next stage. You still choose when to launch it. Archiving the goal keeps its mission history.

Goal metadata, prompts, selected handoffs and results live in the existing shared mission store. Connected clients and saved snapshots can include them. Keep sensitive material out of prompts and excerpts. Avoid simultaneous edits on different clients because shared missions use the last saved copy.

**Automation ideas** uses enabled local history. Two recent sessions on different days with open work can suggest a daily handoff. The default limit is three drafts within a week. An upcoming event whose title uniquely matches a project with an open step can suggest a single brief 15 minutes before the event. Check the project, sources, schedule and limits before confirming on this PC. These permissions only allow private drafts while Cipher is running, including in the tray. Review or revoke them in **Automations**. A missed time does not trigger a catch-up run.

## Persistent AI memory

On the Windows desktop, open **Project memory** on Today or in a project. Pick the project in **Memory scope**. The panel combines current work with saved decisions, preferences and solutions. An earlier request is labeled separately if the latest goal was just an acknowledgment. A manual project brief takes precedence.

- **Suggested memories** come from user messages in enabled, fresh Claude, Codex and Antigravity sessions. Cipher looks for explicit English statements, including architecture and creative decisions. It skips ambiguous statements and many sensitive or command-like prompts. These rules can miss paraphrases or misread intent. Check the evidence and edit before saving.
- Repeated workflows require at least three distinct sessions. A time-of-day pattern needs at least four local dates and 75% coverage of the qualifying sessions and dates. **All projects together** on Today considers habits supported by multiple projects. A memory saved there is visible across projects. **Not this** hides a suggestion on this PC. Restore dismissed suggestions from the memory panel.
- The local review samples up to 1,024 short messages from the latest 4,096 retained user events within the shorter of retention and 30 days. No new monitoring or external model is required. Only confirmed memories persist in private knowledge. They survive restart and raw history expiry. Forgetting a cited project, time range or origin also removes dependent memories. Pausing hides the panel.
- **Add a memory** records a decision, preference or solution manually. Cipher flags possible contradictions and memories with no matching evidence for 180 days. These are review prompts. **Edit** lets you confirm a replacement and retain the previous version in private knowledge history. **Forget** permanently removes an entry and any replacements derived from it.
- **Share approved context** lets you select up to 12 confirmed memories and preview a handoff for Claude, Codex or Antigravity. Check the exact text. **Approve and copy** requires Acting mode and a current review. Paste it into the intended agent yourself. The review expires after five minutes. Cipher does not send messages, change project instructions or start agents. Clipboard history, synced devices and pasted copies can outlive deletion of the original memory.

## Today’s priorities and work signals

On desktop, **Today** shows up to five priorities and eight signals below the work you left off. Expand **Evidence** to inspect a suggestion. **Hide for today** lasts until local midnight on this PC. **Restore hidden** brings back all hidden items without changing pins, snoozes, task status or permissions.

- Pinned work comes first, followed by imminent meeting recommendations, overdue tasks, tasks due today, work needed by blocked projects and recent next steps. Only fresh, enabled sources contribute. Paused, dismissed, conflicting and snoozed work stays out of the lists.
- A saved step or wait gets a check-in after 72 hours without recorded activity on that handoff. Work outside Cipher’s connected sources can go unnoticed.
- Similar reports in different projects and earlier confirmed solutions are matched locally by diagnostic code or several distinctive words. Different wording or languages can hide a match. An assistant reply alone cannot establish a fix.
- **Possibly unblocked** means a project you marked as a dependency has an accepted result or work marked done after the blocker was recorded. Check that the result resolves the blocker. Cipher leaves the status unchanged.

These suggestions use existing private history. They require no new monitoring or model download and never start a job.

## Living knowledge graph

In **Projects → Map**, choose a project to see a sample of its linked work. Its linked work and connections are listed below the map. Choose a layer to explore tasks, files, conversations, confirmed decisions or people across projects. Search narrows crowded views. Select an item to inspect its evidence and follow available session or mission links. Use **Fit map** or press **0** with the graph focused to recenter.

- **Linked projects side by side** groups projects connected by saved links, AI matches, shared items or dependencies. Working close together in time alone never joins clusters.
- A shared file needs the same recorded identity or a reference to its full observed path. Matching filenames alone are insufficient. People come from explicit @mentions and named participants in enabled calendar events whose titles mention a project. Verify a person's identity before relying on a mention or matching display name. Fresh Deck tasks can appear when their titles name a project.
- An arrow points to the project needed by another. Cipher labels explicit phrases such as “Depends on Studio” as possible dependencies. Review the excerpt and select **Confirm**, or open **Link another project** under Connections, choose **Depends on** and link one yourself. Removing a saved dependency leaves the underlying excerpt intact.
- Drag the train on the track under the houses, or press the time you want, to replay dated activity. **Live** restores recommendations, saved links, AI matches and current agenda data. The history is a sample, limited by retention and 30 days. It uses the latest event of each kind per objective and file in four-hour intervals, up to 1,200 points from 4,096 recent events, plus dated handoff facts and up to 256 current decisions. It cannot reconstruct every prior edit or superseded decision.
- Saving or hiding a relationship can adjust the order of other qualifying local AI matches sharing a project and similar evidence. The explanation identifies adjusted results. Changes to the evidence can change the ranking. The map does not train a model or write an embedding index to disk. Recall does write one, once you set up embeddings: two files in `.claude/cipher-manager` that also hold the indexed text.
