# Plan: pi coding sessions on a Durable Object + `@cloudflare/computer` (2026-11-20)

Name: **raiden** (repo and CLI).

## Orientation

Each chat in the sidebar is one **Session DO**. It holds the pi-durable loop (`PiHarness`) and a `@cloudflare/computer` Workspace with the repo cloned into it. Both live in the DO's SQLite, so a step and the file changes it made are saved together. A Cloudflare Container runs `npm`/`node`/tests against those files when a command needs a real Linux environment. It holds nothing that has to survive. You reach the app from a browser, a PWA or any machine. Every client opens the same DO, so sessions are in sync across machines with no extra work.

**Cost of this shape:** the packages are young. `@cloudflare/computer` is labelled "NOT suitable for production" in its README, and pi-durable is experimental. Container file access goes through FUSE and is held in memory (README: "agent-scale workspaces, not full monorepos"). Your local pi extensions don't run here.

**Starting point:** a new repo seeded from `earendil-works/pi-durable-cloudflare` (MIT: a DO host for the harness, hibernating WebSockets, a React transcript). Modules are ported from ky rather than depending on ky; ky stays your personal agent.

## Settled decisions

- One Session DO per chat, bound to one repo and one branch `raiden/<session>`.
- One Home DO for the session index, projects (repos), settings, and secrets. Secrets get ky's Vault pattern: only the Worker reads tokens.
- Files live only in the DO Workspace. The container is an exec backend: it can be thrown away, and nothing in it is authoritative.
- Exec backends: `worker-shell` is the default (fast, no container). `container` handles npm, node, tests and dev servers.
- Models: Workers AI (no key) on day one, then ChatGPT subscription (device login, as ky does), Claude subscription (setup token, through the dedicated `Claude` container, `docs/decisions.md`), and OpenCode Go and Anthropic keys.
- Auth: Cloudflare Access in front of the Worker, as ky and scotty do.
- UI: React 19 + Vite. `@pierre/words` for streaming text, `@pierre/diffs` for edits, `@pierre/trees` for the file tree.
- Pin the current versions (checked with `npm view` on 2026-11-20): `@cloudflare/computer` 0.11.4, `@earendil-works/pi-durable` 1.6.0, `agents` 0.34.0. ky is on 0.4 / 1.4 / 0.30, so code ported from ky must be re-checked against the newer APIs.

**Excluded from v1:** automations and webhooks, multiple users, Mac app. Session forking, MCP server, and local runner machines were excluded at first and came in later; see `docs/decisions.md`.

## Chunks

Each chunk ends deployed to a dev stage and proved there. S1–S3 are spikes that gate later chunks. Run them first, in parallel.

### S1. Spike: container backend on a real repo (gates 4)

- Do: a minimal Worker + DO with Workspace + `ContainerBackend` (`@cloudflare/computer/backends/container`, `computerd` image, `scheduling_policy: "durable_object"`). Clone a small real repo (a Vite + React app), run `npm ci && npm test`, then start a dev server.
- Learn: cold start, `npm ci` time over FUSE, whether a port in the container can be reached from the Worker (for previews), and whether the files survive killing the container.
- Pass: tests go green, and after the container is killed the files are still in the DO. Record the timings in the spike note; they set later expectations.

### S2. Spike: PiHarness 1.6 with a ChatGPT token in a Worker (gates 1, 5)

- Do: `PiHarness` from `agents/harness/pi` (agents 0.34) with Workers AI, then the ChatGPT Codex backend using ky's `src/providers/sources/chatgpt.ts` (138 lines) plus `src/providers/chatgpt.ts` (144 lines, device flow).
- Pass: a turn streams with both models; kill the DO mid-turn (redeploy) and `resume()` finishes the turn.

### S3. Spike: pi-durable ↔ pi CLI session (gates 7)

