# State model

> Ship was removed (`docs/decisions.md`, "Ship was removed"). The agent pushes and opens pull requests with `git` and `gh` and links one with `link_pr`; the `ship` names below now mean a pull's hand-off, and there is no Ship button.

The states a session and Home can be in, who owns each one, and which transitions are legal. The pure code is `src/session/state.ts` (schemas) and `src/session/fold.ts` (`fold`, `decide`, `view`, `owed`, `reconcile`, `publish`, `keep`, `invariants`); `src/session/fold.test.ts` runs every scenario below that does not need a real DO. Invariants I1–I6 are the ones in `docs/plan.md`. Harness facts are measured in `docs/spikes/s2-harness.md`; container facts in `docs/spikes/s1-container.md`. Library citations are to agents 0.34.0, `@cloudflare/computer` 0.11.4 and `@earendil-works/pi-durable` 1.6.0.

## Owners

Raiden stores only facts no library records. Turn state belongs to pi-durable and is read, never copied.

| State                                           | Owner                                             | Stored in                                                                                                                   | Raiden reads it as              |
| ----------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Turn running, queued input, partial text        | pi-durable                                        | `docs["pi.live"].run`, `.generation`, `pi.inbox` (Session SQLite)                                                           | `Observed.busy`                 |
| Turn failure                                    | pi-durable                                        | `docs["pi.live"].runFailure` (`detail` is user-facing); op ends `unanswered` + reason                                       | `Observed.failure` (= `detail`) |
| Turn answered                                   | pi-durable                                        | transcript entries (`pi.assistant`), op status `done`                                                                       | `Observed.answered`             |
| Submit dedupe                                   | pi-durable                                        | `requestId` = `operationId`, same SQLite as the transcript                                                                  | `PiReceipt.accepted`            |
| Uncommitted files                               | Checkout (container, last save in Session SQLite) | the saved tree vs its HEAD                                                                                                  | `Observed.changes`              |
| Commits not on the remote branch                | Checkout                                          | the saved head vs `base`                                                                                                    | `Observed.ahead`                |
| Binding, clone, prompt, turns, lock, ship, pull | Session (raiden)                                  | `events(seq, at, src, kind, op, data)`, folded by `fold` (scotty `log.ts:19-65`); a row that does not decode fails the open | `State`                         |
| Command keys                                    | Session (raiden)                                  | `State.keys`, folded from the same log                                                                                      | `decide` → `duplicate`          |
| Published row and its ack                       | Session (raiden)                                  | `published(rev, ui, acked)`, one row                                                                                        | `publish` → `Published`         |
| Owed host work                                  | agents `Lifecycle`                                | one fixed-id row in `cf_agents_jobs` (`dist/lifecycle-CB5Dmtrt.js:444`)                                                     | derived: `owed(state)`          |
| Session list row                                | Home                                              | `sessions(id, repo, prompt, title, rev, ui, updated)`; `prompt` is the first line of the first message, at most 120 chars   | projection pushed by Session    |
| Project, logins, keys                           | Home                                              | `projects`, `vault_logins`, `vault_secrets`, `vault_keys`                                                                   | Home RPC                        |
| Uploaded and captured files                     | R2 `FILES`                                        | `sessions/<session>/<file>`: bytes, content type, `name` metadata; the transcript holds only `<raiden-file>` tags           | tiles via `readFiles`           |

`Observed` is passed into `decide` and `view`, so a guard always reads pi's live value and the checkout's last save. pi reports `busy` only after it starts the run, so `busy` alone lags a submit. A submit therefore logs `submitted{operationId}` in the same synchronous block as its `decide`, before it reads the request body or calls pi; `ready.turns` holds that id until `turn_ended`, which the Session appends when pi's `wait(operationId)` settles (or at once if the body is bad). A Ship decided after the submit sees the turn and answers `refuse:busy`. No separate mutex is held.

## Session statechart

`State = { keys, phase }`. Lock and ship exist only inside `ready`, so a pulled, cloning or deleted session cannot hold a lock or a ship in flight.

| Phase          | Fields                                                                             | Meaning                                                  |
| -------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `new`          | —                                                                                  | DO exists, nothing bound                                 |
| `cloning`      | repo, branch, prompt?, attempt ≥ 1                                                 | Clone in the container through `GithubProxy` in progress |
| `clone_failed` | repo, branch, prompt?, attempt, reason, retryable                                  | Clone ended without a tree                               |
| `ready`        | repo, branch, prompt?, defaultBranch, base, turns, `lock`, `ship`, pr?, recovering | the checkout is the file authority; turns may run        |
| `pulled`       | repo, branch, defaultBranch, base, pr?, pull, machine, importing?                  | A laptop holds the session; the cloud is read-only (I6)  |
| `deleted`      | purged                                                                             | Terminal; the purge job removes the rest                 |

