# State model

The states a session and Home can be in, who owns each one, and which transitions are legal. The pure code is `src/session/state.ts` (schemas) and `src/session/fold.ts` (`fold`, `decide`, `view`, `invariants`); `src/session/fold.test.ts` runs every scenario below that does not need a real DO. Invariants I1–I6 are the ones in `docs/plan.md`. Harness facts are measured in `docs/spikes/s2-harness.md`; container facts in `docs/spikes/s1-container.md`.

## Owners

Raiden stores only facts no library records. Turn state belongs to pi-durable and is read, never copied.

| State                                    | Owner                              | Stored in                                                                             | Raiden reads it as              |
| ---------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------- |
| Turn running, queued input, partial text | pi-durable                         | `docs["pi.live"].run`, `.generation`, `pi.inbox` (Session SQLite)                     | `Observed.busy`                 |
| Turn failure                             | pi-durable                         | `docs["pi.live"].runFailure` (`detail` is user-facing); op ends `unanswered` + reason | `Observed.failure` (= `detail`) |
| Turn answered                            | pi-durable                         | transcript entries (`pi.assistant`), op status `done`                                 | `Observed.answered`             |
| Submit dedupe                            | pi-durable                         | `requestId` = `operationId`, same SQLite as the transcript                            | `PiReceipt.accepted`            |
| Working tree changed                     | Workspace (`@cloudflare/computer`) | Workspace files                                                                       | `Observed.dirty`                |
| Binding, clone, lock, ship, PR, pull     | Session (raiden)                   | `events(seq, at, src, kind, op, data)`, folded by `fold` (scotty `log.ts:19-65`)      | `State`                         |
| Command keys                             | Session (raiden)                   | `State.keys`, folded from the same log                                                | `decide` → `duplicate`          |
| Session list row                         | Home                               | `sessions(id, repo, title, status, updated)`                                          | projection pushed by Session    |
| Project, logins, keys                    | Home                               | `projects`, `vault_logins`, `vault_secrets`, `vault_keys`                             | Home RPC                        |

`Observed` is passed into `decide` and `view`, so a guard always reads pi's live value. Commands run under one Session command mutex (scotty's log semaphore), so a guard that reads `busy` cannot race a submit.

## Session statechart

`State = { keys, phase }`. Lock and ship exist only inside `ready`, so a pulled or cloning session cannot hold a lock or a ship in flight.

| Phase          | Fields                                              | Meaning                                                 |
| -------------- | --------------------------------------------------- | ------------------------------------------------------- |
| `new`          | —                                                   | DO exists, nothing bound                                |
| `cloning`      | repo, branch, attempt ≥ 1                           | Workspace clone through `GithubProxy` in progress       |
| `clone_failed` | repo, branch, attempt, reason, retryable            | Clone ended without a tree                              |
| `ready`        | repo, branch, head, `lock`, `ship`, pr?, recovering | Workspace is the file authority; turns may run          |
| `pulled`       | repo, branch, head, pr?, pull                       | A laptop holds the session; the cloud is read-only (I6) |

Inside `ready`:

