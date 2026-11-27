# Ease design

> Ship was removed (`docs/decisions.md`, "Ship was removed"). The agent pushes and opens pull requests with `git` and `gh` and links one with `link_pr`; the `ship` names below now mean a pull's hand-off, and there is no Ship button.

Additions to `design.md` that make raiden as easy to drive as Codex desktop or T3 Code: a Needs-you inbox across every chat, status on each project and chat, a ⌘K bar that goes to, sends or answers, one composer for new and existing chats with a repo picker that reaches any repo the token can see, and a run view dense enough to read a turn at a glance. Everything in `design.md` still holds; this file says what changes and what is new. It has no app code; the backend it names is the minimum the surfaces need, written as states and contracts so `docs/model.md` can take them over.

- Mock: `mock-ease.html` (self-contained; open the file). The bar at the bottom switches Desktop/Phone, the screen (Chats on phone, Needs you, Chat, Preview on phone, New, Repo, ⌘K) and Light/Dark. The same state can be set in the hash, for example `mock-ease.html#theme=dark&device=phone&screen=inbox`; `&bare` hides the bar; `&width=320&height=568` sizes the phone frame and `&kb=1` shows the chat composer with the keyboard open.
- Screenshots: `mock-ease-desktop-{inbox,chat,new,repo,cmdk}-*.png` (1280 wide), `mock-ease-phone-{list,inbox,chat,panel,cmdk}-*.png` (390 wide), and `mock-ease-phone{375,320}-*.png` for the narrow widths with the keyboard open, alternating light and dark.
- Reference: the owner's screenshot of a pi-durable fleet app. What is borrowed is the information it surfaces (an inbox with counts, decisions answered in place, working-versus-waiting on every row, one search box that also sends and answers), not its look.

![Needs you](mock-ease-desktop-inbox-light.png)

## What changes

| Screen            | Change                                                                                                                                                     |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sidebar           | A "Needs you" row with a blocked count and a quiet ready-to-review count above the groups; per-project working and blocked counts; a waiting mark and slot |
| `/inbox` (new)    | The Needs-you page: Blocked cards, then Ready to review cards, then an Unread list; every card acts in place                                               |
| `/new`            | Composer gains model chip, repo chip with the picker, attach; the first message follows the creation sequence below                                        |
| `/s/$id` thread   | Work log at 24px rows with exec output inline, decision card, preview card, ship card, turn-end line; settled work collapses on phone                      |
| `/s/$id` composer | Same component as `/new`; repo chip links to the branch; sandbox chip stays on desktop and moves into the repo sheet on phone                              |
| Side panel        | A Preview tab with a URL bar, Refresh preview, screenshot and open-in-tab; a live dot while the preview is reachable                                       |
| ⌘K                | A Send row first, then Blocked, Ready to review, Chats, New chat, This chat; typed text only ever goes to the Send row                                     |
| Phone `/`         | Same sidebar content: Needs-you row at the top, counts on groups; the search field opens ⌘K as a full-screen sheet with a Close button                     |
| Settings          | Unchanged; the sign-in card in the inbox is the same device-login block as Settings                                                                        |

Deferred, not drawn: a Needs-you strip on `/new`, bulk model switching from a sign-in card, and grouping of exploration rows beyond one "Explored" line.

## Sidebar status

Every row and group reads from the Published row (`docs/model.md`, Published row), nothing else. The buckets below are the only four the sidebar knows; each UI state in `docs/model.md` falls into exactly one.

| Bucket    | UI states                                                           | Mark                    | Slot                                                                 |
| --------- | ------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------- |
| Working   | New, Cloning, Resuming, Running a command, Running a turn, Shipping | Spinner, working colour | The command for Running a command; "Cloning", "Shipping", else blank |
| Blocked   | Waiting on you (new, below), Error (all kinds)                      | Amber `?`; red dot      | "Asked you"; the failure name from `FAILURES`                        |
| Idle      | Ready, Settled, PR open                                             | Green dot until seen    | Diffstat when `ui.ship` is offered; `#12` for PR open; else age      |
| Elsewhere | Pulled down                                                         | None, title muted       | `↓ mbp`                                                              |

Deleted rows are not shown. The group header carries two counts, each absent at zero: working (blue) and blocked (amber). A project in `unreachable` (Home statechart) shows a warning triangle after its name; its tooltip is the last GitHub status. The footer's who-line turns amber when any login is `needs_login` or `refused`.

The "Needs you" row carries the blocked count in amber and, in the quiet count style, the number of ready-to-review items. Unread has its own quiet count on the inbox page heading and in ⌘K; it never adds to either sidebar number.

### Published summary

