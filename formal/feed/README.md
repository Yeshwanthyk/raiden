# Feed watch and card lifecycle

`Feed.tla` (EveryState) and `Feed.spock` (Spock) model the current `src/home/feed.ts`,
`src/protocol/feed.ts` and the feed paths in `src/home/automations.ts`. `conform.ts`
drives the production modules through a SQLite adapter for Durable Object storage
and checks recorded traces with `tla_chart.py conform`.

Run `bash formal/feed/run.sh` from the project root with the project dependencies,
Node 24, Python 3, Git and Cargo installed. The bundled `tla_chart.py` v7 pins
EveryState 0.4.12 and Spock 0.18.0 and caches the engines on first use.
The script typechecks the harness, checks that `feed.types.ts` matches the reachable
states, checks the chart and both models, then replays fresh implementation traces.
Logs, the checked chart and one trace directory per invocation are under
`work/formal-feed`. To exercise generated review sequences and malformed requests,
run `CASES=2000 RUNS=20000 bash verification/feed/run.sh` (see [implementation checks](../../verification/feed/README.md)).

## Watch permissions

`Access.tla` and `Access.spock` follow one watch through a read, model call, card, approval and dispatch. Actors include the owner, target, Captain, creating Subagent, sibling and outsider. Changes to MCP permissions invalidate the grant. Editing cancels pending work. The model checks scope, revalidation and owner confirmation, then disables each guard in turn and requires a counterexample. Spock also checks the inductive proof.

The two models abstract the session tree, tool catalog and individual requests. The generated SQLite tests and Worker tests exercise those decisions in the real command handler. The SQLite harness additionally drops MCP access mid-read, during model preparation, on approval recheck and while persisting the attempt. It asserts the Subagent audience on both reads and writes. These four checks run alongside the trace comparisons. The models do not cover MCP server behavior, authentication transport or multiple watches racing each other.

## State

Authoritative state in production: `automations.checkpoint`, `automations.next`,
`automations.failures`, `automation_runs` deadline/status, and `feed_cards` rows with
`status`, `version`, `until`, `wake`, `at`, `fingerprint`, `draft`, `args` and
`state`. The model keeps one watch and one latest card incarnation, bounded as follows.

| Variable                                                          | Domain                                                                            | Production owner                               |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------- |
| `ui`                                                              | `watching, open, snoozed, done, stale, checking, sending, applied, unknown, gone` | chart view of card/request                     |
| `status`                                                          | `none, open, done, stale, unknown, applied`                                       | `FeedCard.status`                              |
| `source`                                                          | `1, 2`                                                                            | current MCP read text (`alpha`, `beta`)        |
| `observed`                                                        | `1, 2`                                                                            | fingerprint from `feed.observe`                |
| `checkpoint`                                                      | `0, 1, 2`                                                                         | `automations.checkpoint` (`0` = null)          |
| `run`                                                             | `idle, reading, manualReading, thinking, expired`                                 | `watch` / `execute` phase                      |
| `failures`, `paused`                                              | `0..3`, bool                                                                      | `finish` retry/pause state                     |
| `version`                                                         | `0..6`                                                                            | `FeedCard.version`                             |
| `cardSource`, `draft`                                             | `0..2`, `0..1`                                                                    | posted fingerprint, saved draft token          |
| `snooze`, `wake`, `expired`                                       | bool                                                                              | `until > now`, `wake` column, `at + 7d <= now` |
| `pending`                                                         | `none, recheck, sync, invoke`                                                     | in-flight `review("apply")` await              |
| `pendingVersion`                                                  | `0..6`                                                                            | version captured by the apply request          |
| `persisted`, `sends`, `recheckSource`                             | bool, `0..2`, `0..2`                                                              | attempted save, dispatches, last recheck       |
| `badInfer`, `badRecheck`, `badFresh`, `badTerminal`, `lateEffect` | bool                                                                              | invariant monitors                             |

`ui` tracks production states plus two request phases: `checking` is `ApplyStart` through
the post-`observe` continuation while the card row is still open; `sending` is the
persisted `unknown` attempt before `applied`/`unknown`/`stale`. A concurrent review
during recheck moves `ui` back to the card row state while keeping `pending = recheck`.
`Post` creates a new card version 1; a new card inherits a prior open card's `until`.

