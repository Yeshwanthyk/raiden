# UI design

> Ship was removed (`docs/decisions.md`, "Ship was removed"). The agent pushes and opens pull requests with `git` and `gh` and links one with `link_pr`; the `ship` names below now mean a pull's hand-off, and there is no Ship button.

The design for raiden's web UI: a sidebar of chats grouped by project, one chat per session, and a side panel for the session's diff, files and media. It covers layout, components, session states, the chat stream, the create flows, the model picker and login. It has no app code and no backend design.

- Mock: `mock.html` (self-contained; open the file). The bar at the bottom switches Desktop/Phone, the phone screen, and Light/Dark. The same state can be set in the URL hash, for example `mock.html#theme=dark&device=phone&screen=panel&tab=files`; `&bare` hides the bar.
- Screenshots: `mock-desktop.png` (1280 wide), `mock-phone.png` (390 wide), plus `mock-desktop-dark.png`, `mock-phone-sessions.png` and `mock-phone-panel-dark.png`.

![Desktop](mock-desktop.png)

## Precedent and stack

Almost everything here is copied from scotty's UI, which ky's chat kit was itself copied from (`ky/src/ui/UPSTREAM`). Citations use two prefixes: `scotty:` is `~/code/personal/scotty/ui/src/` and `ky:` is `~/code/personal/ky/src/`.

- **Tokens:** scotty's, unchanged: light `scotty:global.css:2-50`, dark `:52-82`, body 13px/1.5 `:95-106`. Spacing and motion steps from `scotty:theme/tokens.stylex.ts:3-38`.
- **Styling:** plain CSS classes with CSS-variable tokens, as `scotty:global.css` does. The mock's class names are scotty's, so its CSS can seed the app's stylesheet.
- **Diffs:** `@pierre/diffs`, used the way ky does: `parsePatchFiles` then `<FileDiff>` (`ky:ui/ChangesBody.tsx:1-2, :33, :111-125`), unified below 600px and split above (`:13-27`).
- **Markdown:** `@pierre/words` for streaming text. ky uses Streamdown (`ky:ui/Markdown.tsx:108-113`); that is the fallback if words cannot do what open question 6 lists.
- **File tree:** `@pierre/trees`. Neither repo has a tree; scotty's nearest piece is the changed-files sheet (`scotty:components/Changes.tsx:199`).
- **Routing:** TanStack Router, as scotty (`scotty:routes/s.$sessionId.tsx`). Routes: `/` (new session), `/s/$sessionId`, `/settings`.

## Layout

**Desktop** is three columns, from scotty: sidebar 264px, chat, panel.

- App grid `var(--sidebar-width) minmax(0, 1fr)` (`scotty:global.css:428-432`). ⌘\ hides the sidebar and ⌘K opens the command menu (`scotty:components/Layout.tsx:46-50`); the sidebar choice is remembered (`:37`).
- The main column is a 48px header over a workspace. With the panel open the workspace is `minmax(0, 1fr) minmax(360px, 44%)` (`scotty:global.css:1020`). At 1280px that gives chat 569px and panel 446px (measured in the mock).
- When the main column is narrower than 860px the panel takes the chat's place instead of squeezing it (`scotty:global.css:1025`).
- The thread is centred at `--thread-width: 44rem` with the composer pinned under it (`scotty:global.css:1054, :1883`).

**Phone** (below 768px) shows one screen at a time, scotty's route-based layout (`scotty:global.css:4329-4338, :4413-4423`), not ky's slide-over drawers (`ky:ui/layout.ts:1-4`).

1. **Sessions:** the sidebar at full width. Rows grow to 15px titles with 10px padding (`scotty:global.css:4369`).
2. **Chat:** a back chevron, the title, then the thread and composer. The composer input is 16px so iOS does not zoom (`scotty:global.css:2075`), and the keyboard inset comes from `ky:ui/use-keyboard-inset.ts:14`.
3. **Panel:** replaces the chat when the diff-stat button is tapped; back returns to the chat. The changed-files navigator stays inline at the top; split view is desktop-only.