- `prompt{text, operationId}`: the first message, sent with `create`. It waits through the clone and through a failed clone; `drained` clears it once pi accepts it. Delete drops it.
- `base`: the last head the cloud knows is on the remote branch (clone head, a shipped head, a pull's head, a pushed head).
- `defaultBranch`: the branch the clone checked out before branching, recorded in `cloned`; ship opens its PR against it.
- `turns`: `operationId`s of turns accepted but not yet ended: added by `drained` and `submitted`, removed by `turn_ended`.
- `lock`: `free` · `exec{exec, command}` (a container command, until its changes are saved) · `commit{ship, machine?}` (ship's git commit; `machine` marks a pull). Both holders are exclusive.
- `ship`: `idle` · `pushing{ship, head, machine?}` · `failed{ship, reason}`. "Committing" exists only as `lock.commit`.
- `recovering`: set by `woke` when the DO restarts with a run, a lock or a push live, cleared by `recovered`.
- `importing{key, hash}`: a CLI push is being imported into this DO's transcript.

## UI states

`view(state, observed)` is the only source of the pill. In `ready`, the first matching row wins.

| UI state (design)         | Derived from                                                                  |
| ------------------------- | ----------------------------------------------------------------------------- |
| New                       | `new`                                                                         |
| Cloning                   | `cloning`                                                                     |
| Error (clone)             | `clone_failed`; button Retry clone                                            |
| Pulled down               | `pulled`, names `machine`; button Take back (`reclaim`)                       |
| Deleted                   | `deleted`                                                                     |
| Resuming after a redeploy | `ready` ∧ recovering                                                          |
| Running a command         | `ready` ∧ lock `exec`; shows `command`                                        |
| Running a turn            | `ready` ∧ (busy ∨ prompt waiting ∨ turns non-empty)                           |
| Handing off               | `ready` ∧ (lock `commit` ∨ ship `pushing`), for a pull                        |
| Error (run)               | `ready` ∧ failure: `sign_in` ("Provider is not configured"), `blocked` (HTML) |
|                           | → "ChatGPT blocked this request", else `run`; Sign in again or Retry turn     |
| Error (ship)              | `ready` ∧ ship `failed`: a pull's hand-off failed                             |
| PR open                   | `ready` ∧ pr ∧ ¬changes ∧ ¬ahead; shows the linked PR's number and status     |
| Settled                   | `ready` ∧ answered                                                            |
| Ready                     | `ready` otherwise                                                             |

The sandbox chip is container status, not session phase, and is not modeled here. It reads `GET /api/sessions/<id>/sandbox` (`running`, and each dev server's port, command, `serving` or `stopped`, and last 40 output lines) after each settled tool call and each phase change: off, on, or a command running. The app shows it in Status and has no Stop or Restart; settling the row turns the sandbox off (`docs/decisions.md`). `raiden sandbox <id> stop|restart` goes through `decide` as `sandbox`; both destroy the container.

## Transitions

Every event is appended to the log by the host, then folded. An event whose guard fails folds to the same state; `fold.test.ts` checks 37 such cases.

| Event            | Trigger (writer)                          | Guard                                                                                                                                 | Effect                                           | Protects    |
| ---------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ----------- |
| `created`        | `create` command                          | `new`                                                                                                                                 | `cloning`, attempt 1, prompt kept                | one binding |
| `cloned`         | clone job                                 | `cloning`                                                                                                                             | `ready`, base = head, defaultBranch, prompt kept | I1          |
| `clone_failed`   | clone job                                 | `cloning`                                                                                                                             | `clone_failed`, prompt kept                      | —           |
| `clone_retried`  | `retry_clone` command                     | `clone_failed` ∧ retryable                                                                                                            | `cloning`, attempt + 1                           | —           |
| `drained`        | drain job, after pi accepts the prompt    | `ready` ∧ prompt with the same `operationId`                                                                                          | prompt cleared, id added to turns                | I1, I3      |
| `submitted`      | `submit` command, before pi is called     | `ready` ∧ not pulling ∧ id not in turns                                                                                               | id added to turns                                | ship busy   |
| `turn_ended`     | pi `wait(operationId)` settles; bad body  | id in turns                                                                                                                           | id removed from turns                            | ship busy   |
| `exec_started`   | container tool, before push to container  | `ready` ∧ lock free                                                                                                                   | lock `exec{exec, command}`                       | I2          |
| `exec_ended`     | container tool, deadline job or reconcile | lock `exec` with same id                                                                                                              | lock free                                        | I2          |
| `ship_started`   | `ship` or `pull` command                  | `ready` ∧ lock free ∧ not pushing                                                                                                     | lock `commit{ship, machine?}`                    | I2          |
| `ship_committed` | commit job                                | lock `commit` with same key                                                                                                           | lock free, ship `pushing` (keeps machine)        | I2, I5      |
| `ship_opened`    | push job, after push + PR                 | ship `pushing` with same key ∧ no machine                                                                                             | ship idle, pr set, base = pushed head            | I5          |
| `ship_failed`    | commit or push job, or reconcile          | lock `commit` or `pushing` with same key                                                                                              | lock free, ship `failed`                         | I2, I5      |
| `pulled`         | push job of a pull                        | ship `pushing` with same key ∧ machine ∧ lock free ∧ ¬recovering ∧ no prompt                                                          | `pulled{base = head, machine}`                   | I6          |
| `reclaimed`      | `reclaim` (Take back on the web)          | `pulled` ∧ ¬importing                                                                                                                 | `ready` at base                                  | I6          |
| `push_started`   | `push` from the CLI                       | `pulled` with the same pull ∧ ¬importing                                                                                              | importing `{key, hash}`                          | I6          |
| `pushed`         | import job, done                          | importing with the same key                                                                                                           | `ready` at the pushed head                       | I6          |
| `woke`           | `onStart`, after pi's watch opens         | `cloning` → `cloning`, attempt + 1 (`clone_failed{interrupted}` after the third); `ready` ∧ (busy ∨ lock held ∨ pushing) → recovering |                                                  | I1, I2      |
| `recovered`      | reconcile job, done                       | `ready` ∧ recovering ∧ lock free                                                                                                      | recovering false                                 | I2          |
| `deleted`        | `delete` command                          | not `deleted`                                                                                                                         | `deleted{purged: false}`                         | terminal    |
| `purged`         | purge job, done                           | `deleted` ∧ ¬purged                                                                                                                   | purged                                           | —           |

`decide(state, observed, command)` answers each command with `go` (hand to pi or the checkout), `append` (events to log), `duplicate`, `wait`, or `refuse{reason}`. In `deleted`, `delete` is `duplicate` and every other command is `refuse:deleted`. Elsewhere:

- `submit` (also continue and steer): `ready` and not pulling → `append submitted`, or `go` when the id is already in turns; pi dedupes by `operationId` and queues when busy. While a ship writes, commits or pushes it queues and runs after the ship. While a pull commits or pushes → `refuse:locked`. `pulled` → `refuse:pulled`; otherwise `refuse:not_ready`.
- `stop`: `ready` → `go` (pi `abort`, `dist/harness/pi/index.d.ts:411-415`). `set_model`: `pulled` → `refuse:pulled`, else `go` (`setModel`, `:422`).
- `write` (file tools): lock free → `go`; held → `wait`.
- `exec`: lock free → `append exec_started`; held → `wait`.
- `serve`, `preview`: lock `exec` → `wait`, else `go`. `sandbox{stop|restart}`: lock `exec` → `refuse:locked`, else `go`.
- `ship` and `pull`: key seen → `duplicate`; busy, a prompt waiting or a turn in `turns` → `refuse:busy`; lock held, pushing or recovering → `refuse:locked`. A ship with ¬changes ∧ ¬ahead → `refuse:no_changes`; a pull carries the session down even when clean. Both append `ship_started`; a pull carries `machine`. A second pull key while pulled → `refuse:already_pulled`.
- `create`: same repo and branch → `duplicate`, another → `refuse:conflict`. `retry_clone`, `reclaim`, `push`: key seen → `duplicate`.
- `reclaim`: not pulled → `refuse:not_pulled`; importing → `refuse:locked`.
- `push`: while `ready`, or with a pull key that is not the current pull → `refuse:stale` (Take back fences the laptop). While importing, the same hash → `duplicate`, another → `refuse:locked`.
- `delete`: always `append deleted`.

`invariants(state)`: no command key is applied twice; a commit never holds the lock while another ship pushes. The generated test also asserts the guards below after every step.

## Host jobs

Raiden writes no alarm code. `owed(state)` lists the work a state still needs: `clone`, `drain` (prompt waiting), `exec_deadline` (lock `exec`), `commit` (lock `commit`), `push` (ship `pushing`), `reconcile` (recovering), `import` (importing), `purge` (deleted, not purged). The Session registers as a Lifecycle participant (`Lifecycle.use` takes many, `dist/lifecycle-CB5Dmtrt.js:1066-1083`) and, after each append, keeps one host job with a fixed id queued while `owed` is non-empty (`lifecycle.jobs.push`, `lifecycle-CB5Dmtrt.js:1208`; options in `capability-runner-uFOdSANC.d.ts:65-108`). `onJob` (`capability-runner-uFOdSANC.d.ts:439`, dispatched at `lifecycle-CB5Dmtrt.js:1462-1465`) runs each owed job and appends its result, so a DO restart resumes every one of them with no raiden alarm. Each job is idempotent against its own event: the commit and push jobs check the remote ref, the import job checks the pull id and hash.

`exec_deadline` doubles as the exec timeout: when it fires and the same exec still holds the lock, the host runs the finalizer below. After each append that leaves work owed, the host pulls the queued job forward to now only when it was waiting on a future `exec_deadline` time the host set; any other future job keeps its time.

## I2: the checkout lock

A session's only working tree is in its container (`docs/decisions.md`, Checkout). In this section and in `formal/`, the exec tools' `push` is waking the checkout before a command and `pull` is saving it after one (`src/session/box.ts`); a runner's push and pull still copy files. The lock keeps one command at a time, and keeps file tools and ship's commit out while it runs, so a save never holds half of two changes:

1. One lock per Session. Exclusive holders: a container command, held until its changes are saved, and ship's git commit (for a ship or a pull). Shared holders: file-writing tools. Read-only tools take nothing.
2. Direction: **writers wait for the command, never the reverse.** A shared writer waits while an exclusive holder holds the lock; an exclusive holder waits for in-flight shared writes to drain. The lock is the folded `ready.lock`: a writer tool asks `decide(write)` and gets an error result while it is held. The container tool keeps that error result rather than a waiting form: pi runs it alone (`executionMode: "sequential"`), so no shared write is in flight when it takes the lock.
3. The exclusive hold is durable: `exec_started` / `ship_started` are logged before the container push or commit, so a restarted DO still sees the lock.
4. The container tool is `replay: "unsafe"` and `executionMode: "sequential"`, so pi never reruns it and never runs a write beside it in the same round.

**Exec finalizer.** One routine ends every container command: on normal exit, on error, on the tool's abort signal (`stop`, pi-durable `dist/types.d.ts:241`), on `exec_deadline`, and in reconcile. It calls `killExec` (`dist/index.d.ts:302`) if the command may still run, calls `pull()` once, logs `exec_ended{pulled}` if the changes were saved and `exec_ended{lost}` on any error. For a runner or a Box the pull copies files back and can fail with `ESYNC_LOST` (`dist/index.js:8424`). The container tool runs it after a normal exit too: `withPostPull` (`dist/index.js:7584`) records a failed post-command pull as pending instead of throwing, and the next pull that completes would apply that old copy over any write made since. So on `lost` the finalizer destroys the container (dropping the pending changes, `ESYNC_LOST` on the next pull) before it logs `exec_ended{lost}`; only then can a writer go. `formal/Sync.tla` found that path (release right after the stream, then a write, then a failed command whose settle pull lands) and checks the fix; `.agents/skills/verify-formal-sync` runs it. When the settle pull runs past `SETTLE` it is aborted through its signal, the container is destroyed, and the pull is awaited before `exec_ended{lost}`, so no block fetched before the destroy lands after the lock is free (`formal/SyncAbort.cfg` is the shape before this). That wait is itself bounded by `SETTLE`: a pull that never ends after the destroy would otherwise hold the lock forever, and with its container gone it can only fail with `ESYNC_LOST`. The `exec_deadline` job kills a command still running at `DEADLINE`; if its stream has not ended `GRACE` later, the job claims the settle from the stuck tool call, settles, destroys the container and logs `exec_ended` itself. The tool call's own finalize then finds the settle claimed and returns without touching the container; a second `exec_ended` for the same id folds to the same state and is not logged. If the finalizer itself throws, the lock stays held and the same job settles it. The tool result says what happened and the model decides whether to rerun.

**One chain.** `take` (the container tool's `exec_started`), each serve start and each preview push run through one promise chain (`exec.ts` `lockHost`, the shape of computer's `#serialize`, `dist/index.js:8543`). A push checks `decide(serve|preview)` and lands inside one link, so `take` waits for a push that passed its check. Each push in the chain is bounded by `SETTLE`: one that has not landed by then destroys the container and ends the link, so a hung push cannot block every later container command; the preview answers 503 and serve refuses, both saying the container restarted; before the chain, `take` could run between the check and the push and the push landed under a live command (`formal/SyncChain.cfg`, `NoPushUnder`). Ship and file writes stay refused while the lock is `exec`.

**DO restarts mid-lock.** pi resumes its own run through `Lifecycle.install(this).use(harness)` with no raiden code (S2 Q2). Raiden reconciles only its own records; `reconcile(state, outcome)` is the pure list of events it must append:

1. `onStart` logs `woke{busy}` once pi's watch is open, then follows each id in `turns` until pi settles it; `recovering` turns on if a run, a lock or a push is live.
2. Lock `exec`: the finalizer, then `restart()` the container (`backends/container/index.js:720-726`), which also kills any `serve` process. Lock `commit`: `owed` lists `commit` ahead of `reconcile`, so the commit job reruns first (it checks the remote ref, so a commit that landed is not made twice) and the ship goes on to `push`; reconcile's `ship_failed{interrupted}` applies only if the lock is still held when it runs. Ship `pushing`: no event; the `push` job re-drives the push and PR lookup, both idempotent.
3. Log `recovered`. Writes from pi's resumed run wait on the durable lock until then, so no write lands under a container copy. The test checks that for every reachable state and both outcomes, `woke(true)` plus `reconcile` ends with recovering off and the lock free.
4. The container tool call that was cut returns "interrupted and may have partially run" to the model, and the op settles `done` (S2 Q2). That is I1's step in flight.

## Serve mode

A dev server for previews and screenshots (`localhost:5173` in the design flow) is a `serve` command, not an `exec`:

- It takes no lock. Before it starts, the host wakes the checkout. `serve` waits while a container command runs.
- Files a serve process writes (build output, caches, generated code) are in the same tree; the next save has them. The tool description and every serve tool result say so.
- A preview or screenshot answers 503 when the container is stopped; it never starts one. Each (session, port) has its own preview origin, `<label>-<port><PREVIEW_SUFFIX>` with label the first 16 hex characters of the SHA-256 of the session id, never the app host; every path on it goes to that container port. Ports are 1024–65535 except 8080.
- Preview access: the app asks `POST /api/sessions/<id>/preview-link/<port>` and gets a link to the preview origin carrying a token signed with a key derived from the Worker secret `PREVIEW_SECRET`, good for 5 minutes. The Worker checks the host, the token or cookie, and that both name the same session and port, before it calls `getByName`; the Session checks again before `lifecycle.start()`. The Session spends the token's nonce once in `preview_spent` and answers a host-only `__Host-raiden_preview` cookie signed with a second derived key, good for 12 hours, redirecting without the token; a spent token is refused unless the browser already holds the cookie. A preview request whose `Sec-Fetch-Site` is `same-site` or `cross-site` and that is not a navigation is refused. The app host refuses any `/api/` request whose `Sec-Fetch-Site` is `same-site` or `cross-site` or whose `Origin` is not its own, so a preview page cannot call the app with the owner's Access cookie. Each preview serves from its origin's root, which the serve tool passes as `$PREVIEW_BASE` (`/`).
- `node_modules` is never saved, so a container restart loses it. Serve checks the command's directory: a `package.json` with no `node_modules` refuses the start and tells the agent to run `npm install` with the container tool first, so a restart never leaves a dev server dying on missing packages.
- Serve waits up to `SETTLE` for the port to answer or the process to exit. An exit is reported as "never answered: the server exited N" with its last output lines, so the agent sees why instead of "does not answer yet".
- Serve processes are not in the log. The container tool keeps each port's server in memory: `serving` from start until its process exits or the container is destroyed (reconcile, a lost settle, the deadline job, the sandbox chip), then `stopped`, keeping the last 40 output lines. Its output is drained as it runs; each kept line is cut at 400 characters. A second `serve` on the same port kills the first. A DO restart forgets them; `/sandbox` then lists none. The preview pane shows a stopped server's tail and "Dev server stopped; ask raiden to restart it." instead of the frame.
- Deploy-only, like every container path: local dev has no containers.

## First prompt and delete

- `create` carries the first prompt. It stays in the phase through the clone, a failed clone and a retry; nothing reaches pi without a tree (I1). The `drain` job submits it with its `operationId` once `ready`; a resend after a dropped socket is deduped by pi. Until `drained`, the session counts as running a turn, so ship and pull answer `refuse:busy`.
- `delete` is terminal. The `purge` job runs the exec finalizer if a lock is held, aborts the run, destroys the container, removes the save, transcript and R2 objects, removes the Home row, then logs `purged`.

## Pull and push (I6)

- `pull` runs ship's commit and push with `machine` set and opens no PR. `pulled` lands only when that push succeeds, so the laptop always starts from a remote head that holds every cloud change. A failed push leaves the session in the cloud with Error (ship).
- `push` from the CLI imports into the **same** Session DO. `push_started` records the pull id and the payload hash; the `import` job converts with the S3 `cliId ↔ entryId` map (`docs/spikes/s3-session-convert.md:92`), keyed by pull id and hash, so a retried import writes nothing twice; `pushed` returns to `ready` at the pushed head.
- Take back (`reclaim`) is refused while an import runs, and after it every push for that pull is `refuse:stale`.

## Published row

Session publishes `Published{rev, ui}` to Home. `publish(last, ui)` bumps `rev` only when `ui` changes. Home stores a row through `keep(stored, incoming)`, which keeps the higher `rev`, so a late or repeated push never rolls a row back. Session records the acked `rev`; on wake it re-pushes the row if it is unacked, and while a push has failed it keeps the fixed-id `publish` host job queued, which re-pushes with backoff until Home acks.

## Images

A user message with images is stored as one pi-durable record in a `TEXT` column (pi-durable `migrations.js:26-31`), and a DO row holds at most 8 MB (Cloudflare Durable Objects limits page). pi-durable fits each image to 2000 px and 4.5 MiB (`tools/image-processor.d.ts:3-10`), so several images can still exceed the row. Raiden fits the message's images to one total under the row limit after base64, and keeps originals in R2. pi-durable's comment at `storage/sqlite/statements.js:67` says 2 MB; the measured platform limit is the 8 MB row.

- Budget (`src/files/media.ts`): at most 4 images and 4 files a message, text at most 200,000 chars, and the images share 6 MiB of base64 (`limitsFor(n)` gives each `min(4.5 MiB, 6 MiB / n)`). `src/files/fit.test.ts` is the property: random noise PNGs up to 2600x2000, four at a time beside the longest text, always fit, and the stored JSON row stays under 8,000,000 bytes.
- Flow: the composer uploads each file to `POST /api/sessions/:id/files` first (raw body, streamed to R2 with its Content-Length; images up to 20 MiB, video up to 95 MiB), then submits `{ text, files: [id] }`. The Session reads the originals back from R2, fits the images, and submits text plus `ImageContent` to pi. A file id the session doesn't have refuses the submit with 400 and ends the turn it opened.
- The message text carries one `<raiden-files>` block: a `<raiden-file kind file type name/>` tag per file plus the fit notes. The transcript strips the block and turns the tags into tiles; the files are served from `GET /api/sessions/:id/files/:file` with byte ranges.
- Video never reaches the model: the block says so in a note. A recorded clip is a video file like any other.
- Upload reads an image's header before storing it (`src/files/header.ts`): a header it can't read refuses with 415, and one over 16 megapixels (4096x4096) refuses with 422, so decoding never nears the Durable Object's 128 MB. A byte range the file can't satisfy answers 416.
- Any failure while the Session reads a submit's body or files answers 503 and ends the turn it just opened, so I3 holds. A retried key whose turn pi still holds answers 202 `accepted: false` without reading the files again.
- The `screenshot` tool (`src/browse/screenshot.ts`) names its file from a hash of the session and the tool call id, and reuses the saved PNG when a replayed call runs again (I1), so a replay leaves no orphan object. It shoots through Browser Run `quickAction("screenshot")`, saves the PNG to R2, and returns a tag plus the fitted image, so a screenshot is a tile under the turn. Its `Target` seam maps the URL before the shot; it is the identity for public URLs, and the serve mode above supplies the preview URL.
- No new Session states or transitions: uploads are not in the log, and a submit with files is the same `submit` decision. I1 to I6 are unchanged; files are not covered by I6 pull/push.

## Scenarios

"Pure" rows run in `fold.test.ts` as `decide`/`fold`/`view` traces. "DO" rows need a real Session DO under `wrangler dev`; "deploy" rows need `raiden-dev`. Rows marked † changed after S2.

| #   | Scenario                                         | Path (UI)                                                         | Checks             | Proof                                                          |
| --- | ------------------------------------------------ | ----------------------------------------------------------------- | ------------------ | -------------------------------------------------------------- |
| 1   | Create and clone                                 | cloning → ready                                                   | one binding        | pure                                                           |
| 2   | Clone fails, retry (twice with one key)          | cloning → error → cloning → ready                                 | key once           | pure; DO for partial-tree cleanup                              |
| 3   | Create again, same or other binding              | duplicate / refuse:conflict                                       | one binding        | pure                                                           |
| 4   | Phone and laptop submit together †               | ready → running_turn (second queued by pi, `whenBusy: "queue"`)   | I3                 | pure + DO (S2 Q4 measured)                                     |
| 5   | Retry after a dropped socket †                   | same `operationId` → `accepted: false`, one turn                  | I3                 | pure + DO (S2 Q4, across 5 restarts)                           |
| 6   | Submit while cloning                             | refuse:not_ready                                                  | I1                 | pure                                                           |
| 7   | Turn runs a container command                    | running_turn → running_command → running_turn → settled           | I2                 | pure + deploy                                                  |
| 8   | DO write during a container command              | write and second exec `wait`, ship `refuse:locked`                | I2                 | pure + deploy                                                  |
| 9   | Container killed mid-command                     | running_command → running_turn, `exec_ended{lost}`                | I1, I2             | pure + deploy                                                  |
| 10  | Redeploy mid-turn †                              | running_turn → resuming → running_turn → settled                  | I1, I3             | pure + DO (S2 Q2 measured locally); deploy for real eviction   |
| 11  | Redeploy mid-container-command                   | running_command → resuming (writes wait) → running_turn           | I2                 | pure + deploy                                                  |
| 12  | ChatGPT token lost mid-turn, sign in, continue † | running_turn → error{sign_in} → running_turn → settled            | I4                 | pure + DO (S2 Q3: `model_error`, "Provider is not configured") |
| 13  | Ship opens a PR                                  | shipping → pr_open → settled{ship: update} when changes or ahead  | I2, I5             | pure + deploy (proxy)                                          |
| 14  | Push rejected by the proxy                       | shipping → error{ship} → shipping on a new key                    | I5                 | pure + proxy contract test                                     |
| 15  | Ship while a turn runs                           | refuse:busy                                                       | settled tree       | pure                                                           |
| 16  | Submit while ship pushes                         | shipping, submit queues; a pull's submit `refuse:locked`          | queued             | pure + `ship.test.ts`                                          |
| 17  | Pull while a turn runs                           | refuse:busy                                                       | I6                 | pure                                                           |
| 18  | Pull twice; submit, write, model while pulled    | duplicate, refuse:already_pulled, refuse:pulled                   | I6                 | pure                                                           |
| 19  | Push after Take back and a new cloud turn        | ready → settled, push `refuse:stale`                              | I6                 | pure + CLI e2e                                                 |
| 20  | Push matching the pull                           | pulled (importing) → ready; same hash duplicate, other locked     | I6                 | pure + CLI e2e (S3)                                            |
| 21  | Second tab reconnects †                          | `watch()` snapshot then ops; no transition                        | view is a function | pure + DO                                                      |
| 22  | Exec while ship commits                          | exec `wait` until `ship_committed`                                | I2                 | pure                                                           |
| 23  | Redeploy during the ship commit                  | shipping → resuming → shipping → pr_open (commit reruns)          | I2                 | pure + deploy                                                  |
| 24  | Redeploy during the clone                        | cloning → cloning (attempt + 1) → ready                           | I1                 | pure + deploy                                                  |
| 25  | Pull while ship pushes                           | refuse:locked                                                     | I6                 | pure                                                           |
| 26  | First prompt survives the clone                  | cloning → running_turn → settled                                  | I1, I3             | pure + DO                                                      |
| 27  | First prompt kept through a failed clone         | cloning → error → cloning → running_turn                          | I1                 | pure                                                           |
| 28  | Pull with an undrained prompt under a command    | running_command, pull `refuse:busy`                               | I6                 | pure (minimized from the property test)                        |
| 29  | Dev server and preview beside a container cmd    | serve and preview `wait`, restart `refuse:locked`, then all `go`  | I2                 | pure + deploy                                                  |
| 30  | Pull carries unshipped files                     | shipping (writes wait) → pulled; a PR event for a pull is ignored | I6                 | pure + CLI e2e                                                 |
| 31  | Pull's push fails                                | shipping → error{ship}; same key duplicate, new key ships         | I6                 | pure                                                           |
| 32  | Redeploy while ship pushes                       | shipping → resuming → shipping → pr_open                          | push owed          | pure + deploy                                                  |
| 33  | Stop, then delete                                | running_turn → running_command → deleted; all `refuse:deleted`    | terminal           | pure + DO                                                      |
| 34  | Ship right behind a submit, before pi is busy    | submit `append submitted`, ship `refuse:busy`                     | settled tree       | pure + DO (both requests in flight together)                   |
| 35  | Ship with nothing to ship                        | ready, no Ship button; ship `refuse:no_changes`                   | no empty PR        | pure + DO                                                      |

A property test replays 30 to 80 random steps from 63 commands, host events and observations (padded with observations at both ends, since the integer generator favors its ends), 1000 runs from `new`, `ready` and a pulled session. After every step it checks the invariants, that `owed` is empty exactly when an independent `settled` oracle says so, that reconcile is total, that a turn in `turns` refuses ship and pull, that the view offers Ship exactly when `decide(ship)` appends, that a clean tree never appends a ship, and the guards in the decide list; a final test asserts it reached every phase, lock and ship state (live and recovering), a waiting prompt, a pull's commit and push, an import and both delete states. A second property publishes random UI sequences and delivers the rows reordered and repeated: `rev` never decreases, rises exactly when the UI changes, and Home ends on the last row.

Planted breaks, each seen failing and then reverted (21): `owed` without `drain`; `woke` ignoring a live push; `reconcile` without the commit branch; `pulled` or `ship_opened` without the machine check; reclaim while importing, in `decide` and in `fold`; any push while importing as `duplicate`; `keep` taking the incoming row; `publish` bumping `rev` every call; submit, `serve` or `sandbox` going under their locks; `deleted` not refusing; `cloned` dropping the prompt; `drained` ignoring the `operationId`; ship and pull ignoring a waiting prompt; `working` ignoring `turns`; ship ignoring a clean tree; the offer labelling an open PR "Ship"; `owed` putting `reconcile` before `commit`. In the DO tests, a submit that does not log `submitted` lets a Ship behind it through.

## Home statecharts

**Project** (`projects`): `ready` ⇄ `unreachable`. A failed clone through `GithubProxy` with a 404 or 403 marks it unreachable; the next successful fetch marks it ready. UI: the project group shows a warning.

**Session index row** (`sessions`): the `Published` row above. Home never decides session state.

**ChatGPT login** (device flow in `vault_logins`, tokens in `vault_secrets` row `chatgpt`):

| State         | Trigger to leave                                                                                                                                                                                   | UI                           |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `signed_out`  | `POST /api/models/chatgpt` → `pending`                                                                                                                                                             | Sign in (and the last error) |
| `pending`     | Home's alarm polls every interval: approved → `active`; denied or 15 min → `signed_out{error}`; unreached, 5xx, 429 or `slow_down` → `pending`, interval doubled up to 60 s; Cancel → `signed_out` | code, Open ChatGPT, spinner  |
| `active`      | `modelKey` within 60 min of expiry → `refreshing`; Sign out → `signed_out`                                                                                                                         | signed in                    |
| `refreshing`  | ok → `active` (new tokens); 401, or 400 `invalid_grant`-like → `needs_login`; any other failure → `active` (old token until it expires, then none for that request)                                | signed in                    |
| `needs_login` | Sign in again → `pending`                                                                                                                                                                          | Sign in again                |

`refreshing` is not stored: it is one in-flight promise in Home, shared by every `modelKey` call that finds the token near expiry (single flight). Every request to auth.openai.com gives up after 15 s, so the shared promise always settles and a hung refresh fails one model request instead of holding every ChatGPT turn. A refresh result is kept only if the stored refresh token is still the one it used, so a sign-out or a new login during the refresh wins, and the callers get the new login's token. A poll result is dropped the same way when the device id changed. `afterRenew` in `src/providers/chatgpt.ts` is the pure rule for what a finished refresh does.

The provider's `apiKey.resolve` runs on every model request (S2 Q3, `docs/spikes/s2-harness.md:131`), and it reads the token from Home over RPC each time; Session never caches or stores it. A token saved mid-session applies to the next request and a lost one fails that request with `model_error`. chatgpt.com answered with the 403 HTML page even from local `wrangler dev` (`:132`), so local proves nothing about ChatGPT. Workers AI is the default model until a ChatGPT route works on `raiden-dev`.

**API key** (`vault_keys`): `signed_out` → `testing` → `active` | `signed_out` with the refusal. `testing` is the `PUT /api/models/keys/:vendor` request itself: the test call runs before the write, so a refused key is never stored and `refused` is a response, not a row. Remove → `signed_out`.

**Session model** (pi `docs["pi.agent"].model`): unset (Workers AI default) → chosen by `PUT /api/sessions/:id/model`, which `decide`s `set_model` (refused when pulled), checks the model is offered (400) and its provider unlocked (409), then calls pi `setModel`. A provider that loses its login keeps the choice; the next request fails `model_error` and the composer shows "<name> isn't signed in".

**GitHub token** (`vault_secrets`): `missing` | `active` | `refused`. Used only inside `GithubProxy` (I4, I5).

**Repo catalog** (`GET /api/repos?page=n`, read by the new-chat picker). Home reads the stored GitHub token and asks `api.github.com/user/repos` for one page of 100; the client gets only `owner/repo` names and `nextPage` (I4). Answers: 200 `{repos, nextPage}`; 400 for a page outside 1–100; 409 with no token; 422 when GitHub answers 401, which also marks the token `refused`; 502 for any other GitHub failure. Nothing is stored.

| Picker state | Entered by                             | UI                                                |
| ------------ | -------------------------------------- | ------------------------------------------------- |
| `idle`       | page load                              | known projects only                               |
| `loading`    | first focus or click on the Repo field | "Loading GitHub repositories…", pages appended    |
| `loaded`     | the last page has `nextPage: null`     | filtered list                                     |
| `no_token`   | 409                                    | link to Settings                                  |
| `failed`     | any other refusal                      | message, typing `owner/repo` or a URL still works |

**Deployment** (on the user's Cloudflare account, not in any DO): `raiden init` takes a name from nothing to `deployed` (bucket, Worker, Access app, secrets, local config); rerunning it updates each resource in place. `raiden destroy` takes it back to nothing and fails while a resource remains. The plan `deploy/plan.ts` prints is `create`, `keep`, `update` or `set` per resource. `init` and `destroy` refuse a name whose Worker or Access app raiden does not own (`refusal`, `deploy/plan.ts`).

## Measured in S2

These were assumptions before S2 and are now facts from `docs/spikes/s2-harness.md`:

- `session.submit(text, { operationId, whenBusy: steer|queue|reject, whenIdle, onAbort })`. A duplicate `operationId` returns `accepted: false` for concurrent duplicates, after the op settled, and across 5 hard restarts. Text is not compared, so the client mints one id per user message and reuses it only for retries.
- The live view is `session.watch()`: a snapshot, then ops for `applyImmutable`. Partial text is `docs["pi.live"].generation`; failures are `docs["pi.live"].runFailure.detail`.
- Resume is `Lifecycle.install(this).use(harness)` through the alarm, with no client call. A `replay: "safe"` tool reruns; an unsafe tool's result becomes "interrupted and may have partially run" and the op settles `done`. A cut generation restarts from scratch after about 4 s; up to about 1 s of live text can be lost (`persistWithinMs`).
- An op ends `done` or `unanswered` with a reason such as `model_error`. `retry()` and `parked` are gone; Retry turn is `continue({ operationId })`.
- chatgpt.com answers with a 403 HTML page, locally and from Workers; `runFailure.detail` then holds HTML, which the UI shows as "ChatGPT blocked this request".

Still unmeasured: a deployed eviction (S2 used local SIGKILL), a ChatGPT turn with a real token, and whether `continue` after a `model_error` reruns the same user entry or needs a fresh submit.

## Open questions

1. A submit retried after a pull returns `refuse:pulled` even though pi accepted the first send. The client should treat `pulled` as terminal for that message.
2. (Closed: `sandbox/clone.sh` empties the directory before it clones.)
3. Whether computer's pull-back applies atomically is not known from S1; a crash mid-apply may leave part of a command's changes.
4. Whether one Lifecycle host job per Session survives a deploy that changes the job's id or shape is unmeasured; a fixed id is the plan.
