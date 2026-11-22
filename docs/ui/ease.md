# Ease design

Additions to `design.md` that make raiden as easy to drive as Codex desktop or T3 Code: a Needs-you inbox across every chat, status on each project and chat, a ⌘K bar that goes to, asks or answers, one composer for new and existing chats with a repo picker that reaches any repo the token can see, and a run view dense enough to read a turn at a glance. Everything in `design.md` still holds; this file says what changes and what is new. It has no app code and no backend design beyond naming the states and endpoints the surfaces need.

- Mock: `mock-ease.html` (self-contained; open the file). The bar at the bottom switches Desktop/Phone, the screen (Chats on phone, Needs you, Chat, Preview on phone, New, Repo, ⌘K) and Light/Dark. The same state can be set in the hash, for example `mock-ease.html#theme=dark&device=phone&screen=inbox`; `&bare` hides the bar.
- Screenshots: `mock-ease-desktop-{inbox,chat,new,repo,cmdk}-*.png` (1280 wide) and `mock-ease-phone-{list,inbox,chat,panel,cmdk}-*.png` (430 wide), alternating light and dark so both themes are on file for each kind of surface.
- Reference: the owner's screenshot of a pi-durable fleet app. What is borrowed is the information it surfaces (an inbox with counts, decisions answered in place, working-versus-waiting on every row, one search box that also asks and answers), not its look.

![Needs you](mock-ease-desktop-inbox-light.png)

## What changes

| Screen            | Change                                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sidebar           | A "Needs you" row with a count above the groups; per-project working and needs-you counts; a waiting mark and slot; diffstat slot on settled rows |
| `/inbox` (new)    | The Needs-you page: cards answered in place, then an Unread list                                                                                  |
| `/new`            | Composer gains model chip, repo chip with the picker, attach; a collapsed Needs-you strip above it when the inbox is non-empty                    |
| `/s/$id` thread   | Work log at 24px rows with exec output inline, decision card, preview card, ship card, turn-end line                                              |
| `/s/$id` composer | Same component as `/new`; repo chip links to the branch; sandbox chip stays                                                                       |
| Side panel        | A Preview tab with a URL bar, reload, screenshot and open-in-tab; a live dot while the dev server is up                                           |
| ⌘K                | Sections Needs you, Chats, New chat, This chat; free text asks the current chat                                                                   |
| Phone `/`         | Same sidebar content: Needs-you row at the top, counts on groups; the search field opens ⌘K as a full-screen sheet                                |
| Settings          | Unchanged; the sign-in card in the inbox is the same device-login block as Settings                                                               |

## Sidebar status

Every row and group reads from the Published row (`docs/model.md`, Published row), nothing else. The buckets below are the only four the sidebar knows; each UI state in `docs/model.md` falls into exactly one.

| Bucket    | UI states                                                           | Mark                    | Slot                                                                 |
| --------- | ------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------- |
| Working   | New, Cloning, Running a turn, Running a command, Shipping, Resuming | Spinner, working colour | The command for Running a command; "Cloning", "Shipping", else blank |
| Needs you | Waiting on you (new, below), Error (all kinds)                      | Amber `?`; red dot      | "Asked you"; the failure name from `FAILURES`                        |
| Idle      | Ready, Settled, PR open                                             | Green dot until seen    | Diffstat when settled with changes; `#12` for PR open; else age      |
| Elsewhere | Pulled down                                                         | None, title muted       | `↓ mbp`                                                              |

Deleted rows are not shown. The group header carries two counts, each absent at zero: working (blue) and needs you (amber). A project in `unreachable` (Home statechart) shows a warning triangle after its name; its tooltip is the last GitHub status. The footer's who-line turns amber when any login is `needs_login` or `refused`.

The "Needs you" row's count is the number of inbox cards, not rows: a chat that is both waiting and has a preview counts twice because both need an action. Unread does not count.

New in the Published row: `diff: {files, add, del} | null` for the settled slot, and the waiting variant below. Both are small additive fields; `rev` bumps as before.

## Needs you