Each card and row reads only these published fields; nothing opens a session to render the list. All are bounded and additive, and `rev` bumps as before.

| Field      | Shape                                                                   | Read by                                                   |
| ---------- | ----------------------------------------------------------------------- | --------------------------------------------------------- |
| `ui`       | As today, including the `ship` offer (`ship` or `update`) and `failure` | Bucket, slot, header pill, Failed and Ready-to-ship cards |
| `question` | `{id, text ≤ 500, options ≤ 9 × 80, recommended?} \| null`              | Waiting mark, Asked-you card, ⌘K Answer submenu           |
| `diff`     | `{files, add, del} \| null`                                             | Idle slot, Ready-to-ship line                             |
| `lastRun`  | `{command ≤ 80, outcome: passed \| failed{exit} \| unknown, stale}`     | Ready-to-ship card test line, ship card                   |
| `answer`   | First sentence of the last answer, ≤ 160 chars                          | Unread rows                                               |
| `preview`  | `{instance, url, status, since} \| null`                                | Preview tab dot, Preview card, ⌘K Open preview            |
| `model`    | `{provider, model}`                                                     | Sign-in card's affected-chat list, ⌘K Switch model        |

The PR title, the full question text past the limit, and the preview thumbnail are fetched from the session when the card opens.

## Needs you

The inbox is a page in the main column, not a popover: cards need width for options and a PR title, and the same page works on a phone. Two groups, newest first within each.

**Blocked** holds what stops a chat until the owner acts. Its count is the sidebar's amber number. **Ready to review** holds what the owner may act on but nothing waits for. **Unread** below lists settled chats not yet seen with their answer excerpt; opening one marks it seen, and "Mark all read" clears the list.

| Group           | Card          | Source                                                                                        | Body                                                                                    | Acts in place by                                                                                                                                                                                                                           | Leaves when                                                                |
| --------------- | ------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Blocked         | Asked you     | Session in Waiting on you                                                                     | The question, its options as radios with `1`–`9` keys, a free-text line                 | Enter or Answer posts the answer bound to `question.id`; "Open chat" goes to the card in the thread                                                                                                                                        | The session leaves `waiting`                                               |
| Blocked         | Failed        | Error, any kind, with a recovery the owner can run                                            | The one plain sentence from the lifecycle notice                                        | The same single recovery button as the notice: Retry clone, Sign in again, Retry turn, Ship again; blocked adds the model chip                                                                                                             | The session leaves `error`; each failed chat's card stays until it resumes |
| Blocked         | Sign in       | Home: ChatGPT `needs_login`; an API-key provider with a `refused` key; GitHub token `refused` | Why, the affected chats, and the provider's own recovery inline                         | ChatGPT: the device-login block (code, Open ChatGPT, Copy code, countdown). API key: a key field and Save. GitHub: a token field and Save. Once the login is active, "Continue affected chats" resumes each failed chat except pulled ones | The login turns `active`                                                   |
| Ready to review | Ready to ship | `ui.ship` is offered (`ship` for a first PR, `update` for an existing one)                    | `diff`, `raiden/<id> → base`, the last run line, an editable PR title                   | Ship opens the same review surface the chat's Ship button opens; "Review changes" opens the chat on the Changes tab; Later hides it until the next turn                                                                                    | Shipped, or Later                                                          |
| Ready to review | Preview ready | `preview.status` is `reachable`                                                               | Thumbnail, URL, the serve command, status and uptime, whether the turn is still running | Open preview goes to the chat with the panel on Preview; Screenshot posts one into the chat; Restart restarts the serve; Dismiss hides this instance                                                                                       | The instance stops or fails, or Dismiss                                    |

Rules the groups follow:

- A chat is in Blocked at most once: `waiting` and `error` cannot both hold. It may also be in Ready to review when a preview is reachable.
- The last run line always reads `command → outcome`, with `stale` when a file changed after the run and `unknown` when no run has happened. The words "tests pass" never appear alone.
- Later is preference data, `{work: hash of diff, until: next turn}`, stored on Home against the session so every device agrees; it is never a session state.
- Dismiss on a preview is keyed by `preview.instance`, so a restarted server surfaces again.

### Keyboard

- `1`–`9` picks an option on the focused Asked-you card, Enter answers, `⌘↵` answers from anywhere on the page.
- `j`/`k` move between cards, `o` opens the chat, `e` hides a Ready-to-ship or Preview card.

## Waiting on you (new state)

