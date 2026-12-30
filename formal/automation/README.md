# Automation delivery and effect checks

Run `bash formal/automation/run.sh` from the repository root. The runner uses `formal/feed/tla_chart.py` for EveryState 0.4.12 (`e89e0c5`) and to resolve Spock 0.18.0. EveryState starts a fresh search per rule batch (60-second timeout each); Spock uses `--no-cache --ignore-expect`, exact explicit-state search without a state cap, and Z3 induction (10 seconds per obligation). Engine binaries can be cached; verdicts are not. Logs, mutant configs and JSON counterexamples are in `work/formal-automation/`.

These are **contract models**. Only Delivery is also compared with [recorded runs of the real Home code](#recorded-runs-of-the-home-code). The delivery boundary is Home's automation ledger and alarm (`src/home/automations.ts`, `Home.alarm` in `src/home/object.ts`) to Session admission (`followAutomation` in `src/session/object.ts`). The separate effect model is the reservation contract at the Home/Feed review boundary (`src/home/feed.ts`), not a port of delivery.

## Additional checks in the same run

- [Scheduler](Scheduler.md) checks alarm selection, lease renewal, exclusive targets, budgets, snooze and progress across 11,994 states. Its clock runs through eight ticks with three actions, two targets, two sources and one possible crash.
- [Evidence](Evidence.md) checks 342 states with two overlapping inputs. An accepted request keeps its original version after a lost reply. A confirmed missed request gets a fresh source check. Both keep the original set of inputs.

Each count belongs to a separate bounded model. The runners also disable individual guards and require the expected rules to fail.

## Delivery (EveryState)

Home owns `ledger`, `stamp`, `gen`, and the frozen claim `op`. `Receive` commits a receipt and pending work together; `Claim` selects one occurrence, `Confirm` records only that occurrence, and `Cancel` gives stale work an explicit disposition. Session owns the operation's admission count `starts`. `Start` rechecks busy and generation before a new admission. Replaying an already accepted operation reads the existing admission even if the target became busy or the generation changed; it does not authorize a new start or a stale Home confirmation. `phase` represents the RPC handoff, not durable evidence that Home received a reply. `armed` represents a scheduled next opportunity to advance pending work, not a durable due time. A Home crash erases this wake but preserves receipts and the claim; `Restart` rebuilds the wake from pending work. `seen` and `bad` are model bookkeeping.

| Rule                       | Negative control and counterexample                                                                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ScopedReceipts`           | `Scope`: accept the unbound scope. `ScopedKey`: use only the raw event ID and collapse two distinct authorized receipts.                                   |
| `WakeArmed` and `Progress` | `Rearm`: a busy alarm consumes the last wake. `Recover`: restart does not re-arm from persisted work. Both strand a pending occurrence even with fairness. |
| `NoBusyStart`              | `BusyGuard`: claim while free, become busy, then start.                                                                                                    |
| `NoLateStart`              | `Fence`: claim, replace the rule, then start the old execution.                                                                                            |
| `NoLateConfirm`            | `Publish`: start, replace the rule, then publish the old confirmation.                                                                                     |
| `Once`                     | `Dedup`: admit, lose the reply, and start again with the same operation.                                                                                   |
| `NoLostOccurrence`         | `Freeze`: claim A, accept B during A's operation, then acknowledge both after admitting only A. Progress alone still passes.                               |

All seven safety invariants, per-receipt progress and deadlock checking passed: **3,807 reachable states, depth 20**. Every control broke its named rule; both wake controls also broke progress.

**Exact bounds.** Two bound scopes/rules share one target, with three eligible occurrences: A and B have different event IDs in the same scope; A and C have the same event ID in distinct scopes. One unbound scope is present but only admitted by a mutant. An occurrence may replay arbitrarily without changing fixed model state; B first arrives only during A's claim. There is one claim at a time, one generation change for A/B's rule (1 → 2; C's stays 1), one target busy interval, one lost admission reply, and one Home crash/restart. A replacement fences old pending work; it cannot undo a turn already admitted. All due work is immediately eligible. No clock, step-depth cutoff or additional state filter is used.

**Progress assumptions.** `Progress` means each pending receipt eventually reaches `done` (Session admitted, not execution succeeded) or `cancelled` (invalid generation). Weak fairness applies to freeing the target, restarting Home, claims, admission/recovery, confirmation and cancellation. Arrivals, replacement and faults are optional. A permanently busy target, failed restart, missing provider event or indefinite message loss is outside the claim. The model treats each action as atomic and does not prove storage/RPC atomicity or that the product can enforce the fence at the point of admission.

### Recorded runs of the Home code

`conform.ts` runs the real `src/home/automations.ts`, `follow-ups.ts` and `feed.ts` in Node on in-memory SQLite and a mocked clock. The target Session, MCP source and webhook receiver are fakes, so **this proves Home only**. It does not cover the real Session's admission, `Home.alarm` or Durable Object storage. Each run must be a behavior of `Delivery.tla`.

| Trace          | What happens                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------ |
| `normal`       | A is delivered while B arrives, then B, then the same event ID for another automation. Repeats change nothing.     |
| `lost`         | The Session accepts, the reply is lost, and the event repeats. Home finds the first admission and does not resend. |
| `busy`         | The target is busy twice, then free. Home keeps the same operation.                                                |
| `restart`      | Home restarts after saving its claim and before asking the Session.                                                |
| `timeout`      | The reply outlives the run's deadline. The next run confirms, and the late reply changes nothing.                  |
| `stopped`      | The automation is stopped after the claim. The Session's check with Home refuses the start.                        |
| `deleted`      | The automation is deleted with an event pending.                                                                   |
| `deleted-late` | The automation is deleted after the Session accepts. The late reply records nothing.                               |

`ledger`, `stamp`, `gen`, `op` and `armed` are read from `follow_events`, `follow_state`, `automations` and Home's next alarm. Deletion leaves no row, so a pending event that disappears is recorded as `cancelled`, and a missing automation as generation 2. `starts`, `target` and the reply come from the fake Session.

The runner breaks a copy of `follow-ups.ts` in two ways, and both traces must be rejected: `forgotten-ack` leaves the delivered event pending, and `second-delivery` drops the saved decision and operation after a lost reply, so the event starts twice.

The model is narrower than the code in two places. Its `Claim` needs a target that is not busy, but Home cannot see that and claims first, so here the target becomes busy after the claim. One real operation also covers every event pending when it is claimed, while the model claims one at a time, so `conform.ts` never has two waiting to be claimed.

## Feed approval authority (Spock)

Run `bash formal/automation/spock.sh Authority`. The model explores **234,304 distinct states, depth 23**. Z3 discharges **1,182/1,182 obligations** for six safety properties together with the state shape. Each negative control must return the expected invariant and a trace.

| Property    | Boundary                                                                      | Guard removed             |
| ----------- | ----------------------------------------------------------------------------- | ------------------------- |
| Grant       | Rule is active and both its revision and the tool pin still match at dispatch | `revoked`                 |
| Current     | A new proposal supersedes the earlier card before dispatch                    | `replaced`                |
| Frozen      | Approval binds the version, arguments, revision, tool pin and audience        | `unfenced`                |
| Destination | The owner confirms the destination on apply and reconciliation                | `wrong_dest`              |
| Evidence    | The fresh read matches the fingerprint on the approved card                   | `stale_read`              |
| Once        | No second dispatch while the preceding send is unresolved                     | `card_only`, `unreserved` |

In `src/home/feed.ts`, `review` starts a read, checks the response, reserves the intent before I/O and passes a final authorization check to `executeMcp` in `src/home/mcp.ts`. The model allows an edit, replacement, permission change or source change between these steps. An independent flag records a lost reply until reconciliation. Cancelling a reservation cannot pay for another send. A second attempt may follow a confirmed result.

Bounds include one business intent, two reusable card slots, two rule revisions with distinct audiences, two possible source fingerprints, one tool revision change and one review in flight. Repeated review cycles are allowed. The model treats dispatch and the returned or lost reply as one transition. It checks the evidence at reread and does not guarantee that remote data stays unchanged after that point. It assumes correct intent derivation, authentic owner commands and truthful reconciliation. Concurrent network calls, cross-rule identity, storage failures and progress require separate tests.

## External effect intent (Spock)

Before sending an approved effect, reserve the **business intent**, not the review card. Losing a response preserves its reservation; a replacement card for that intent cannot trigger another send. Reconciliation closes the intent without sending again. The positive check explored **7 states**; induction discharged **14/14 obligations** for `shape` and `once`. Disabling shared reservation (`card_only`) or skipping the pre-I/O reservation (`late_write`) reaches the same six-action failure: confirm → dispatch → lose reply → replace → confirm → dispatch. The runner requires the second dispatch to violate `State::once`, not merely an expected-status exit.

**Exact bounds and non-goals.** One already-authorized business intent, one initial card and at most one replacement while unknown; integer send count with a guard below two so a mutant can exhibit a duplicate. No second distinct intent, card identity derivation, grant/version checks, remote effect semantics or guarantee of reconciliation. One local send does not prove one remote effect or provider success. Neither model checks signature/authentication, expression evaluation, cursor transactions, quotas, clock/backoff correctness, multiple simultaneously claimed operations, UI attention state, or the code paths end to end.