The header keeps one loud thing on the phone: the status pill while a turn runs, and Ship once it settles with changes. The app is a PWA with safe-area padding (`scotty:global.css:438, :4388`).

![Phone](mock-phone.png)

## Screens and components

| Piece          | What it is                                                                                          | Copies                                                                                        |
| -------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Sidebar top    | Brand, hide button, search field (⌘K), new-session button                                           | `scotty:components/Sidebar.tsx:290-365`, `global.css:508-651`                                 |
| Project group  | One fold per project (repo): name, session count, "+" to start a session there                      | `Fold`, `scotty:components/Sidebar.tsx:224`, `global.css:725-775`                             |
| Session row    | Mark, one-line title, trailing slot                                                                 | `Row`, `scotty:components/Sidebar.tsx:161`, `global.css:783-829`                              |
| Status mark    | Shows only news: spinner while working, green dot when unseen, red dot when failed, otherwise empty | `StatusMark`, `scotty:components/Sidebar.tsx:33`, `global.css:241-277`                        |
| Sidebar foot   | Projects, Settings, and which models are signed in                                                  | `scotty:components/Sidebar.tsx:436`, `global.css:3424`                                        |
| Session header | Title, `owner/repo · raiden/<id>`, status pill, diff-stat button, Ship, session menu                | `scotty:routes/s.$sessionId.tsx:265-344`, `SessionLine :458`                                  |
| Status pill    | The session's state in a word or short phrase; a shorter word on the phone                          | `StatusPill`, `scotty:components/Lifecycle.tsx:21`, `global.css:286-320`                      |
| Thread         | Turns: user bubble, work log, changes card, media, answer, turn end                                 | `scotty:components/Thread.tsx:57-361`; `ky:chat-kit/Thread.tsx:16-201`                        |
| Composer       | A card with the text, attach, model chip, sandbox chip, and Send or Stop                            | `scotty:components/Composer.tsx:94-278`, `global.css:1892-2049`                               |
| Side panel     | Tabs: Changes, Files, Media                                                                         | `scotty:components/SidePanel.tsx:12-35`, `global.css:2100-2165`                               |
| Lightbox       | Full-size image or video over the app                                                               | `scotty:components/Lightbox.tsx:8`, `ky:ui/Lightbox.tsx:8-16`                                 |
| New session    | The composer as a card with a repo picker in its bar                                                | `scotty:components/NewSession.tsx:388-521`                                                    |
| Settings       | Models, GitHub, Projects, Appearance                                                                | `scotty:components/Settings.tsx:225, :1658`                                                   |
| Menus          | Session menu, model menu, command menu, bottom sheet on the phone                                   | `scotty:components/Menu.tsx:16`, `CommandMenu.tsx:23`, `global.css:2419`; `ky:ui/Sheet.tsx:5` |

**Sidebar rows.** A row is one line: mark, title, trailing slot. Every slot fact comes from the pill state Session publishes to Home (`docs/model.md` §UI states), so the row needs no other read. The slot carries the one fact worth a glance: the running command or step while working, the PR number once shipped, `↓ <machine>` when pulled down, a short failure such as "Clone failed", and otherwise the age (`ago`, `scotty:data/status.ts:158`). A session with no generated title yet shows its first prompt line, muted (`ky:ui/Sidebar.tsx:126`). A new row slides in and a failing row flashes once (`scotty:global.css:799, :814`). Groups are ordered by latest activity, and a group shows its five most recent sessions with "Show more" under them.

**Session menu.** Copy session ID (`scotty:routes/s.$sessionId.tsx:307-342`), copy `raiden pull <id>`, open the PR, rename, stop (ends the turn and any container command), delete (asks first; the row goes and every later command on the session is refused).

**Side panel tabs.**

