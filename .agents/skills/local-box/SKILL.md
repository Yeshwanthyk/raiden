---
name: local-box
description: Run all of raiden on this Mac or a Linux machine, including sessions that clone, test and push a repository, without deploying to Cloudflare. Use to try a change to sessions, Captains, Threads or the sandbox scripts end to end, to run evals locally, or to compare two versions side by side.
---

# Local box

Raiden's Worker and Durable Objects run in workerd, as with `pnpm local:dev`. There are two kinds of box:

|                           | Mac                                  | Linux                                                                |
| ------------------------- | ------------------------------------ | -------------------------------------------------------------------- |
| Start                     | `pnpm local:box`                     | `pnpm local:box --on <ssh host>`, or `pnpm local:box` on the machine |
| A session runs in         | A folder walled in by `sandbox-exec` | raiden's real image, in a private rootless Docker                    |
| First start, later starts | About 1 second                       | About 3 minutes, then about 15 seconds                               |
| `gh`, previews            | No                                   | Yes                                                                  |
| State                     | Temporary, or `--state`              | Always in memory, never kept                                         |

Use Linux when the image, Docker, `gh` or previews matter. Use the Mac for quick checks.

## On a Mac

```sh
pnpm local:box check          # prove the walls hold on this Mac (about 2 seconds)
pnpm local:box                # http://127.0.0.1:5197, fresh state, deleted on exit
pnpm local:box --port 5198 --state work/local/after   # keep the state
```

Run `check` first. If a line says FAIL, stop: do not start sessions.

Start it in the background and wait for `Ready at`. Then, in another shell:

```sh
export RAIDEN_URL=http://127.0.0.1:5197
pnpm raiden login github      # stores the gh token in this copy; ask the user first
pnpm raiden new <owner/repo> "<prompt>" --model <provider/model> --watch
pnpm raiden debug <id>
```

Add a model key in the app's Settings. Ask the user for it; never copy one from another raiden. Without `RAIDEN_URL`, the CLI talks to the deployed raiden.

Sessions push to the real GitHub. Use `Yeshwanthyk/raiden-fixture` and delete the branches you made.

Stop it with Ctrl-C or SIGTERM, which also kills what the sessions left running. A `--state` folder holds the GitHub token and model keys: delete it when the work is done.

## On Linux

```sh
pnpm local:box check --on <ssh host>   # prove the walls hold there
pnpm local:box --on <ssh host>         # http://127.0.0.1:5197 on this machine
pnpm local:box clean --on <ssh host>   # end every run there and remove the caches
```

The machine needs systemd, Docker's `dockerd`, `pasta`, `nft`, `newuidmap`, Node and lingering for your user (`loginctl enable-linger`). Nothing is installed and no root is needed. When you run it on the machine itself, run `pnpm install` first.

Wait for `Ready at`, then use `RAIDEN_URL` as above. Inside a session `gh` needs `-R <owner/repo>`, because the git remote is raiden's proxy.

A run is one systemd unit, `raiden-box-<id>`, and one folder in `~/.cache/raiden-box/runs`. It ends and removes both when you stop it, when the launcher or connection dies, or 60 seconds after this machine freezes. The last line says `Nothing left on <host>`, lists what is left, or says it could not check. After a restart of that machine a folder without logins remains until the next start. Download caches stay until `clean`.

Each live sandbox costs a quarter of a core or more there even when idle: containers get no `/dev/fuse`, so Cloudflare's daemon rescans the workspace four times a second instead. Keep to about 4 eval runs at once on 16 cores, or the times mean nothing.

If you change `yard.sh` or `remote.ts`, run `pnpm formal yard` and `bash formal/yard/exercise.sh <ssh host>`.

## Compare two versions

Give each checkout its own `--port`, and on a Mac its own `--state`. An older checkout needs this one's `tools/sandbox/` and the `local:box` line in `package.json`. Then run `pnpm eval run <task> --side before|after --model <model> --go` with `RAIDEN_URL` set to each.

## Run the contract tests inside the walls

```sh
RAIDEN_WALL=1 pnpm vitest run --project contract src/session/setup.test.ts
```

## What a session can reach on a Mac

- Read: system tools, Homebrew and Node. Write: its own folder, and `/private/tmp/diff.*` because Apple's `diff` insists.
- Network: one local port. It carries git for the session's own repo, through the same `GithubProxy` as production, and `registry.npmjs.org`. Nothing else.
- The GitHub token stays in raiden. The box never sees it.

On Linux a session reaches the public internet but no private, Tailscale or IPv6 address, as `check` proves.

## What it does not prove

- On Linux: no Claude container, and raiden runs on that machine's Node, not the version in `.nvmrc`.
- On a Mac: the box has this Mac's tools, not the Linux image. No `gh` in the box, no `serve` or previews, no `browse` or screenshots, no Box objects.
- On a Mac, `/workspace` and `/tmp` are rewritten in commands, so text in a heredoc changes too. Output shows the real Mac paths.

## Files

`tools/sandbox/`: `wall.sb` (the walls), `wall.ts` (how a command gets them), `check.ts` (the break-out checks), `boxes.ts` (the processes, shared with the contract tests), `local.ts` (the Worker entry), `start.ts` (the launcher). Linux: `remote.ts` (connection and report), `yard.sh` (unit, namespaces, network, cleanup), `linux.ts` (the image and the server), `linux-check.ts` (the break-out checks). If a tool needs something the walls refuse, allow that one thing in `wall.sb` and run `check` again.