## Transition mapping

| Model action                                                         | Production code                                         | Effect checked                                                                                                       |
| -------------------------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `SourceChange`, `Age`                                                | MCP source content, `at` clock                          | Two fingerprints; seven-day card expiry                                                                              |
| `StartScheduled` / `StartManual`                                     | `tick` -> `claim` -> `launch`; `command("run")`         | `trigger` scheduled or manual; paused blocks both                                                                    |
| `Quiet`                                                              | `watch` checkpoint equality and `refreshable`           | Unchanged scheduled read finishes quiet, no model call, no card change                                               |
| `Infer`                                                              | `watch` -> `reserve` -> `host.evaluate`                 | Model call; monitor flags unchanged non-refreshable calls                                                            |
| `Post`                                                               | `host.feed.post` + transaction checkpoint update        | New open card, old open/done retired stale by `retire`; checkpoint set                                               |
| `Retire`                                                             | `answer` quiet / missing title -> `retire(rule, false)` | Open/done becomes stale, checkpoint set                                                                              |
| `Fail` / `Timeout`                                                   | `finish(..., "failed"/"unknown")`, `tick` deadline      | Failures increment; third retires open/done, clears checkpoint, pauses                                               |
| `Late`                                                               | late read/model completion after a cleared deadline     | No card, checkpoint, or inference effect (`Expire` control)                                                          |
| `SaveEdit`, `StaleEdit`, `Snooze`, `Alarm`, `DoneCard`, `Restore`    | `feed.review` version check and `save`                  | Version fence, snooze wake column, until reset, done restore                                                         |
| `RestoreTerminal`                                                    | `Terminal` control only                                 | Reopening applied/unknown would allow a second dispatch                                                              |
| `ApplyStart`, `RejectRecheck`, `StaleApply`, `Attempt`, `ApplyAbort` | `apply` case before and after `observe`                 | Recheck source, observe-failure conflict, source mismatch stale, attempted unknown save, version/expiry/paused abort |
| `AbortStale`                                                         | post-`storage.sync` `!available()` branch               | Attempted card becomes stale, nothing sent                                                                           |
| `Dispatch`, `Applied`, `Unconfirmed`                                 | `host.invoke` action tool and result save               | One dispatch, applied receipt or unknown receipt                                                                     |
| `RestartCheck`, `RestartSend`                                        | eviction/new process on same storage                    | Recheck restarts open; attempted unknown stays terminal unknown                                                      |
| `Pause`                                                              | `command("pause")` / unavailable watch                  | Paused, checkpoint cleared, open/done retired stale                                                                  |
| `Delete`                                                             | `command("delete")` / `retire(remove)`                  | Cards deleted, rule gone, state resets                                                                               |

The chart `chart.viz` is the intended owner flow. The checked copy is
`work/formal-feed/chart.checked.viz`.

## Invariants and controls

Fixed config has all switches `TRUE`. Each negative control flips one switch and must break its rule.

| Invariant         | Statement                                                                                                   | Negative control   |
| ----------------- | ----------------------------------------------------------------------------------------------------------- | ------------------ |
| `NoInference`     | An unchanged read calls no model unless a manual run refreshes a stale or expired card                      | `Skip = FALSE`     |
| `Rechecked`       | A dispatch only follows a recheck whose fingerprint matches the card source                                 | `Recheck = FALSE`  |
| `Fresh`           | Stale version edits are never accepted                                                                      | `Fence = FALSE`    |
| `OneDispatch`     | At most one dispatch per card incarnation                                                                   | `Persist = FALSE`  |
| `TerminalReceipt` | Applied calls have one dispatch; applied/unknown have no pending request; terminal cards cannot be reopened | `Terminal = FALSE` |
| `NoLateEffect`    | A completed timeout run's late answer changes no state                                                      | `Expire = FALSE`   |
| `WakeArmed`       | `wake` equals `status = open /\ snooze`                                                                     | `Clear = FALSE`    |

