---
name: verify-formal-memory
description: Model-check raiden's per-session memory and compaction invariants with TLA+ (formal/Memory.tla): background indexing never busts prompt cache, edits and resets invalidate stale checkpoints, compaction never declines, and forks reset memory to local EntryIds. Replays a trace of the real projection/validator against the spec and checks the generated src/session/memory/memory.types.ts. Use after any change to src/session/memory/**, src/session/object.ts (MEMORY job, beginFork memory reset, static memory tool/preamble registration), or formal/Memory*.
---

# Verify formal: memory

Session memory invariants (`M1`–`M8` in `docs/decisions.md`): background indexing, `beforeCompact`, edit invalidation, `pi.reset` scoping, and fork isolation.

## Scope

Sync commit: the commit that last changed this file (`git log -1 --format=%h -- .agents/skills/verify-formal-memory`).

| Action                                          | Code                                                                                                                                                                    |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `IndexStart`, `IndexDone`                       | `src/session/object.ts` (`onJob` `MEMORY` job, `#indexMemory`) -> `src/session/memory/extension.ts` (`indexMemoryStep`) -> `src/session/memory/store.ts` (`applyDelta`) |
| `AppendEntry`                                   | `pi-durable` entry commit (`PiHarness`)                                                                                                                                 |
| `ApplyEdit`                                     | `src/session/memory/project.ts` (`projectBatch` `edits[]`) -> `src/session/memory/store.ts` (`applyDelta` checkpoint deletion)                                          |
| `ApplyReset`                                    | `src/session/memory/project.ts` (`pi.reset` -> `scopeStartId`)                                                                                                          |
| `CompactStart`, `CompactFinish`, `CompactStale` | `src/session/memory/extension.ts` (`CompactionTask.beforeCompact`) -> `src/session/memory/checkpoint.ts` (`validateCheckpoint`, `buildDeterministicCheckpoint`)         |
| `ForkSession`                                   | `src/session/object.ts` (`beginFork`) -> `src/session/memory/store.ts` (`resetForFork`)                                                                                 |

## Property

| Obligation                                 | Rule                   | Kind        | Harm if Broken                                              | Verdict | Scratch-Break Config                                               |
| ------------------------------------------ | ---------------------- | ----------- | ----------------------------------------------------------- | ------- | ------------------------------------------------------------------ |
| No stale/edited/dangling/parent ref served | `NoStaleOrDanglingRef` | `INVARIANT` | Model acts on omitted, pre-reset, or parent-session EntryId | holds   | `MemoryEdit.cfg`, `MemoryStale.cfg`, `MemoryFork.cfg` (all exit 1) |
| Zero prompt-cache busting on normal turns  | `NoCacheBust`          | `INVARIANT` | Dynamic `pi.system` patch invalidates provider prompt cache | holds   | `MemoryCache.cfg` (exit 1)                                         |
| Compaction never declined                  | `NoCompactionBlock`    | `INVARIANT` | Overflow generation stuck unable to compact                 | holds   | Guarded in `extension.ts` (`return undefined` on cold)             |
| Memory lifecycle reaches ready or forked   | `ReachesTerminal`      | `PROPERTY`  | Compaction or indexing livelocks                            | holds   | Verified under `SF_vars(CompactFinish)`                            |

Reach: one `Session` DO, 80 distinct states (depth 8) with all guards enabled (`Memory.cfg`), checked exhaustively with EveryState (`c1544c8`).

## Run

```sh
formal/run.sh
```

About 3 s once EveryState is cached (`python3 formal/tla_chart.py --version` prints `tla_chart 4 (everystate c1544c8)`).

## Chart

`formal/memory.viz` holds the four intended stories (`warm`, `cold`, `stale`, `fork`). `formal/run.sh` writes `work/formal/memory.checked.viz`.

## Read the result

- Any broken rule in `Memory.cfg` prints the shortest action trace; map each action via Scope and replay in `formal/memory-conform.ts`.
- `conform` exit 20 means the real code took a transition forbidden by `Memory.tla`.
- `diff` failure on `memory.types.ts` means the spec changed; regenerate `src/session/memory/memory.types.ts` and fix type errors.

## Linked tests

- `formal/memory-conform.ts` checked by `tla_chart.py conform` in `formal/run.sh`
- `src/session/memory/project.test.ts` (unit + `fast-check` property tests)
- `src/session/memory/checkpoint.test.ts` (unit + `fast-check` property tests)
- `src/session/memory/store.test.ts` (DO SQLite contract test)
- `src/session/memory/extension.test.ts` (DO SQLite + `PiHarness` e2e contract test)

## Update

When changing memory lifecycle transitions, update `formal/Memory.tla` in the same change, regenerate `src/session/memory/memory.types.ts`, verify every broken-variant config still exits 1, and rerun `formal/run.sh` and `pnpm check`.

## Known findings

None on the current code.