The inbox is a page in the main column, not a popover: cards need width for options and a PR title, and the same page works on a phone. It lists what blocks the owner, newest first, one card per item, grouped by nothing; a filter is not needed at personal scale.

| Card          | Source                                                                                      | Body                                                                                 | Answered in place by                                                                                                              | Leaves when                                        |
| ------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Asked you     | Session in Waiting on you                                                                   | The question, its options as radios with `1`–`9` keys, a free-text line              | Enter or Answer posts `/api/sessions/:id/answer`; "Open chat" goes to the card in the thread                                      | The session leaves `waiting`                       |
| Ready to ship | Settled with changes, no PR, or PR open with `ahead`                                        | Files and diffstat, `raiden/<id> → main`, the last test result, an editable PR title | Ship runs the existing ship; "Review changes" opens the chat on the Changes tab; Later hides it until the next turn               | Shipped, or Later (per client, like `raiden:seen`) |
| Failed        | Error, any kind                                                                             | The one plain sentence from the lifecycle notice                                     | The same single recovery button as the notice: Retry clone, Sign in again, Retry turn, Ship again; blocked adds the model chip    | The session leaves `error`                         |
| Sign in       | Home: ChatGPT `needs_login`, or GitHub token `refused`, or a locked provider some chat uses | Why, and the device-login block inline (code, Open ChatGPT, Copy code, countdown)    | Approving the code; or "Switch those chats to …" sets each chat's model via `PUT /api/sessions/:id/model`                         | The login turns `active`                           |
| Preview ready | `serving` observed on a session (below)                                                     | Thumbnail, URL, the serve command, whether the turn is still running                 | Open preview goes to the chat with the panel on Preview; Screenshot posts one into the chat; Dismiss hides until the port changes | Serve stops, or Dismiss                            |

Below the cards, **Unread** lists settled chats not yet seen, each with its answer's first sentence; opening one marks it seen, and "Mark all read" clears the list. Unread is on the page because it is the second thing the owner looks for, but it is not in the count because nothing is waiting.

On `/new`, when the inbox is non-empty, a strip above the composer shows the top three cards as one-liners with their primary action on the right; "All" opens the page. On the chat page nothing is added: the card for the current chat is already in its thread.

### Keyboard

- `1`–`9` picks an option on the focused Asked-you card, Enter answers, `⌘↵` answers from anywhere on the page.
- `j`/`k` move between cards, `o` opens the chat, `e` hides a Ready-to-ship or Preview card.

## Waiting on you (new state)

Today a turn runs until the agent stops; nothing in `docs/model.md` lets it park on the owner. pi-durable's `ToolPark` (`sleep{checkpoint, until, signals}` and `tx.signal(taskId, token, key, value)`) is the hook: an `ask` tool with `{question, options?, recommended?}` parks the turn and the session shows **Waiting on you** until a signal arrives.

| Item      | Definition                                                                                                                                                                                                                                                      |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Observed  | `asking: {callId, question, options, recommended} \| null`, set when the tool parks and cleared when it resumes                                                                                                                                                 |
| UI state  | `waiting`: `ready ∧ asking`, placed above Running a turn in `view` so the row stops spinning                                                                                                                                                                    |
| Answer    | `POST /api/sessions/:id/answer {callId, option?: number, text?: string}` with an Idempotency-Key, as the send endpoint; `decide` returns `go` → `tx.signal(callId, …)`; `refuse:not_asking` when `asking` is null or the `callId` is stale; refused when pulled |
| Log       | Not logged: pi owns the signal and the tool result carries the answer into the transcript                                                                                                                                                                       |
| Published | `waiting: {question, options}` so the sidebar, inbox and ⌘K can show and answer it without opening the session                                                                                                                                                  |
| Timeout   | None; a parked turn costs nothing. Stop ends it like any turn: the tool returns "cancelled" and the agent settles                                                                                                                                               |

In the thread the decision is a card with the amber ring while live (`mock-ease.html`, `.card[data-kind="ask"][data-live]`); answered, it collapses to "You chose …" and stays as the record. The composer placeholder reads "Answer, or say something else…" and a plain message is sent as the free-text answer.

