---
name: verify-formal-sync
description: Model-check raiden's I2 exec lock with TLA+ (formal/Sync.tla): a container command's changes come back to the Workspace once and never over a file edit made after the command started, and file tools wait while it runs. Replays a trace of the real fold against the spec and checks the generated src/session/sync.types.ts. Use after any change to src/session/fold.ts (decide write/exec/serve/preview/ship, exec_started, exec_ended, reconcile, held), src/session/exec.ts (containerTool, settle, finalize, serveTool), src/session/object.ts (#take, #release, restart, #preview, the exec_deadline job), src/session/workspace.ts (writable), formal/, or an @cloudflare/computer upgrade.
---

# Verify formal: sync

I2 in `docs/model.md`: the Workspace is the only authority for files. This skill checks the
lock that keeps a container command's pull from landing over a newer Workspace write.

## Scope

Sync commit: the commit that last changed this file
(`git log -1 --format=%h -- .agents/skills/verify-formal-sync`). Each action in
`formal/Sync.tla` cites the code it models:

| Action                        | Code                                                                                                                               |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `Write`                       | `fold.ts` `decide` (`write`); `exec.ts` `lockHost` `writable`; `workspace.ts` `createWorkspaceTools`; the `exec.ts` shell tool     |
| `Take`                        | `exec.ts` `run` → `lockHost` `take` (inside the chain) → `fold.ts` `decide` (`exec`) → `exec_started`                              |
| `Spawn`, `Change`, `Exit`     | `workspace.runtime.exec` in `@cloudflare/computer` 0.11.4: `#pushForExec` (dist `index.js:8727`), `withPostPull` (`index.js:7584`) |
| `Fail`                        | `exec.ts` `run`: the exec or its stream throws                                                                                     |
| `Settle`, `Land`, `Drop`      | `exec.ts` `settle`: `killExec`, one pull with an abort signal, `within(SETTLE)`                                                    |
| `Release`, `Lose`             | `exec.ts` `finalize` → `lockHost` `release` (on `lost`: destroy, abort and await the pull first) → `fold.ts` `exec_ended`          |
| `Hasty`                       | the tool before `Finalize`: `exec_ended` right after the stream (off in `Sync.cfg`)                                                |
| `Kill`, `Expired`, `Orphaned` | `object.ts` `#step` job `exec_deadline` → `exec.ts` `deadline` (kill, then after `GRACE` take the settle), `expire`                |
| `Restart`, `Reconcile`        | the DO restarts (`object.ts` `woke`); the `exec_deadline` job → `expire` → `fold.ts` `reconcile`                                   |
| `Check`, `Push`               | `exec.ts` `serve`, `lockHost` `preview` → `decide` (`serve`, `preview`) → `Box.push`, both inside the chain `take` waits on        |
| `Ship`, `Committed`           | `fold.ts` `ship_started`, `ship_committed` / `ship_failed`                                                                         |

New code that writes Workspace files, takes or frees `Ready.lock`, or pulls from the
container needs another look here.

## Property

- `NoLostWrite`: no pull applies container changes over a Workspace write made after that
  container command started. Harm: the user's or the agent's file edit silently reverts to
  the container's older copy.
- `Held`: from `exec_started` until `exec_ended`, the lock is `exec`, so file tools refuse.
  Harm: a write slips in under a running command and the post-command pull overwrites it.
- `NoPushUnder`: no serve or preview push lands in the container while a container command's
  process is live. Harm: the command's copy changes under it, and its pull brings back a mix.

Reach: one Session DO, one container, every interleaving of the actions above, all states
(29 with every fix; 103, 96 and 176 for the three configs that each turn one fix off).
Assumptions A1–A5 are in the spec header: pull applies with no conflict check and a failed
pull stays pending; push sends every newer write; destroying the container drops pending
changes; pi runs a sequential tool alone; push and pull run block by block, so a pull that
started can land a block after a destroy. They are the library's
documented behavior, not checked here. A pass says nothing about serve's own writes racing
an edit after the push (they are newer writes, not lost ones), or about two DOs.

## Run

```sh
formal/run.sh
```

About 3 s once everystate is built (`tla_chart.py` builds it from commit `c1544c8` with
`git` and `cargo`, about 30 s the first time). Needs `python3` and `node` 22+.
`python3 formal/tla_chart.py --version` prints `tla_chart 4 (everystate c1544c8)`. Exit 0
means the fixed model holds, the types match and the trace conforms.

The script runs these steps; any failure stops it:

1. `tla_chart.py run Sync.tla --config SyncBefore.cfg --fix Sync.cfg`: model-checks the code
   before the finalizer (`NoLostWrite` broken, 10 steps) and with every fix (all hold), and
   checks the chart.
2. `SyncChain.cfg` (no chain: `NoPushUnder` broken, 4 steps: Check, Take, Spawn, Push) and
   `SyncAbort.cfg` (settle releases with its pull in flight: `NoLostWrite` broken, 8 steps)
   must each report a broken rule.
3. `tla_chart.py types`, then `diff` against `src/session/sync.types.ts`.
4. `formal/conform.ts`: drives the real `exec.ts` tools (`createExecTools` `run`, `serve`,
   `deadline`, `expire`, and the shell tool) and `lockHost`, with the real `decide`, `fold`,
   `reconcile` and `held`, over a fake `Box` whose `push` and `pull` are two steps each
   (Check then Push; Settle then Land or Drop), through a 41-step story, and logs JSON lines
   (55 observations).
5. `tla_chart.py conform`: each logged step must be a step the spec allows.
6. Two mutants of a copy of `exec.ts`, each of which `conform` must reject (exit 20):
   `finalize` replaced by an unchecked `pulled`, and the chain replaced by a direct call.

Not driven: the `object.ts` glue that calls these (the `exec_deadline` job's
`deadline` → `expire` → `exec_ended` or `reconcile`, and the DO restart). The story mirrors
that glue in its `deadline` and `restart` steps, and `exec.test.ts` checks the same order
against the real tools; the job itself runs only on a stage with containers
(`pnpm verify --stage dev`).

## Chart

`formal/chart.viz` holds the intended stories (run the tests, push fails, connection drops,
deploy mid-command) drawn before the model. The run writes `work/formal/chart.checked.viz`:
each story `works`, and the `!` path is the pre-fix counterexample ending at `overwritten`.
Render it with the viz skill.

## Read the result

- `NoLostWrite: broken, N steps`: each step names an action; map it to code through Scope.
  Replay it in `formal/conform.ts`: put the `steps.*` calls in `story`, run
  `node --experimental-strip-types --no-warnings formal/conform.ts > work/formal/x.jsonl`,
  then `python3 formal/tla_chart.py conform work/formal/x.jsonl formal/Sync.tla`.
  - The real code takes every step: product defect. Exit 12 against a spec that allows the
    path means the code reaches the harm.
  - The code refuses a step (the replay logs fewer steps, or `conform` exits 20 at a line):
    the model allows something the code does not; fix the spec.
- `conform` exit 20 on the story: the code took a step the spec forbids. A `Write` while
  `lock = "exec"` means `decide(write)` stopped checking the lock.
- `diff` output: the spec's states or actions changed; copy `work/formal/sync.types.ts` over
  `src/session/sync.types.ts` and let `pnpm typecheck` list the call sites.

## Linked tests

- `formal/conform.ts` with `tla_chart.py conform` and its two mutants (steps 4–6 above).
- `src/session/exec.test.ts`: the same tools step by step (settle order, late pull, deadline takeover, chain, serve state).
- `src/session/sync.types.ts`: `held` in `fold.ts` returns `State["lock"]` from it, and
  `conform.ts` builds every logged line as `Step | Initial`. `pnpm typecheck` runs
  `tsc -p formal`.

## Update

When a change alters the lock or the exec lifecycle on purpose, change `Sync.tla` in the same
change, cite the new code, rerun `formal/run.sh`, update `sync.types.ts`, and show each
property red on a scratch break:

- Code break: make `decide(write)` return `go` regardless of the lock. `run.sh` must exit 20
  at the first `Write` with `lock = "exec"`.
- Spec break: drop `lock = "free"` from `Write`. `run` must report `NoLostWrite: broken`
  with a `Write` while the lock is `exec`; those steps in `story`, run on the code break,
  reproduce it.

Then restore both and confirm exit 0.

## Known findings

None on the current code. Fixed in the review rework: a preview or serve push could land
under a running command (`SyncChain.cfg`), and a settle pull that ran past `SETTLE` could
land after the lock was freed (`SyncAbort.cfg`). Fixed in the change that added this skill: the container tool
freed the lock after the stream without checking the post-command pull. A failed pull stayed
pending, a file edit landed, and the next completed pull applied the old copy over it
(`SyncBefore.cfg`, 9 steps). `finalize` now settles every command, restarts the container
when the pull is lost, and only then frees the lock. Replay with
`python3 formal/tla_chart.py run formal/Sync.tla --config formal/SyncBefore.cfg`.
