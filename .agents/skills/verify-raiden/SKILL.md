---
name: verify-raiden
description: Verify the raiden Worker end to end over HTTP, WebSocket and a headless browser (health and version, the UI shell, a Session Durable Object ping and live snapshot, one real Workers AI chat that streams, reloads, applies an Idempotency-Key once and finishes a turn across a SIGKILL of the dev server or a real redeploy of the stage, a session on the private raiden-fixture repo that edits the README, shows the diff in the changes panel and ships a PR, the GitHub proxy's push scope, the token's absence from frames, transcript and bundle, clone-failed with Retry, Access and cross-site refusals), locally against `pnpm dev` or against the deployed `raiden-dev` stage. Use after any change to `wrangler.jsonc`, `vite.config.ts`, `src/worker.ts`, `src/access/`, `src/github/`, or a Durable Object, and before calling a plan step done.
---

# Verify raiden

raiden is one Worker (`src/worker.ts`) on one config (`wrangler.jsonc`). `pnpm dev` runs that
Worker in workerd through `@cloudflare/vite-plugin`; a stage deploy builds the same entry with
`CLOUDFLARE_ENV=<stage> vite build`. This skill drives either one through its HTTP and
WebSocket endpoints with `scripts/verify.ts`. What local cannot show is the gap table in
`docs/shape.md` part 8.

## Launch

First-time local bootstrap (creates `.dev.vars` from `git config user.email` and checks `gh`, `wrangler`, `cloudflared`, and keychain readiness):

```sh
pnpm dev:setup
```

Local (no Access token; Workers AI is a remote binding even under `pnpm dev`, so it needs the
`wrangler login` session and network; the repo steps need `gh auth login` with access to
`<login>/raiden-fixture`, whose token the run writes to the local Home vault without printing it):

```sh
pnpm verify:smoke                          # fast ~5s smoke check (health, UI shell, ping, live WS, debug)
pnpm verify --only chat,subagents          # run specific suites (comma-separated)
pnpm verify --url http://localhost:5173 --only smoke  # attach to an already-running pnpm dev
pnpm verify                                # full local suite
```

Valid `--only` suites: `smoke`, `chat`, `sidebar`, `edit`, `sandbox`, `subagents`, `skills`, `models`, `media`, `picker`, `restart`, `redeploy`.

When `--url` is omitted, the script picks a free port, starts `pnpm dev --port <port> --strictPort` as its own process
group, and waits up to 60 s for `GET /api/health` to answer 200. Dev admission comes from
`.dev.vars` (`RAIDEN_DEV=1`, `RAIDEN_DEV_EMAIL`, `ACCESS_EMAILS`); when the file is missing the
script copies `.dev.vars.example` as scaffolding and deletes it at cleanup. An existing
`.dev.vars` is used as is and never touched.

To reset local sessions/projects/Session DOs/R2 files while preserving Home vault/settings/skills:

```sh
pnpm dev:reset
```

Stage (`raiden-dev`, set up with `pnpm deploy:dev`, see `docs/setup.md`):

```sh
pnpm verify:dev --only smoke               # reads URL & accountId from ~/.config/raiden/config.json
pnpm verify:dev --only sandbox             # test containers, sleep/resume, and preview on raiden-dev
pnpm verify:dev --no-redeploy              # full cloud suite without triggering a redeploy
pnpm verify:dev                            # full cloud suite including redeploy-mid-turn
```

`--stage dev` reads `url` and `accountId` from `~/.config/raiden/config.json` (overridable with `RAIDEN_URL` / `CLOUDFLARE_ACCOUNT_ID`), resolves `CLOUDFLARE_API_TOKEN` from env or macOS keychain (`scotty-cloudflare`), and reads the owner's Access token with `cloudflared access token -app=<url>`. It sends the Access token as the `cf-access-token` header (fetch and WebSocket) and the `CF_Authorization` cookie (Chromium). Without an Access token it exits 3 with `run cloudflared access login <url>`. Every `--stage dev` run streams live `wrangler tail raiden-dev --format json` into `stage-tail.log` (pass `--no-tail` to disable). The `redeploy-mid-turn` step runs `wrangler deploy` of the checked-out branch to `raiden-dev`, and refuses unless the build names `raiden-dev`. Never `--stage prod`; the script refuses any stage but `dev`.

## Logs and Diagnostics

- Live Cloudflare Worker + Durable Object logs:
  ```sh
  pnpm logs                          # pretty-printed live tail of raiden-dev
  pnpm logs --session <id>           # filter to one session
  pnpm logs --errors                 # only errors / 4xx / 5xx / exceptions
  pnpm logs --raw                    # raw NDJSON for jq
  ```
- Inspect any Session DO's SQLite event log, phase, UI state, and sandbox server tails (dev/stage only, 404 in prod):
  ```sh
  pnpm debug <session-id>                              # against raiden-dev
  pnpm debug <session-id> --local http://localhost:5173 # against local pnpm dev
  ```
- Every `pnpm verify` run captures `browser-errors.log` (Playwright `console.error` and `pageerror`), `dev.log` (local) or `stage-tail.log` (cloud), and automatically dumps `debug-<session>.json` whenever a step with a session fails.