## Preview ready (new observed flag)

Serve mode already exists (`docs/model.md`, Serve mode): `serve` starts a dev server, no lock, not in the log. What is new is that the session observes it: `serving: {port, command, since} | null`, set when the process reports a listening port and cleared when it exits. It is not a state: the session is still Running a turn or Settled; it is a flag that opens the Preview tab, lights the tab's dot and lands a card in the inbox. The Preview tab's frame is `fetchPort` in an iframe behind the session route, as `docs/decisions.md` already says.

## ⌘K

One input, "Go to, ask or answer…", from the sidebar search field, the ⌘K key, or the phone search field as a full-screen sheet. Results are sections, each only when non-empty, in this order.

| Section   | Rows                                                                                                                                 | Enter                                                                                                             | ⌘↵                                                                |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Needs you | Each inbox card as one line: kind, title, the primary action                                                                         | Opens the chat at the card                                                                                        | Does the action in place; Asked-you opens an option submenu first |
| Chats     | Titles with mark and slot, matched on title and repo; the current chat is excluded                                                   | Opens the chat                                                                                                    |                                                                   |
| New chat  | One row per project, then "another repo…", which opens `/new` with the picker                                                        | Opens `/new` with that repo chosen                                                                                |                                                                   |
| This chat | Ship or Push update, Stop, Open PR, Switch model (submenu, locked rows say Sign in), Open preview, Copy `raiden pull <id>`, Settings | Runs it                                                                                                           |                                                                   |
| Ask       | When the text matches nothing above, the first row is "Ask raiden: <text>"                                                           | Sends to the current chat (steers or queues), or starts a new chat in the last repo when there is no current chat |                                                                   |

The bar never shows a state the sidebar does not: its rows are the same Published rows with the same marks.

## Composer

One component on `/new` and in a chat. From left: `+` (attach image or video, record), model chip, repo chip, sandbox chip (chat only), then send. The placeholders differ by state.

| Where         | Placeholder                                    | Repo chip                                                  |
| ------------- | ---------------------------------------------- | ---------------------------------------------------------- |
| `/new`        | "Describe the change, or paste a GitHub link…" | Opens the picker; shows the chosen repo or "Choose a repo" |
| Chat, idle    | "Ask raiden, or say what to change…"           | `repo · branch`, a link to the branch on GitHub            |
| Chat, running | "Steer this turn, or queue the next one…"      | Same                                                       |
| Chat, waiting | "Answer, or say something else…"               | Same                                                       |
| Chat, pulled  | Disabled, "Pulled down. Continue locally."     | Same                                                       |

The model chip is `ModelPicker` as built; on `/new` its choice is sent with the create. Attach is the existing tile flow.

### Repo picker

A popover above the chip (a sheet on phone) with one search field, "Search GitHub or paste a link".

- **Recent**: projects from Home, with chat counts, matched locally.
- **GitHub**: `GET /api/repos?q=` on Home, which calls GitHub's repository search through the proxy with the stored token, so it reaches every repo the token can see. Rows show owner/name, a `private` tag, the default branch and when it was last pushed. Debounced; a spinner on the label while a search is in flight; the last answer stays while the next loads.
- A typed `owner/repo` or a pasted GitHub link is accepted as-is without a search; the create fails later with the clone error if it does not exist.
- GitHub token `missing` or `refused`: the GitHub group is one line, "Connect GitHub in Settings".

## Run view

The thread's density follows Codex desktop: one line per tool, output only where it matters, cards only for what the owner acts on.