Today a turn runs until the agent stops; nothing in `docs/model.md` lets it park on the owner. pi-durable's `ToolPark` (`sleep{checkpoint, until, signals}` and `tx.signal(taskId, token, key, value)`) is the hook: an `ask` tool with `{question, options?, recommended?}` parks the turn, and the session shows **Waiting on you** until the answer is signalled. The question is durable in pi's checkpoint; raiden mirrors it in the log so Published, `view` and `decide` read raiden's own record.

| Item       | Definition                                                                                                                                                                                                                                                                                                                          |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Events     | `asked{question: {id, text, options, recommended}, operationId}` when the tool parks; `answered{id, choice}` when an answer is accepted; `turn_ended` clears a question that was never answered (Stop, abort, failure)                                                                                                              |
| State      | `ready.question: {id, …} \| null`; at most one; set by `asked`, cleared by `answered` and `turn_ended`. `ready.turns` keeps the turn's `operationId` while parked, so the reservation stays held                                                                                                                                    |
| UI state   | `waiting`: `ready ∧ question`, placed after Resuming and Running a command and before Running a turn in `view`, so recovery and the exec lock win and the row stops spinning                                                                                                                                                        |
| Answer     | `POST /api/sessions/:id/answer {id, option?: number, text?: string}`; `decide(answer)`: `question.id` matches and no `answered` for it → `append answered` then `tx.signal`; same id already answered → `refuse:answered` ("already answered elsewhere"); no question or another id → `refuse:not_asking`; pulled → `refuse:pulled` |
| Binding    | The composer and every card submit the `id` they rendered. A stale `id` is refused and shown as "Already answered"; it is never resent as a new prompt. Only an explicit "Send instead" posts the text as a message                                                                                                                 |
| Ship, pull | `turns` is non-empty while parked, so `ship` and `pull` answer `refuse:busy` as for any running turn                                                                                                                                                                                                                                |
| Stop       | Aborts the turn through pi, as Stop does today; `turn_ended` clears the question. The thread shows the question card as "Stopped before an answer"                                                                                                                                                                                  |
| Recovery   | `woke` while `question` is set and pi still holds the park → `recovering` as for any live run; `recovered` leaves `question` as logged. If pi reports the run gone, `turn_ended` clears it                                                                                                                                          |
| Published  | `question` as in the summary above                                                                                                                                                                                                                                                                                                  |
| Timeout    | None; a parked turn costs nothing                                                                                                                                                                                                                                                                                                   |

In the thread the decision is a card with the amber ring while live (`mock-ease.html`, `.card[data-kind="ask"][data-live]`); answered, it collapses to "You chose …" and stays as the record. The composer placeholder reads "Answer, or say something else…", a plain message is the free-text answer to the displayed `id`, and the send button reads Answer.

## Preview (new observed record)

Serve mode already exists (`docs/model.md`, Serve mode): `serve` starts a dev server, no lock, not in the log. What is new is that the session keeps a record of the serve instance so the UI can show it.

| Item        | Definition                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Observed    | `preview: {instance, port, command, status, since} \| null`; `instance` is new for every start, including a restart                                                                                                                                                                                                                                                                                                              |
| Status      | `starting` (process up, port not yet answering), `reachable` (port answers), `stopped` (exited 0, stopped by the owner, or the container restarted), `failed{reason}` (exited non-zero, or the port never answered)                                                                                                                                                                                                              |
| Not a state | The session stays Running a turn or Settled; `preview` only drives the Preview tab, its dot, the card in the thread and the Preview-ready card                                                                                                                                                                                                                                                                                   |
| Actions     | Refresh preview reloads the frame; Restart ends the instance and starts a new one with the same command; Stop preview ends it. Restart and Stop are host calls into serve mode and answer `refuse:locked` while a container command holds the lock, as `sandbox` does today                                                                                                                                                      |
| Isolation   | The frame loads from the preview's own origin, one per session and port, gated by a signed single-use link the session mints and the host-only cookie it trades for, never from the raiden origin; the iframe carries `sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups"` (no top navigation), and the app refuses API requests from another site, so repo JS cannot reach raiden's API or cookies |

## ⌘K

One input, "Go to, send or answer…", from the sidebar search field, the ⌘K key, or the phone search field as a full-screen sheet with a visible Close button. The Send group is always first; the others appear only when non-empty.