- **Changes:** the whole branch against its base, which is what Ship would push. A sticky summary (`scotty:global.css:2184`), a changed-files tree (`@pierre/trees`) that scrolls to a file, and one `FileDiff` per file with a sticky 34px file header (`scotty:global.css:2215`). Clicking a diff line adds a comment that goes back to the agent as the next message (`ky:ui/ChangesBody.tsx:142-164`).
- **Files:** the repo tree with M/A/D marks on changed paths, and a read-only viewer under it (`scotty:components/Changes.tsx:176`).
- **Media:** every screenshot and recording in the session, newest first (scotty's "Files" tab, `scotty:components/SidePanel.tsx:168`).
- No Terminal tab. A Preview tab is added only if the container spike finds a reachable port (`scotty:components/SidePanel.tsx:89` is the shape).

## The chat stream

An assistant turn has fixed slots, top to bottom: work log, changes card, media, answer, turn end. Each slot is absent until it has content, so a chat-only turn is just an answer.

- **Tool calls** are rows in a sunken work log (`scotty:global.css:1169, :1228`): a mark, a verb, a target, and a trailing fact (`scotty:components/ToolRow.tsx:29-78`). Read-only tools fold into one row, "Explored 3 files, 1 search" (`ExploreGroup`, `:182`). A row opens to show its body.
- **Commands** show the command in mono and trail the duration and a non-zero exit code (`scotty:components/ToolRow.tsx:61-69`). A command that ran in the container carries a `container` chip. While it runs, output streams under a thin rule with a `$` prompt (`scotty:global.css:1335, :1359`), capped at the last 40 lines with "Show all" (`scotty:components/ToolRow.tsx:163`). A failed tool is a red dot on its row (`scotty:global.css:1266`), not a session error.
- **When the turn settles** the work log collapses to "Worked for 48s" (`scotty:components/Thread.tsx:151`, `global.css:1142`).
- **Diffs** appear twice, with different scopes. An edit row trails `+21 −3` and opens to that edit's diff (`scotty:components/ToolRow.tsx:138`). The changes card under the work log lists what this turn changed, with the first file open and "Review" jumping to the panel (`ky:ui/Changes.tsx:86-93`, `ky:ui/change-review.tsx:9`). The panel holds the cumulative branch diff.
- **Screenshots** are tiles in a grid under the turn (`scotty:global.css:1831-1861`): the image, a caption, the size. A tile opens the lightbox. What a tool saw also shows under its row without opening it (`ky:ui/ToolRow.tsx:66-76`).
- **Video** is a tile with a poster frame and duration; it plays inline with `<video controls playsInline preload="metadata">` (`scotty:components/Thread.tsx:345`, `ky:ui/Media.tsx:250`). Types and size limits follow `ky:files/media.ts:30, :45`.
- **Pasted images** show as a strip in the composer before sending and above the user bubble after, at most four (`scotty:components/Composer.tsx:175-203`, `Thread.tsx:124`, `ky:files/media.ts:159`).
- **Streaming text** renders through `@pierre/words` at 15px/1.6 (`scotty:global.css:1658`). Under it a live line names the current step with a shimmer and the elapsed time (`scotty:components/Thread.tsx:139`, `global.css:1800-1813`).
- **Steering.** One turn runs per session, so text sent during a turn queues into it. The queued message sits in a tray above the composer, labelled as steering or queued (`ky:ui/QueueTray.tsx:33, :61`). With an empty composer, Send is Stop (`scotty:components/Composer.tsx:278`, `global.css:2029-2049`).
- **Older turns** load behind "N earlier turns" (`scotty:global.css:1064`), and a jump button returns to the bottom (`:1863`).

## Session states

The state model belongs to its own unit; this table only says how each state looks. "Row" is the sidebar row and "pill" is the header pill.

| State                              | Row                                           | Header                                                                                         | Thread                                                                                                                                                                                                                                              | Composer                                               |
| ---------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| New                                | Slides in, spinner                            | Pill "Starting"                                                                                | The prompt, then boot steps with "Creating session" active (`BootSteps`, `scotty:components/Lifecycle.tsx:54-62`)                                                                                                                                   | Enabled; text queues                                   |
| Cloning                            | Spinner, slot "Cloning"                       | Pill "Cloning"                                                                                 | Boot steps: "Cloning owner/repo" shimmers                                                                                                                                                                                                           | Enabled; text queues                                   |
| Ready                              | No mark, age                                  | No pill                                                                                        | Empty, or straight into the first turn                                                                                                                                                                                                              | Focused                                                |
| Running a turn                     | Spinner                                       | Pill "Working"                                                                                 | Live work log, streaming answer, live line                                                                                                                                                                                                          | Stop when empty; text steers                           |
| Running a command in the container | Spinner, slot shows the command               | Pill "Running npm test"                                                                        | Tool row with spinner, `container` chip and streaming output                                                                                                                                                                                        | Same; sandbox chip shows a dot                         |
| Settled                            | Green dot until opened, then age              | No pill; diff-stat and Ship if there are changes                                               | Work log collapsed, changes card, media, answer, turn end (`scotty:global.css:1688`)                                                                                                                                                                | Enabled                                                |
| Shipping                           | Spinner, slot "Shipping"                      | Pill "Shipping"; Ship disabled                                                                 | Boot-steps list: Commit, Push `raiden/<id>`, Open PR                                                                                                                                                                                                | Disabled until done; a send is refused, not queued     |
| PR open                            | Slot `#12` in the done colour                 | Pill "PR #12", a link; Ship reads "Push update" when there are uncommitted or unpushed changes | Notice "Opened PR #12" (`Notice`, `scotty:components/Thread.tsx:319`)                                                                                                                                                                               | Enabled; same branch                                   |
| Pulled down                        | Title muted, slot `↓ mbp`                     | Outline pill "Pulled · mbp" (`scotty:global.css:316`)                                          | Lifecycle notice with the local command (`LifecycleNotice`, `scotty:components/Lifecycle.tsx:86`); Take back is disabled while a push from the laptop imports                                                                                       | Disabled: "Pulled down. Continue locally."             |
| Resuming after a redeploy          | Spinner stays                                 | Pill "Resuming"                                                                                | Live line "Reconnecting", then a quiet "Resumed after a restart"; a step that was cut and cannot be replayed gets the interrupted pill (`scotty:global.css:1700`)                                                                                   | Text is held and sent on reconnect (`ky:outbox.ts:10`) |
| Error                              | Red dot, slot names the failure, flashes once | Danger pill "Failed"                                                                           | Lifecycle notice in the error tone: one plain sentence and one recovery button by kind: Retry clone, Sign in again, "ChatGPT blocked this request" with the model menu, Retry turn, Ship again (`scotty:data/status.ts:130-138`, `global.css:1647`) | Enabled, unless the clone failed                       |

Three rules sit behind the table.

1. The mark is quiet by default. Only working, unseen and failed draw one (`scotty:components/Sidebar.tsx:33`), so a long list reads as a list of titles.
2. A recovery is one button on the notice: Retry clone, Sign in again (to Settings), Retry turn (also on "ChatGPT blocked this request"), or Take back for a pulled session.
3. A phone and a laptop on the same session show the same stream; neither shows a presence indicator. Offline is the tab title and a held outbox (`ky:ui/online.ts:10`).

## Flows

**Add a project.** A project is a repo. There is no separate "new project" form: picking a repo that is not yet a project, in the new-session repo picker, adds it. Settings → Projects lists them and can remove one (`Repositories`, `scotty:components/Settings.tsx:1658`). Without a GitHub token, the picker shows one line that links to Settings.

**Start a session.**

1. Press the new-session button, "+" on a project group, or ⌘K. The page is scotty's: a bare header and the composer as a card (`scotty:components/NewSession.tsx:388-521`).
2. Pick the repo in the composer bar (`RepoPicker`, `scotty:components/RepoPicker.tsx:6`; placeholder "Search or owner/repo" `:85`). "+" on a group fills it in, and pasting a GitHub link fills it too (`fromLink`, `scotty:components/NewSession.tsx:61`). The model chip shows the last model used.
3. Send. The row slides into its project group and the app routes to the session.
4. Boot steps run in the thread: Creating session, Cloning `owner/repo`, Checking out `raiden/<id>`, Waiting for the first response. Then the turn streams. The title replaces the prompt line after the first turn.

**Sandbox.** The sandbox is the session's container. The agent starts it when a command needs it, so nobody has to. The composer's sandbox chip shows its state (outline when off, spinner while its action runs, dot when on) and opens a menu with Restart and Stop; there is no Start, because the agent starts it. While a container command runs, Restart and Stop are disabled with "A command is running", since either would cut it. When a restart or Stop has killed a dev server, the Preview tab says "Dev server stopped; ask raiden to restart it." over the server's last output.

**Ship.** Ship is a header button, primary when the session has changes and the turn is settled. It opens a small popover: the branch, a PR title and body drafted from the session (editable), then Ship. The thread shows the three steps; the result is the PR pill and the `#12` slot in the sidebar.

**Pull down.** The session menu copies `raiden pull <id>`. Once the CLI has pulled it, the session shows the pulled state above. Take back appears only if push-back is supported.

## Model picker and login

- **App login** is Cloudflare Access. There is no login screen and no account menu; Settings shows who is signed in (`SignedIn`, `scotty:components/Settings.tsx:1773`).
- **Model chip** in the composer bar (`scotty:global.css:1994`) opens a menu grouped by provider: Workers AI (always available, no key), ChatGPT, OpenCode Go, Anthropic, Claude. A provider with no credentials is locked and its row links to Settings (`locked`, `scotty:components/Segmented.tsx:16`). The choice is per session and applies from the next turn; a new session starts on the last model used.
- **A model that loses its login mid-session** shows a composer note with a link, never a modal (`scotty:components/NewSession.tsx:494-503`); the failed turn's notice says "Sign in again" (`scotty:data/status.ts:138`).
- **Settings → Models** has one row per provider. ChatGPT uses device login: the code, "Open ChatGPT", "Copy code" and a waiting spinner (`scotty:components/Settings.tsx:351-378`, `ky:ui/Subscriptions.tsx:238-244`). Key providers take a key (Claude takes a setup token) that is test-called before it is saved; a failed test shows the provider's error on the row.
- **First run** has no sessions, so the new-session page shows a three-item checklist above the composer: connect GitHub, sign in a model (optional, since Workers AI works), pick a repo.

## Where this departs from the precedents

| Change                                                                         | Why                                                                                                                          |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| Sidebar groups by project, not by day (`scotty:data/status.ts:178-186`)        | The plan groups sessions by project; the fold component is unchanged                                                         |
| One-line rows with a trailing slot, not scotty's two-line row with a meta line | The repo is the group heading, so the meta line had nothing left to say; the trailing time is ky's (`ky:ui/Sidebar.tsx:156`) |
| A changes card in the thread as well as the panel                              | From ky (`ky:ui/Changes.tsx:86`); it separates "this turn" from "this branch"                                                |
| `container` chip on tool rows, and a sandbox chip in the composer              | New: raiden has two exec backends, and which one ran a command explains its speed and failures                               |
| Panel tabs are 40px, under the header                                          | scotty's are 48px; two 48px bars stacked looked heavy in the mock                                                            |
| Media tab, renamed from scotty's Files                                         | Files now means the repo tree                                                                                                |
| Ship button and PR pill                                                        | New: scotty has no ship step                                                                                                 |

## Open questions

1. **Sandbox.** "Start sandboxes" is read here as the session's container. If it should also mean a session with no repo (a scratch sandbox), that conflicts with "one session, one repo" and needs a decision.
2. **Preview tab** depends on whether a container port can be reached from the browser (the container spike).
3. **Take back** for a pulled session depends on whether the CLI can push a session back (the pull spike). Without it, a pulled session is read-only on the web for good.
4. **Ship** as a button with an editable PR draft, or as something the agent does when asked. This design has the button; both can exist.
5. **Styling and router.** Plain CSS and TanStack Router follow scotty. The shape brief may choose otherwise.
6. **`@pierre/words`.** Only the package's existence was checked. Its handling of code highlighting, unclosed fences while streaming, and tables is unverified; Streamdown is the fallback.
7. **Long project lists.** Five recent sessions per group with "Show more" is a guess; search may be enough.