| Element       | Shape                                                                                                                                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Work log head | "Worked for 1m 12s" with a chevron, then "6 steps · 2 files"; collapsed after the turn settles and the answer is read                                                                                                                 |
| Explore       | Reads and searches fold into one row, "Explored 4 files, 2 searches"                                                                                                                                                                  |
| Edit          | "Edited `path`" with a diffstat on the right                                                                                                                                                                                          |
| Exec          | "Ran `cmd`" with the backend chip (`container` or `serve :port`) and duration; while running, the last three output lines inline; after, the last line, or the failing line in the danger colour with "exit 1" and "Show all N lines" |
| Capture       | "Captured `url`" with the image count; the image lands in the attachments grid                                                                                                                                                        |
| Ask           | A tool row "Asked you" with the `?` mark, and the decision card after the log                                                                                                                                                         |
| Preview card  | Thumbnail, URL, the command and runtime, Open (panel on Preview), Screenshot, Stop                                                                                                                                                    |
| Changes card  | As `design.md`: files with diffstats, Review opens the panel                                                                                                                                                                          |
| Ship card     | After the answer when settled with changes and no PR: branch → base, files, last test result, editable PR title, Ship, Edit description, `⌘⇧S`; with a PR it reads "Push update"                                                      |
| Turn end      | "Worked for 1m 12s · 6 steps · 2 files · model"                                                                                                                                                                                       |

The side panel gains **Preview**: a URL bar with the live dot, reload, screenshot to chat, open in a tab, and the iframe. On phone it is the fourth tab of the panel screen.

## Session states

Additions to the table in `design.md`; existing rows are unchanged except where noted.

| State            | Row                                 | Header                | Thread                                     | Composer                                       | Inbox                    |
| ---------------- | ----------------------------------- | --------------------- | ------------------------------------------ | ---------------------------------------------- | ------------------------ |
| Waiting on you   | Amber `?`, slot "Asked you"         | Pill "Waiting on you" | Live decision card with the amber ring     | "Answer, or say something else…"; text answers | Asked-you card           |
| Running a turn   | As before; serve adds the tab's dot | As before             | Preview card appears when `serving` is set | As before                                      | Preview-ready card       |
| Settled, changes | Slot shows the diffstat             | Diffstat and Ship     | Ship card after the answer                 | As before                                      | Ready-to-ship card       |
| PR open, ahead   | `#12`                               | "Push update"         | Ship card reads "Push update"              | As before                                      | Ready-to-ship card       |
| Error            | As before                           | As before             | As before                                  | As before                                      | Failed card, same button |

## Build order

Smallest first, each one usable alone; the first three need no backend change.

1. **Sidebar marks and counts, Needs-you row, `/inbox`** from the Published rows that already exist: Failed, Ready to ship (settled with changes, computed from the diffstat the row gains), Unread. Changes `layout.tsx` (`markOf`, `slotOf`, group counts, the row) and adds `inbox.tsx`.
2. **One composer** on `/new` and in chat with model chip, attach and repo chip; the picker with Recent, then `GET /api/repos` for GitHub. Changes `new-session.tsx` and `chat.tsx`; adds `repo-picker.tsx` and the Home route.
3. **⌘K** over the same rows and actions; free text asks the current chat. Adds `command-bar.tsx`; the sidebar field and the phone search open it.
4. **Run view density**: tool rows, exec output rules, turn-end line, Ship card, Changes card. Depends on the transcript shape from chunk 4 (exec and tiles).
5. **Waiting on you**: the `ask` tool, `asking` in Observed, `waiting` in `view`, the answer endpoint, the decision card, the inbox card and the ⌘K submenu. Needs the `docs/model.md` additions above.
6. **Preview**: `serving` in Observed, the Preview tab, the card in the thread and in the inbox. Needs serve mode from chunk 4.

Steps 1 to 3 give most of the ease: every blocked chat is one list, a new chat is one box, and ⌘K reaches anything.

## Open questions

1. Should Later on a Ready-to-ship card be per client (localStorage, like seen) or in the Published row so every device agrees? Per client is drawn.
2. Should the `ask` tool be offered to every model, or only when the system prompt says the owner is reachable? Always is drawn; the agent decides when to use it.
3. Does Unread deserve a count anywhere? It is listed on the page but not counted, on the reading that nothing is waiting.
4. Should the free-text ⌘K ask open the chat, or send without leaving the page? Send and stay is drawn, with the chat's row flashing to working.
5. Is one inbox card per provider enough for sign-in, or should each affected chat carry one? One per provider is drawn, with the chat count in the card.