- Do: export a pi-durable conversation (JSONL storage backend or entries from SQLite) and try `pi --session <file>` on 1.6.0; then the reverse, importing a CLI JSONL.
- Pass or fail decides 7: a converter in both directions, one direction, or a fallback to export as markdown/HTML only.

### 1. Skeleton: one chat that survives (after S2)

- Do: Worker + Access + Session DO (`PiHarness`, Workers AI), WebSocket live view (`session.watch()` + `applyImmutable`), a minimal transcript UI.
- Files: new `src/session.ts`, `src/worker.ts`, `src/ui/`. Seeded from the example's `src/session.ts` and `src/client/`.
- Proof: deployed URL; chat, reload, transcript intact; redeploy mid-turn and the turn completes.

### 2. Sidebar, projects and sessions (after 1)

- Do: Home DO with `projects(repo)` and `sessions(id, repo, title, status, updated)`. The sidebar groups sessions by project; "New session" picks a repo. A title is generated after the first turn.
- Proof: two sessions on two repos, switch between them, open the same session from phone and laptop, both live.

### 3. Repo in the Workspace (after 2)

- Do: GitHub token in the Home DO vault, kept behind a Worker proxy (port ky `src/github.ts`, 197 lines). Clone on session create. Tools come from `createPiTools()` (port ky `src/workspace.ts`, keeping its replay-safe set). A changes panel shows `git.diff` through `@pierre/diffs`. "Ship" commits, pushes `raiden/<id>` and opens a PR.
- Proof: on a test repo, "change the README title" leads to a PR on GitHub with that diff.

### 4. Running code (after 3 and S1)

- Do: register `worker-shell` (default) + `container` backends with plain-language descriptions so the model picks the right one. Stream exec output into the transcript. A `serve` mode runs a dev server with no lock and no pull-back: the host calls `Workspace.push()` before it starts and before each preview or screenshot, and files the server writes stay in the container, which the tool tells the agent (`docs/model.md` §Serve mode). The container tool and `serve` are registered only where the stage has containers, so this chunk's container parts are proved on `raiden-dev`.
- Proof (`raiden-dev`): "run the tests" on the test repo runs in the container and passes; kill the container and the next command starts a new one with the files intact; "start the dev server" serves on 5173 and the preview tab shows a file edited after it started.

### 5. Model login (after S2; independent of 3–4)

- Do: Settings: ChatGPT device login, OpenCode Go and Anthropic keys, each test-called before it's saved (ky `src/providers/sources/api-keys.ts`). Per-session model picker.
- Proof: one session on ChatGPT (GPT-6 Astra) and one on OpenCode Go both answer; the token is never present in the client bundle or the socket frames (check the network tab).

### 6. Screenshots, video, images (after 3)

- Do: R2 bucket for session files. Pasted images become pi `ImageContent`, fitted so one message's images stay under the 8 MB Durable Object row limit after base64 (Cloudflare DO limits page; pi-durable fits each image to 2000 px and 4.5 MiB, `tools/image-processor.d.ts:3-10`, but not the total); originals go to R2. A `screenshot` tool uses Cloudflare Browser Run (port ky `src/browse/browse.ts`, 289 lines, no logins) on the `serve` dev server after a `Workspace.push()`, otherwise a public URL. Recordings follow ky `src/files/media.ts`. Inline tiles in the transcript.
- Proof: "screenshot example.com" shows inline; a pasted screenshot is described correctly by the model; a recorded clip plays inline.

### 7. Pull down and continue (after 3 and S3)

- Do: CLI `raiden pull <id>`: `git fetch` + checkout `raiden/<id>`, then the transcript as a pi CLI session if S3 passed, otherwise as markdown. Pull first commits and pushes the cloud's changes to `raiden/<id>` (ship without a PR) and only then marks the session pulled. Also `raiden push`: the local pi session is imported into the same Session DO, keyed by the pull id and a payload hash, with the S3 `cliId ↔ entryId` map (`docs/model.md` §Pull and push).
- Proof: pull a cloud session; `pi --session <id>` shows the cloud turns and continues locally (or the markdown fallback is there).

