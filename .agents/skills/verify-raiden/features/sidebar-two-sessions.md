# Sidebar: two sessions

The sidebar lists every session from the Home object, grouped by repo, and stays live: a new
session and its generated title reach every open browser through the read-only list socket
`/api/live`, never through a reload, and no frame ever moves a row back.

## Behaviors

- S1: a session started from the composer (repo typed in the composer bar, first message,
  Enter) lands on `/s/<id>`; another browser already on `/` shows its row without reloading.
  On desktop the composer is on `/` and `/new`; the sidebar `+` opens `/new`.
- S2: after the first turn settles, the Session asks the model for a title and Home sets it
  once; every open sidebar replaces the muted first prompt with the title, without a reload.
- S3: two sessions on the fixture repo sit in its fold; clicking a row opens that session's chat and
  marks the row `aria-current="page"`.
- S4: the same session open in two browser contexts streams a follow-up to both; both end with
  the same answer.
- S5: below 768px, one screen at a time (`docs/ui/design.md`): `/` is the session list alone,
  the sidebar `+` opens the composer on `/new`, and `/new` and a session hide the list and show
  a back button that returns to `/`.
- S7: the title call never holds a later row back: when a second turn starts the moment the
  first one settles, its `running_turn` row reaches the list socket before the title does.
- S6: across every list frame for the run's sessions, a row's `rev` never goes down and a set
  title never goes back to null; folding the frames reversed and doubled through
  `src/protocol/list.ts` gives the same rows as folding them in order, and `GET /api/sessions`
  agrees.

## User entry points

- A browser on `/` (sidebar; desktop also shows the composer), `/new` and `/s/<id>`.
- HTTP: `POST /api/sessions` with `Idempotency-Key` and `{ id, repo, text }`;
  `GET /api/sessions` for the listing.
- WebSocket: `/api/live`, read-only `row` frames carrying the whole row.

## Drive

1. `11 list-new-row-live`: a Node list socket opens first. Browser A starts an alpha session on
   the fixture repo from `/`; browser B opens `/`, waits for that row, and sets a page flag. A clicks the
   sidebar `+` and starts a beta session on the fixture repo. Expect B to show the beta row with the flag
   still set, and the Node socket to hold both rows.
2. `12 list-title-live`: wait in B for both rows' `.title` to lose `data-untitled`. Expect two
   non-empty titles, the flag still set, and titles on the Node socket.
3. `13 sidebar-two-sessions`: in A, check both rows sit in the fixture's fold, click alpha, then
   beta. Expect each chat to show only its own first message. Writes `sidebar-desktop.png`.
4. `14 chat-two-contexts`: A and B both open alpha; A sends a follow-up. Expect both to show
   two user messages and the same last answer.
5. `15 phone-layout`: a 390×844 touch context opens `/`, taps `+`, then back, then the alpha
   row, then back. Writes `sidebar-phone.png`, `new-phone.png` and `chat-phone.png`.
6. `16 list-turn-not-behind-title`: create a gamma session on the fixture repo over HTTP, wait on the Node
   socket for its untitled `settled` row, submit a second message at once, then wait for a
   higher rev and a title. Expect the first `running_turn` frame past the settled rev before
   the first titled frame.
7. `17 list-no-rollback`: the S6 checks over the frames the Node socket recorded.

## Proof

`11-list-new-row-live.json` and `12-list-title-live.json` hold the ids, the no-reload flag and
each row's rev, title and state as the socket saw it; `13-sidebar-two-sessions.json` holds the
fold counts and both chats' user messages; `14-chat-two-contexts.json` holds both replies;
`15-phone-layout.json` holds what was visible on each phone route;
`16-list-turn-not-behind-title.json` holds gamma's frames in arrival order;
`17-list-no-rollback.json` holds the in-order, scrambled and fetched rows and any backward frame.

Scratch breaks seen red: with `src/ui/sessions.tsx` ignoring live list frames, `10` failed
waiting for the beta row in browser B; with `Home.title` not broadcasting, `11` timed out on
`data-untitled`; with `groups` filing rows under the other repos, `12` hit four copies of one
row; with `src/ui/live.ts` applying only the first snapshot, `13` never saw the second answer;
with the phone rule that hides `.sidebar` on the chat route removed, `14` recorded
`chatting.sidebar: true`; with the rev guard dropped from `merge`, `16` folded alpha back to
`rev: 0, new` while the in-order fold held `rev: 5, settled`.

## Gotchas

- Titles come from the same Workers AI model as the turn, so S2 needs the remote AI binding.
  A failed title call leaves the first prompt showing and fails step 12, never a stub title.
- The sidebar shows `data-mark="unseen"` for a settled row whose rev is newer than the one this
  browser last opened (localStorage); a fresh context sees every settled row as unseen.
- Rows only reach the list once Home has them. Every session is now created through Home and
  bound to a repo; a name only ever pinged (steps 03 to 06) has no Home row and no sidebar entry.
- Home's tables have no migrations before its first release. Local state from an older schema
  (for example `creates` without `body`) makes every `POST /api/sessions` answer 500 and steps 11
  to 17 time out on `/s/<id>`; move `.wrangler/state/v3/do/raiden-Home` aside and rerun.
- Steps 11 to 17 run in both modes. On `--stage dev` they create alpha, beta and gamma rows on
  the fixture repo in the stage's Home, which stay: nothing deletes a session yet. Older
  `verify/alpha-*` rows from before repos were cloned are adopted as clone-failed sessions
  ([edit-to-pr](edit-to-pr.md) R7).