- `lock`: `free` · `exec{exec}` (a container command, push → pull-back) · `commit{ship}` (ship's git commit). Both holders are exclusive.
- `ship`: `idle` · `pushing{ship, head}` · `failed{ship, reason}`. "Committing" exists only as `lock.commit`.
- `recovering`: set by `woke` when the DO restarts with a run or a lock live, cleared by `recovered`.

## UI states

`view(state, observed)` is the only source of the pill. In `ready`, the first matching row wins.

| UI state (design)         | Derived from                                               |
| ------------------------- | ---------------------------------------------------------- |
| New                       | `new`                                                      |
| Cloning                   | `cloning`                                                  |
| Error (clone)             | `clone_failed`; button Retry clone                         |
| Pulled down               | `pulled`; button Take back (`reclaim`)                     |
| Resuming after a redeploy | `ready` ∧ recovering                                       |
| Running a container cmd   | `ready` ∧ lock `exec`                                      |
| Running a turn            | `ready` ∧ busy                                             |
| Shipping                  | `ready` ∧ (lock `commit` ∨ ship `pushing`)                 |
| Error (run)               | `ready` ∧ `runFailure.detail`; Sign in again or Retry turn |
| Error (ship)              | `ready` ∧ ship `failed`; Ship again                        |
| PR open                   | `ready` ∧ pr ∧ ¬dirty                                      |
| Settled                   | `ready` ∧ answered                                         |
| Ready                     | `ready` otherwise                                          |

The sandbox chip (container off, starting, on) is container status, not session phase, and is not modeled here.

## Transitions

Every event is appended to the log by the host, then folded. An event whose guard fails folds to the same state; `fold.test.ts` checks 21 such cases.

| Event            | Trigger (writer)                         | Guard                                                                              | Effect                        | Protects    |
| ---------------- | ---------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------- | ----------- |
| `created`        | `create` command                         | `new`                                                                              | `cloning`, attempt 1          | one binding |
| `cloned`         | clone job                                | `cloning`                                                                          | `ready`, lock free, ship idle | I1          |
| `clone_failed`   | clone job                                | `cloning`                                                                          | `clone_failed`                | —           |
| `clone_retried`  | `retry_clone` command                    | `clone_failed` ∧ retryable                                                         | `cloning`, attempt + 1        | —           |
| `exec_started`   | container tool, before push to container | `ready` ∧ lock free                                                                | lock `exec`                   | I2          |
| `exec_ended`     | container tool, after `pull()` or loss   | lock `exec` with same id                                                           | lock free                     | I2          |
| `ship_started`   | `ship` command                           | `ready` ∧ lock free ∧ not pushing                                                  | lock `commit`                 | I2          |
| `ship_committed` | ship job, after commit                   | lock `commit` with same key                                                        | lock free, ship `pushing`     | I2, I5      |
| `ship_opened`    | ship job, after push + PR                | ship `pushing` with same key                                                       | ship idle, pr set             | I5          |
| `ship_failed`    | ship job or wake reconcile               | lock `commit` or `pushing` with same key                                           | lock free, ship `failed`      | I2, I5      |
| `pulled`         | `pull` command                           | `ready` ∧ lock free ∧ not pushing ∧ ¬recovering                                    | `pulled`                      | I6          |
| `reclaimed`      | `reclaim` (Take back on the web)         | `pulled`                                                                           | `ready`                       | I6          |
| `pushed`         | `push` from the CLI                      | `pulled` with the same pull key                                                    | `ready` with the pushed head  | I6          |
| `woke`           | DO constructor                           | `cloning` → `clone_failed{interrupted}`; `ready` ∧ (busy ∨ lock held) → recovering |                               | I1, I2      |
| `recovered`      | wake reconcile, done                     | `ready` ∧ lock free                                                                | recovering false              | I2          |

`decide(state, observed, command)` answers each command with `go` (hand to pi or the Workspace), `append` (events to log), `duplicate`, `wait`, or `refuse{reason}`:

- `submit` (also continue and steer): `ready` → `go`; pi dedupes by `operationId` and queues when busy. `pulled` → `refuse:pulled`; otherwise `refuse:not_ready`.
- `write` (file tools, worker-shell exec): lock free → `go`; held → `wait`.
- `exec`: lock free → `append exec_started`; held → `wait`.
- `ship` and `pull`: key seen → `duplicate`; busy → `refuse:busy`; lock held, pushing or recovering → `refuse:locked`. A second pull key while pulled → `refuse:already_pulled`.
- `create`: same repo and branch → `duplicate`, another → `refuse:conflict`. `retry_clone`, `reclaim`, `push`: key seen → `duplicate`. A push whose pull key does not match the current pull, or that arrives while `ready`, → `refuse:stale`.

`invariants(state)`: no command key is applied twice; a commit never holds the lock while another ship pushes. The generated test also asserts, after every step, that a held lock makes `write` and `exec` wait and `pull` refuse, and that `pulled` refuses `submit` and `write`.

## I2: the Workspace lock

S1 measured that pull-back overwrites a Workspace write made during a container command (`dist/index.js:5198`). Raiden therefore makes the Workspace the only writer while a container holds a copy:

1. One lock per Session. Exclusive holders: a container command, held from the push to the container until pull-back returns, and ship's git commit. Shared holders: file-writing tools and worker-shell exec. Read-only tools take nothing.
2. Direction: **writers wait for the command, never the reverse.** A shared writer waits while an exclusive holder holds the lock; an exclusive holder waits for in-flight shared writes to drain. In memory this is one Effect `Semaphore` of N permits (writer 1, exclusive N).
3. The exclusive hold is durable: `exec_started` / `ship_started` are logged before the container push or commit, so a restarted DO still sees the lock.
4. The container tool is `replay: "unsafe"` and `executionMode: "sequential"`, so pi never reruns it and never runs a write beside it in the same round.

**Container dies mid-command.** The exec call errors. The host calls `pull()` once. Changes that came back are applied and the host logs `exec_ended{pulled}`; `ESYNC_LOST` (`dist/index.js:8424`) logs `exec_ended{lost}` and leaves the Workspace as it was before the command. The tool result says so and the model decides whether to rerun.

**DO restarts mid-lock.** pi resumes its own run through `Lifecycle.install(this).use(harness)` with no raiden code (S2 Q2). Raiden reconciles only its own lock record:

1. The constructor logs `woke{busy}`; `recovering` turns on if a run or a lock is live.
2. Lock `exec`: stop the container command, `pull()` once (computer's fetch cursor is durable, so the pull is at-most-once), log `exec_ended{pulled|lost}`. Lock `commit`: log `ship_failed{interrupted}`. Ship `pushing`: re-drive the push and PR lookup, both idempotent.
3. Log `recovered`. Writes from pi's resumed run wait on the durable lock until then, so no write lands under a container copy.
4. The container tool call that was cut returns "interrupted and may have partially run" to the model, and the op settles `done` (S2 Q2). That is I1's step in flight.

## Scenarios

"Pure" rows run in `fold.test.ts` as `decide`/`fold`/`view` traces. "DO" rows need a real Session DO under `wrangler dev`; "deploy" rows need `raiden-dev`. Rows marked † changed after S2.

| #   | Scenario                                         | Path (UI)                                                       | Checks             | Proof                                                          |
| --- | ------------------------------------------------ | --------------------------------------------------------------- | ------------------ | -------------------------------------------------------------- |
| 1   | Create and clone                                 | cloning → ready                                                 | one binding        | pure                                                           |
| 2   | Clone fails, retry (twice with one key)          | cloning → error → cloning → ready                               | key once           | pure; DO for partial-tree cleanup                              |
| 3   | Create again, same or other binding              | duplicate / refuse:conflict                                     | one binding        | pure                                                           |
| 4   | Phone and laptop submit together †               | ready → running_turn (second queued by pi, `whenBusy: "queue"`) | I3                 | pure + DO (S2 Q4 measured)                                     |
| 5   | Retry after a dropped socket †                   | same `operationId` → `accepted: false`, one turn                | I3                 | pure + DO (S2 Q4, across 5 restarts)                           |
| 6   | Submit while cloning                             | refuse:not_ready                                                | I1                 | pure                                                           |
| 7   | Turn runs a container command                    | running_turn → running_command → running_turn → settled         | I2                 | pure + DO                                                      |
| 8   | DO write during a container command              | write and second exec `wait`, ship `refuse:locked`              | I2                 | pure + DO with container                                       |
| 9   | Container killed mid-command                     | running_command → running_turn, `exec_ended{lost}`              | I1, I2             | pure + deploy (real container)                                 |
| 10  | Redeploy mid-turn †                              | running_turn → resuming → running_turn → settled                | I1, I3             | pure + DO (S2 Q2 measured locally); deploy for real eviction   |
| 11  | Redeploy mid-container-command                   | running_command → resuming (writes wait) → running_turn         | I2                 | pure + deploy                                                  |
| 12  | ChatGPT token lost mid-turn, sign in, continue † | running_turn → error{run} → running_turn → settled              | I4                 | pure + DO (S2 Q3: `model_error`, "Provider is not configured") |
| 13  | Ship opens a PR                                  | shipping → pr_open → settled when dirty again                   | I2, I5             | pure + deploy (proxy)                                          |
| 14  | Push rejected by the proxy                       | shipping → error{ship} → shipping on a new key                  | I5                 | pure + proxy contract test                                     |
| 15  | Ship while a turn runs                           | refuse:busy                                                     | settled tree       | pure                                                           |
| 16  | Turn starts while ship pushes                    | shipping → running_turn → settled; writes `go`                  | push holds no lock | pure                                                           |
| 17  | Pull while a turn runs                           | refuse:busy                                                     | I6                 | pure                                                           |
| 18  | Pull twice; submit and write while pulled        | duplicate, refuse:already_pulled, refuse:pulled                 | I6                 | pure                                                           |
| 19  | Push after Take back and a new cloud turn        | ready → settled, push `refuse:stale`                            | I6                 | pure + CLI e2e                                                 |
| 20  | Push matching the pull                           | pulled → ready at the pushed head; repeat is duplicate          | I6                 | pure + CLI e2e (S3)                                            |
| 21  | Second tab reconnects †                          | `watch()` snapshot then ops; no transition                      | view is a function | pure + DO                                                      |
| 22  | Exec while ship commits                          | exec `wait` until `ship_committed`                              | I2                 | pure                                                           |
| 23  | Redeploy during the ship commit                  | shipping → resuming → error{ship}                               | I2                 | pure + deploy                                                  |
| 24  | Redeploy during the clone                        | cloning → error{clone, interrupted} → cloning                   | I1                 | pure + deploy                                                  |
| 25  | Pull while ship pushes                           | refuse:locked                                                   | I6                 | pure                                                           |

A property test replays up to 60 random steps from 34 commands, host events and observations, 2000 runs from `new` and from `ready`, and checks the invariants after every step; a final test asserts it reached every phase and every lock and ship state, live and recovering. Planting `write` → always `go` fails the property test; relaxing the fold's pull guard fails the out-of-phase cases.

## Home statecharts

**Project** (`projects`): `ready` ⇄ `unreachable`. A failed clone through `GithubProxy` with a 404 or 403 marks it unreachable; the next successful fetch marks it ready. UI: the project group shows a warning.

**Session index row** (`sessions`): `status` is a projection of `view`, pushed by Session after each event with the event's `seq`. Home keeps an update only if its `seq` is newer, so a late push never rolls a row back. Home never decides session state.

**ChatGPT login** (`vault_logins`, token in `vault_secrets`):

| State         | Trigger to leave                                           | UI                          |
| ------------- | ---------------------------------------------------------- | --------------------------- |
| `signed_out`  | begin device flow → `pending`                              | Sign in                     |
| `pending`     | poll approved → `active`; expired or denied → `signed_out` | code, Open ChatGPT, spinner |
| `active`      | `expires_at` near → `refreshing`; forget → `signed_out`    | signed in                   |
| `refreshing`  | refresh ok → `active`; refused → `needs_login`             | signed in                   |
| `needs_login` | begin device flow → `pending`                              | Sign in again               |

Session reads the token from Home at turn start and holds it in memory until it expires (`docs/decisions.md`). The provider's `apiKey.resolve` runs on every model request (S2 Q3), so a token saved mid-session applies to the next request and a lost one fails that request with `model_error`. Workers AI is the default model until the 403 from chatgpt.com is settled on `raiden-dev`.

**API key** (`vault_keys`): `signed_out` → `testing` → `active` | `refused`. A key is saved only after the test call passes.

**GitHub token** (`vault_secrets`): `missing` | `active` | `refused`. Used only inside `GithubProxy` (I4, I5).

## Measured in S2

These were assumptions before S2 and are now facts from `docs/spikes/s2-harness.md`:

- `session.submit(text, { operationId, whenBusy: steer|queue|reject, whenIdle, onAbort })`. A duplicate `operationId` returns `accepted: false` for concurrent duplicates, after the op settled, and across 5 hard restarts. Text is not compared, so the client mints one id per user message and reuses it only for retries.
- The live view is `session.watch()`: a snapshot, then ops for `applyImmutable`. Partial text is `docs["pi.live"].generation`; failures are `docs["pi.live"].runFailure.detail`.
- Resume is `Lifecycle.install(this).use(harness)` through the alarm, with no client call. A `replay: "safe"` tool reruns; an unsafe tool's result becomes "interrupted and may have partially run" and the op settles `done`. A cut generation restarts from scratch after about 4 s; up to about 1 s of live text can be lost (`persistWithinMs`).
- An op ends `done` or `unanswered` with a reason such as `model_error`. `retry()` and `parked` are gone; Retry turn is `continue({ operationId })`.
- chatgpt.com answers a Worker request with a 403 HTML page; `runFailure.detail` then holds HTML, which the UI shows as "ChatGPT blocked this request".

Still unmeasured: a deployed eviction (S2 used local SIGKILL), a ChatGPT turn with a real token, and whether `continue` after a `model_error` reruns the same user entry or needs a fresh submit.

## Open questions

1. A long-running dev server must not take the exclusive lock; it needs an exec mode with pull-back off.
2. A submit retried after a pull returns `refuse:pulled` even though pi accepted the first send. The client should treat `pulled` as terminal for that message.
3. A clone retry must clear a partial Workspace before cloning again.
4. Whether computer's pull-back applies atomically is not known from S1; a crash mid-apply may leave part of a command's changes.