### 8. UI polish (after 1; ongoing)

- Do: `@pierre/words` streaming, `@pierre/trees` file browser beside the chat, status in sidebar rows, light and dark, PWA manifest.
- Proof: screenshots of the deployed app in light and dark, on desktop and phone widths.

## Order

S1, S2, S3 in parallel → 1 (+ V1 created) → 2 → V2 model → 3 → {4 (+ V3), 5, 6 in parallel} → 7 (+ I6 and fuzz) → 8 throughout. Each chunk is done when its `verify-raiden` recipe passes on the dev stage.

## State owners

| State                        | Owner                                     | Kind              |
| ---------------------------- | ----------------------------------------- | ----------------- |
| Transcript, step checkpoints | Session DO SQLite (pi-durable)            | persisted         |
| Repo files, git objects      | Session DO SQLite (Workspace)             | persisted         |
| Container filesystem         | container (synced from the Workspace)     | cache, disposable |
| Session index, projects      | Home DO                                   | persisted         |
| Tokens and keys              | Home DO vault; only the Worker reads them | persisted, secret |
| Screenshots, video           | R2, referenced from transcript entries    | persisted         |
| Live view in the browser     | `watch()` stream                          | derived           |

## Verification: three layers, built alongside the chunks

### V1. `verify-raiden`: the live verifier (verification-skill, Create; starts with chunk 1, grows with each chunk)

- A project-local skill at `.agents/skills/verify-raiden/` (or wherever the repo keeps skills). A cold agent can launch, doctor, drive and clean up raiden with it.
- **Launch:** `wrangler dev` locally for fast loops; deploy to a `dev` stage for the real surface (Access, containers, Browser Run only behave for real when deployed).
- **Doctor (read-only):** the stage URL answers behind Access with the service token; the Home DO answers; Vault has a GitHub token and at least one model; the fixture repo is reachable.
- **Drive:** the UI through Playwright (new session, prompt, watch the stream, open the diff panel, Ship), plus the WebSocket/HTTP API for checks that need no UI.
- **Fixture:** a dedicated GitHub repo `raiden-fixture` (small Vite + React app with one passing test), so PRs and branches never touch real work. Cleanup deletes the `raiden/<id>` branches, PRs and sessions the run created, by id.
- **Feature map** (`features/README.md`), one recipe per chunk proof: chat-survives-restart (1), sidebar-two-sessions (2), edit-to-PR (3), run-tests-in-container (4), model-login (5), screenshot-inline (6), pull-down (7).
- **Every chunk's "Proof" above is that chunk's recipe passing through `verify-raiden`**, with its evidence (screenshots, PR URL, frames) kept under `verify-raiden/runs/<date>/`.
- Done when one recipe (chat-survives-restart) passes end to end cold, and cleanup leaves no owned sessions or branches.

### V2. Invariants model (invariants, Model branch; written before chunk 3, updated at 4 and 7)

Authoritative state: transcript + step checkpoints (pi-durable, Session DO SQLite); repo files (Workspace, same SQLite); container FS (a cache). The invariants:

| #   | Invariant                                                                                                                                                                                                                                                            | Harm if broken                                                                              | Enforcement point                                                                                                  |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| I1  | A step the transcript records as done has its file effects in the Workspace. Effects without a record are allowed only for the single step in flight, and that step is rerun only if it is replay-safe; otherwise the model is told it was interrupted.              | the agent thinks it edited a file that isn't changed, or an `edit` is applied twice         | tool registration (`REPLAY_SAFE` set, as ky `src/workspace.ts`) + pi-durable `resume()`                            |
| I2  | The Workspace is the only authority for files. A container's changes are pulled back at most once, and never over a Workspace write made after that container command started.                                                                                       | a file tool's edit is silently lost when a test run's sync lands                            | a per-session exec lock in the Session DO: file-writing tools wait while a container command runs (or the reverse) |
| I3  | At most one turn runs per session. A `submit` with the same `requestId` is applied exactly once. Steers queue into the running turn.                                                                                                                                 | duplicate turns from a phone and laptop sending together, or a retry after a dropped socket | pi-durable `submit({requestId})` + the Session DO as the only writer                                               |
| I4  | Tokens never leave the Worker: not in socket frames, the client bundle, transcript entries, or the container env. One scoped exception: the Claude setup token, only in the dedicated `Claude` container and only in its `claude` process env (`docs/decisions.md`). | a leaked ChatGPT or GitHub token                                                            | Vault access only in Worker code; GitHub through the proxy                                                         |
| I5  | Pushes go only to `raiden/<session>` on the session's repo.                                                                                                                                                                                                          | the agent pushes to main or another repo                                                    | the GitHub proxy checks the ref and repo                                                                           |
| I6  | A pulled-down session has one writer: cloud or local, never both (only if S3 enables push-back).                                                                                                                                                                     | two diverging transcripts of one session                                                    | a `pulled` state in the Session DO that refuses turns until pushed back                                            |

**Statechart (user's words), drawn as `chart.viz` in V3:** new session → cloning → ready → running a turn ⇄ running a command in the container → settled → ship → PR open. Side paths: you close the laptop and open it on your phone; a redeploy mid-turn → resumes; the container dies mid-command → command retried, files intact; you pull it down → pulled.

**Proof strategy for each:**

- I1, I3: property tests with fast-check on `@cloudflare/vitest-pool-workers`. Generated sequences of `submit`, steer, tool write/edit, and DO restart, each run against the real Session DO; check I1 and I3 after every step.
- I2: formal (V3), plus a regression test from any counterexample.
- I4: a check in `verify-raiden` that scans recorded socket frames, the built bundle and the container env for the token values, and fails on any match.
- I5: a contract test on the proxy (push to `main` or another repo → 403).
- I6: a boundary test, only if S3 passes.
- **Fuzz:** the pi CLI JSONL importer in chunk 7 parses untrusted local files. Seed it with real session files (redacted) and invalid lines; budget set when 7 starts.

### V3. `verify-formal-sync`: formal check of I2 (formal-verification-skill, Create; with chunk 4)

- **Why this target:** concurrent writers (file tools vs. container sync-back) with silent file loss as the harm, and tests rarely hit the interleaving. That outranks I1, which has a single writer and is covered by property tests with injected restarts.
- **Tool:** TLA+ with everystate via `tla_chart.py`, the default for a race in a charted flow.
- **Model:** the Session DO's exec lock, file tools, container exec (spawn → run → pull with watermark → resume of an incomplete sync, per the computer README's "Resuming an incomplete sync"), container death and DO restart. Each action cites its symbol in raiden's code. The library's sync semantics are a stated assumption and get a conformance log from an integration test (`tla_chart.py conform`).
- **Done:** red on a scratch break (remove the exec lock) with a counterexample that replays on the code, then back at baseline. Generated `sync.types.ts` is compiled into the exec-lock code.

### Other lanes

- **Contract:** vitest with `@cloudflare/vitest-pool-workers` (ky's setup) for the Home DO index, Vault, and the replay-safe tool set.
- **Recovery:** in `verify-raiden`, a redeploy mid-turn (1) and killing the container mid-command (4). Both must end with I1 and I2 holding.
- **Performance:** S1's timings recorded; no budget set until S1 measures one.

## Open decisions

- **Fixture repo:** defaulting to a new `raiden-fixture` repo under your GitHub account, created at chunk 3. Say if you'd rather use an existing one.
- **Exec lock direction (I2):** block file tools while a container command runs (simple, recommended), or block container commands while file tools run. Settled in V2.
- **Dev-server previews:** if S1 finds no way to reach a container port, either skip previews in v1 or hold one long-lived container per session (blocks part of 4 and 6).