`spock prove` checks the seven rules plus the auxiliary `shape` invariant (ui/status
mapping and the relationship between pending requests, receipts and sends) by induction.

## Conformance

`conform.ts` writes traces `watch`, `refresh`, `review`, `stale`, `recheckfail`, `apply`,
`applyedit`, `restart`, `restartcheck`, `unconfirmed`, `abortstale`, `failpause`,
`timeout`, `timeout-eval`, then `run.sh` feeds each to `tla_chart.py conform`. It calls
the real `openFeed` and `openAutomations`, SQLite via `node:sqlite` and the production
argument validation. The host supplies test sessions, a model response and MCP tools.
`storage.mjs` implements the SQL, transaction and sync operations used in these traces.
`hook.mjs` substitutes Workers-only imports in Node. The conformance
mapping uses `alpha`/`beta` as fingerprints 1/2, draft tokens 0/1, and hooks at
`host.invoke`, `storage.sync` and `tick` to observe `ApplyStart`, `Attempt`, `Dispatch`,
`Timeout` and `Pause`. Test actions assert production responses, card fields, dispatch
counts and payload arguments in addition to the trace check.

## Check results

At `0c9c9b5` the product implementation passed all 14 traces against the expanded model.
EveryState and Spock explored 71,762 states each. All seven rules held and each
checker rejected the corresponding negative controls. Spock discharged 327 obligations.
The two additional checks in the harness exercise the restore path for terminal cards
and verify that the pause alert fires once.

In disposable source copies the traces rejected each of these changes independently.
Restoring the source returned the suite to green.

| Rule            | Change to the production code                                 | Observed failure                     |
| --------------- | ------------------------------------------------------------- | ------------------------------------ |
| NoInference     | Disable checkpoint equality in `watch`                        | Second model call                    |
| Rechecked       | Ignore the changed fingerprint in `review`                    | Stale card applied                   |
| Fresh           | Remove the initial version guard                              | Old edit accepted                    |
| OneDispatch     | Omit `save(attempted)`                                        | Card still open at the sync boundary |
| TerminalReceipt | Allow restore regardless of status                            | Terminal card reopened               |
| NoLateEffect    | Ignore both the current run and abort signal after evaluation | Late answer advanced checkpoint      |
| WakeArmed       | Leave the wake column set in `wake`                           | Wake still armed after alarm         |

If a trace fails, compare its first mismatched observation with the action table above.
For example, `Attempt` must already show `unknown` before the sync callback is released.
If a change intentionally alters a transition, update both models and the traces,
regenerate the types with the pipeline in `run.sh`, and rerun the controls and generated tests.

## Bounds and risks

- One watch/card is modeled; applied/unknown terminal cards cannot be followed by a new
  watch run in the same trace (production creates a separate new card id and leaves the
  old receipt intact). Pruning to 20 cards, 100-card view limit, patterns, suggestions,
  ratings, dismiss and the `/original` endpoint are outside the model.
- `version <= 6`, `source` two values, abstract `expired` (set by `Age` or real `at=0`)
  and abstract snooze time bound the state graph. Multiple concurrent applies are
  modeled by one pending request plus a trace that asserts the second returns 409; a
  restart before a storage write is modeled by abandoning the promise and reinstantiating
  `openFeed` on the same database.
- `Pause` during an in-flight apply sync is modeled as `AbortStale`; rule edit/resume,
  revision bumps and MCP catalog revision changes are approximated by paused/expired
  availability. `resting` targets, scheduler alarm re-arming, `storage.sync` network
  failure, and watch edit while a run is active are not modeled.
- Intentional production behaviors called out as risks: manual refresh deliberately
  invokes the model on unchanged stale/expired input; apply is rejected while a card is
  snoozed (`until > now`); auto-pause or explicit pause retires open/done cards and
  clears the checkpoint; `unknown` does not distinguish "not sent" from "sent,
  unconfirmed" and has no automatic retry; `retire` now marks `done` cards stale too.
- The model serializes watch preparation and approval. Separate traces exercise competing approvals and an edit during recheck. Remote delivery and real Worker eviction are outside this check.
