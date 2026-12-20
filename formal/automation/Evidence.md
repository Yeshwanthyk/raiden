# Evidence model (EveryState)

Run `bash formal/automation/evidence.sh` from the repository root. It uses
`formal/feed/tla_chart.py` (`everystate 0.4.12 (e89e0c5)`) with a 60-second
timeout per rule batch and writes logs to `work/formal-automation/`.

`Evidence.tla` models the decision flow in `src/home/follow-ups.ts`:
`Claim` (`claim`), fresh `EvaluateFresh` (`execute`, `conditionOf`,
`decisions.freeze`), retry `Recover`/`ReplayAbsent` (`follow_decisions.get`,
`host.lookup`, fresh evaluation after confirmed non-admission), `Accepted`, and `LostAck`
(`complete(..., retry)` keeping the frozen decision and pending events).
`version` is the snapshot observed by the feed; `baseline` is the rule
checkpoint; `inputState` is the pending/handled disposition of event inputs
A and B; `evidence` is the version each disposition is attributed to;
`through` is `follow_state.through_seq`; `frozenVersion`/`frozenThrough` are
the persisted decision fields; `admitted` is Session's durable request-key
receipt. `firstVersion`, `firstFrontier` and `committedVersions` are audit
bookkeeping for the frozen evidence and committed receipt versions.

`BeforeAdmission` interrupts the request before Session accepts it. Only an
authoritative absent lookup releases the decision for fresh evaluation. It
keeps the original operation and the set of claimed inputs. An accepted lookup
commits the frozen version even if the source has since changed.

## Rules

| Rule                       | Property                                                                                                                                        | Negative control                                                                                                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ExplicitDisposition`      | Every accepted input is pending, quiet or delivered; quiet never covers an admitted operation and delivered always does.                        | `FreezeVersion` off: snapshot returns 0 after a lost ACK; the retry marks the admitted input quiet (8 steps).                                                                   |
| `FrozenVersionAttribution` | A dispatched operation settles at the version it first observed; an undispatched batch may be quiet; baseline only moves to committed versions. | `FreezeVersion` off: retry recomputes the evidence version to 2 (8 steps); return-to-0 variant marks an admitted input quiet (8 steps).                                         |
| `NoBeyondFrozenInputs`     | No operation handles an input beyond the frontier frozen at its first dispatch.                                                                 | `FreezeInputs` off: B arrives during A's in-flight decision and is settled by A's operation (`handledBy = <<1,1>>`, 6 steps).                                                   |
| `RecordedEvidence`         | Every disposition's evidence names a version actually committed by a dispatched decision.                                                       | `FreezeVersion` off: A settles with evidence 2 while committed versions are `{0,1}` (9 steps).                                                                                  |
| `QuietAfterDelivery`       | A later quiet disposition must use the version frozen by the earlier dispatched delivery.                                                       | `FreezeVersion` off: after A's lost ACK at 1 and B returning to 0, B is disposed quiet at 0 while the earlier delivery froze 1 (11 steps). This is the old replay swallowing B. |
| deadlock                   | Every reachable state has a successor.                                                                                                          | checked in every run (`holds`).                                                                                                                                                 |

Baseline `Evidence.cfg`: **every rule holds · 342 distinct states, depth 20**.
`EvidenceVersion.cfg` (`FreezeVersion = FALSE`, `FreezeInputs = TRUE`):
**4 broken · 666 distinct states, depth 21** — breaks `ExplicitDisposition`,
`FrozenVersionAttribution`, `RecordedEvidence` and `QuietAfterDelivery`, while
`NoBeyondFrozenInputs` and deadlock hold. `EvidenceInputs.cfg`
(`FreezeVersion = TRUE`, `FreezeInputs = FALSE`): **1 broken · 384 distinct
states, depth 20** — breaks `NoBeyondFrozenInputs` only. Every rule is checked
in every run.

## Exact bounds and non-goals

One rule, one source with three observed versions (0, 1, 2), including return
to baseline 0 -> 1 -> 0. Two ordered inputs A then B; A and B can be accepted
before the first evaluation (latest-state coalescing), B can arrive while A's
reply is in flight, or B can arrive after A's lost ACK while A's decision is
frozen. At most two operations, one active attempt at a time, one operation ID
persisted across retries, an accepted request with lost acknowledgement or an interruption before admission. No clock,
step bound, symmetry or state filter. No fairness or liveness rule is claimed.
The model does not cover feed polling/subscriptions, pause/revoke, crew,
draft/model inference, delivery to Desk/Chat, target busy admission, or live
Worker/Session transport; it treats each Home transition as atomic and treats
the source version as an opaque fingerprint identity.