| Section         | Rows                                                                                                                                                                                                                                               | Enter                                                                                     | ⌘↵ or the row's button                                       |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Send            | "Send to <current chat>", labelled by what the send would do: Answer while waiting, Steer while running, Queue when a turn is queued, New turn when idle. Then "Send to a new chat…", which needs a repo picked and never defaults to the last one | Sends the typed text that way, then opens the chat showing the accepted or queued message | Same                                                         |
| Blocked         | Each Blocked card as one line: kind, title                                                                                                                                                                                                         | Opens the chat at the card                                                                | Answer (option submenu first), Retry …, Sign in              |
| Ready to review | Each Ready-to-review card as one line                                                                                                                                                                                                              | Opens the chat at the card                                                                | Review opens the ship review surface; Open opens the preview |
| Chats           | Titles with mark and slot, matched on title and repo; the current chat is excluded                                                                                                                                                                 | Opens the chat                                                                            |                                                              |
| New chat        | One row per project, then "another repo…", which opens `/new` with the picker                                                                                                                                                                      | Opens `/new` with that repo chosen                                                        |                                                              |
| This chat       | Ship (the same review surface), Stop, Open PR, Switch model (submenu; locked rows say Sign in), Open preview, Copy `raiden pull <id>`, Settings                                                                                                    | Runs it                                                                                   |                                                              |

Typed text filters the lists and fills the Send rows; it is never sent by any row outside Send. With no current chat the first Send row is absent, so the only send is to a new chat with a repo picked. On phone the rows' actions are touch buttons; the key hints are hidden.

## Composer

One component on `/new` and in a chat. From left: `+` (attach image or video, record), model chip, repo chip, sandbox chip (desktop chat only), then send. On phone the model and repo chips stay visible at every width and truncate their labels; the branch and the sandbox toggle live in the sheet the repo chip opens.

| Where          | Placeholder                                    | Send button | Repo chip                                                  |
| -------------- | ---------------------------------------------- | ----------- | ---------------------------------------------------------- |
| `/new`         | "Describe the change, or paste a GitHub link…" | Start       | Opens the picker; shows the chosen repo or "Choose a repo" |
| New or Cloning | "Cloning <repo>…"                              | Disabled    | Fixed                                                      |
| Chat, idle     | "Ask raiden, or say what to change…"           | Send        | `repo · branch`, a link to the branch on GitHub            |
| Chat, running  | "Steer this turn, or queue the next one…"      | Steer       | Same                                                       |
| Chat, waiting  | "Answer, or say something else…"               | Answer      | Same                                                       |
| Chat, shipping | Disabled, "Shipping…"                          | Disabled    | Same                                                       |
| Chat, pulled   | Disabled, "Pulled down. Continue locally."     | Disabled    | Same                                                       |

The model chip is `ModelPicker` as built. Attach is the existing tile flow.

### First message

Creating a chat is three steps with one identity, so a retry never makes a second chat or a second turn.

1. **Reserve.** The client mints `sessionId` and `operationId` and posts `create{repo, branch, model, operationId}` with `Idempotency-Key: sessionId`. The session is `new`, the row appears in the sidebar as Cloning, and the composer on the new chat page is disabled with "Cloning <repo>…". A repeat of the same key is `duplicate`.
2. **Stage.** Uploads go to `POST /api/sessions/:id/files` keyed by content hash; the model is set with the create and may be changed with `PUT …/model` until the prompt is released.
3. **Release.** `submit{text, files, operationId}` with the same `operationId` becomes `ready.prompt`, which waits through the clone (`docs/model.md`, First prompt). The client shows the message in the thread as "Queued" until pi accepts it (`drained`), then as sent. A resend after a dropped socket carries the same `operationId` and is `duplicate`.

The client never shows a message as sent before `drained`; while New or Cloning, the thread shows it under a "Will send when the clone finishes" line, and a failed clone keeps it there with Retry clone beside it. Stop while Cloning deletes the session and discards the message after a confirm.

### Repo picker

A popover above the chip (a sheet on phone) with one search field, "Search GitHub or paste a link".

- **Recent**: projects from Home, with chat counts, matched locally.
- **GitHub**: `GET /api/repos?q=` on Home, which calls GitHub's repository search through the proxy with the stored token, so it reaches every repo the token can see. Rows show owner/name, a `private` tag, the default branch and when it was last pushed. Debounced; a spinner on the label while a search is in flight; the last answer stays while the next loads.
- A typed `owner/repo` or a pasted GitHub link is accepted as-is without a search; the create fails later with the clone error if it does not exist.
- GitHub token `missing` or `refused`: the GitHub group is one line, "Connect GitHub in Settings".

## Run view

The thread's density follows Codex desktop: one line per tool, output only where it matters, cards only for what the owner acts on.