## Doctor

Step `01 doctor-health`: `GET /api/health` answers 200 with `{ name: "raiden", version: { id,
tag, timestamp } }`, decoded with Schema. Locally that proves the Worker is up and dev admission
works; on the stage it also proves the owner's token passes Access and the Worker's own JWT
check. It proves nothing about Durable Objects.

## Drive

`scripts/verify.ts` runs the steps in [features](features/README.md) against one fresh session
name, `verify-<utc stamp>-<pid>`, so runs never share a Durable Object. Each step prints
`pass|FAIL <nn> <name>`; the run exits 0 when every step passed, 1 otherwise, 3 when setup is
missing.

To drive one endpoint by hand against a running `pnpm dev`:

```sh
curl -s localhost:<port>/api/health
curl -s -X POST localhost:<port>/api/sessions/<name>/ping
```

## Evidence

Each run writes `work/verify/<stamp>-<pid>/`: one `<nn>-<step>.json` per step with the status and
decoded body, `summary.json` (session, failed steps, all steps), `owned.json` (the dev server's
PID and port, and whether `.dev.vars` was scaffolded), and `dev.log` (the dev server's output).
`work/` is never committed. A pass needs the action and the state it caused read back through a
second request: `03 ping-http` reads the count back on its second ping, `09 chat-reload` rebuilds
the transcript from a fresh snapshot, `10 submit-idempotent` reads the entry count back from
the live view, and `21 ship-opens-pr` reads the PR back with `gh`. `chat.png` is a screenshot of the chat after the reload; `changes-*.png`, `pr-open-*.png`,
`clone-failed.png` and `adopted-clone-failed.png` come from [edit-to-pr](features/edit-to-pr.md).
`settings-device-code.png`, `settings-key-refused-*.png`, `model-menu.png` and `model-switched.png`
come from [model-login](features/model-login.md).
`settings-skills.png` comes from [skills](features/skills.md); `pnpm verify --only skills` runs
only that recipe.
Evidence never holds the Access token or the GitHub token: the first goes in request headers and
the browser cookie only, the second in one request body, and `i4-token-absent` searches the
evidence directory for it. A stage run adds
`build.log`, `deploy.log` and `tail.log` from `redeploy-mid-turn`.

Recorded local run, 2026-11-21 (wrangler 4.166.0, workerd 1.20261119.1,
`@cf/deepseek-ai/deepseek-v4.1-flash-1017`, fixture `main` at `4b00ce5`, PR #2 opened and closed):

```text
launch pnpm dev pid 28861 on http://localhost:58286
pass 01 doctor-health
pass 02 ui-shell
pass 03 ping-http
pass 04 live-snapshot
pass 05 live-needs-upgrade
pass 06 cross-site-refused
pass 07 vault-write
pass 08 chat-streams
pass 09 chat-reload
pass 10 submit-idempotent
pass 11 list-new-row-live
pass 12 list-title-live
pass 13 sidebar-two-sessions
pass 14 chat-two-contexts
pass 15 phone-layout
pass 16 list-turn-not-behind-title
pass 17 list-no-rollback
pass 18 clone-failed-retry
pass 19 adopted-clone-failed
pass 20 edit-shows-diff
pass 21 ship-opens-pr
pass 22 i5-push-scope
pass 23 i4-token-absent
pass 24 pr-cleanup
launch pnpm dev pid 31393 on http://localhost:58286
pass 25 restart-mid-turn
unrun redeploy-mid-turn: only a stage is redeployed
pass 26 cleanup
passed · unrun: redeploy-mid-turn · evidence work/verify/20261121T015532Z-28853
```

Scratch breaks: with `operationId` dropped from the submit in `src/session/object.ts`, the same
run printed `failed: submit-idempotent` and exited 1; with `restart-mid-turn` waiting for the turn
to settle before the kill, it printed `failed: restart-mid-turn` (`busyWhenReopened: false`). Locally `redeploy-mid-turn` prints `unrun`; on a stage
`restart-mid-turn` does. Both are listed under `unrun` in `summary.json`.

## Cleanup

The script owns the fixture PR and `raiden/<id>` branch it made (`pr-cleanup` closes and deletes
them by id, in a `finally`), the dev servers it spawned (two when `restart-mid-turn` runs: it SIGKILLs the
first and starts the second on the same port), that port, the headless browser, and a scaffolded
`.dev.vars`. In a `finally`, it sends SIGTERM to the current process group by PID, waits for
exit, deletes a scaffolded `.dev.vars`, and records `cleanup`, which fails unless the port no longer
accepts connections. If a run is killed before that, read `owned.json` and
`kill -TERM -<pid>` for the last pid in `pids`. Session objects stay in `.wrangler/state/` (local) or on the stage; their
names are unique per run, so nothing else reads them. Evidence stays.

## Features

[Feature index](features/README.md) lists every recipe and what it covers. Passing one recipe
proves only that recipe.

## Keeping this current

A change to a route, a Durable Object's protocol, or the Access rules updates the matching
recipe and step in `scripts/verify.ts`, and reruns `pnpm verify`. `pnpm typecheck` type-checks
the script through `scripts/tsconfig.json`.