| Element       | Shape                                                                                                                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Work log head | "Worked for 1m 12s" with a chevron, then "6 steps · 2 files"; on phone the log is collapsed once the turn settles so the answer is near the top; on desktop it collapses once the answer has been seen                                                        |
| Explore       | Reads and searches fold into one row, "Explored 4 files, 2 searches"                                                                                                                                                                                          |
| Edit          | "Edited `path`" with a diffstat on the right                                                                                                                                                                                                                  |
| Exec          | "Ran `cmd`" with the backend chip (`container` or `serve :port`) and duration; while running, the last three output lines inline; after, the last line, or the failing line in the danger colour with "exit 1" and "Show all N lines"                         |
| Capture       | "Captured `url`" with the image count; the image lands in the attachments grid                                                                                                                                                                                |
| Ask           | A tool row "Asked you" with the `?` mark, and the decision card after the log                                                                                                                                                                                 |
| Preview card  | Thumbnail, URL, status and uptime, the command, Open (panel on Preview), Screenshot, Restart, Stop preview; `failed` shows the reason and Restart; `stopped` shows Restart only; one column on phone                                                          |
| Changes card  | As `design.md`: files with diffstats, Review opens the panel                                                                                                                                                                                                  |
| Ship card     | After the answer when `ui.ship` is offered: branch → base, `diff`, the last run line, editable PR title, Ship, Edit description, `⌘⇧S`; reads "Push update" when the offer is `update`; Ship opens the same review surface as the header button and the inbox |
| Turn end      | "Worked for 1m 12s · 6 steps · 2 files · model"                                                                                                                                                                                                               |

The side panel gains **Preview**: a URL bar with the status dot, Refresh preview, screenshot to chat, open in a tab, and the frame. On phone it is the fourth tab of the panel screen.

## Session states

Additions to the table in `design.md`; existing rows are unchanged except where noted.

| State                               | Row                                                 | Header                | Thread                                 | Composer                                       | Inbox                                |
| ----------------------------------- | --------------------------------------------------- | --------------------- | -------------------------------------- | ---------------------------------------------- | ------------------------------------ |
| Waiting on you                      | Amber `?`, slot "Asked you"                         | Pill "Waiting on you" | Live decision card with the amber ring | "Answer, or say something else…"; sends Answer | Asked-you card (Blocked)             |
| Running a turn                      | As before; a reachable preview lights the tab's dot | As before             | Preview card follows `preview.status`  | As before                                      | Preview-ready card (Ready to review) |
| Ready or Settled, `ui.ship` offered | Slot shows `diff`                                   | Ship or Push update   | Ship card after the answer             | As before                                      | Ready-to-ship card (Ready to review) |
| PR open                             | `#12`                                               | PR number, no Ship    | As before                              | As before                                      | None                                 |
| Error                               | As before                                           | As before             | As before                              | As before                                      | Failed card, same button (Blocked)   |

## Build order

Each step is usable alone and the next builds on it. Every step touches the backend; the published fields a step reads are named with it.

1. **Create and send reliably.** The composer on `/new` with repo, model and first message following the creation sequence; the same composer in chat with the state-dependent placeholder, send label and disabling; Stop; the recovery buttons as the inbox will reuse them. Backend: create-with-model and staged files, `GET /api/repos`.
2. **See the work and ship it.** Tool rows, exec output rules, the Changes card, the Ship card and the review surface, through to the PR link in the header. Backend: the transcript shape from chunk 4; published `diff` and `lastRun`.
3. **Preview.** The `preview` record with its four statuses, the Preview tab and card, Refresh, Restart and Stop preview, screenshot to chat, the preview origin. Backend: serve mode from chunk 4.
4. **Ask and answer in the thread.** The `ask` tool, `asked`/`answered` events, `waiting` in `view`, the answer endpoint with first-answer-wins, the decision card, the composer's Answer mode, Stop while parked, recovery. Backend: the `docs/model.md` additions above.
5. **Needs you.** Sidebar buckets and counts, the Needs-you row, the inbox page with Blocked and Ready to review, provider-specific sign-in cards, "Continue affected chats", Later and Dismiss. Backend: the published summary, Later on Home.
6. **⌘K and density polish.** The command bar with the Send row, phone sheet, collapsed logs, keyboard shortcuts.

## Decisions

Recorded here because they settle questions the first draft left open; the owner set the defaults.

1. **Later** on a Ready-to-ship card syncs across devices. It is preference data on Home keyed by the diff it hid, never a session state, and it expires at the next turn.
2. The **ask tool** is offered to every model. The system prompt says to ask only for a decision that blocks the work, never for confirmation.
3. **Unread** has its own quiet count on the inbox heading and in ⌘K. It never adds to the Needs-you count.
4. A **⌘K send** opens the target chat showing the message as accepted or queued; it does not stay on the current page.
5. **Sign-in cards** are one per provider, listing the affected chats. Each failed chat keeps its own Failed card until it resumes, so the owner can see which chats will continue.
