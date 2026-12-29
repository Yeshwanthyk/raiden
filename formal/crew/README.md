# Who answers a child’s question?

A child sends its question to the session that assigned the work. That parent can answer from the brief or escalate the original question. After escalation the owner answers the child directly. Ordinary messages keep the question open.

## Reproduce

Run `bash formal/crew/run.sh` from the repository root. The script uses the invariants skill’s `tla-chart` by default. Set `TLA_CHART` to another executable copy supporting `--require-rule` and `SPOCK` to override the Spock binary. The checked versions were EveryState 0.4.12 and Spock 0.18.0. Output goes to `work/formal/crew`. Run `bash formal/run.sh` separately for the checkout and recovery models.

| Transition    | Implementation                                | Required effect                                                                                   |
| ------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Report        | `Session.#state`, `fold`, `readyView`         | Record the call and tell the parent. Block settlement. Leave Desk untouched.                      |
| Escalate      | `Home.childMeta`, `Session.reviewQuestion`    | Only the direct parent can promote the original call. A repeated promotion has no second effect.  |
| Begin         | `Session.reviewQuestion`, `Session.#answer`   | Check the current call and who can answer it. Protect a parent answer from concurrent escalation. |
| Steer         | `Session.deliver`, `Session.#submit`          | Preserve the open call.                                                                           |
| Finish, Retry | `Session.#answered`, `Session.#recoverAnswer` | Append one resolution for a matching accepted input. A stale call cannot close a replacement.     |

The TLA+ and Spock models cover one question and two overlapping attempts. The controls disable parent review, allow unrelated messages to resolve a question, or allow two resolutions. Each must violate its designated invariant. The corrected model has eight reachable states. Spock also checks induction with the answer count tied to the terminal state. These models assume atomic transitions and successful delivery. They do not establish eventual response, network availability, SQLite durability or conformance of the running code. The Worker tests exercise those boundaries with scripted model responses.

## Regression history

The identifiers below refer to the history of crew orchestration and its evaluator. The table distinguishes generated properties from examples that need a particular sequence of real Durable Object calls.

| Prior changes                               | Property or check                                                                                                                            | Location                                                                           |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 61ad333, 297301f, 5da6130                   | Reject illegal mixed batches before spawning. Check each tool tier before and after eviction with an exhaustive matrix.                      | `src/session/subagents.test.ts`, `reported.test.ts`                                |
| 8bf3078, 6af8002, e1a6085, d3d1ef3          | Vary sign-in state, saved defaults, per-call and per-task overrides. Exercise model changes during pending reviews.                          | `src/session/models.test.ts`, `subagents.test.ts`, `fold.test.ts`                  |
| 38e672f, 25eac49, 49641b9                   | Vary Unicode, missing files, reserved markers, sender classes, log replay and transcript pages. Long patch listing has fixed boundary cases. | `src/session/words.test.ts`, `read.test.ts`, `report.test.ts`, `subagents.test.ts` |
| fa61a83, 1152e08                            | Generate fan-out, retry batches, unreadable rows and older reports. Exercise delayed delivery, stop and eviction in the Worker.              | `src/session/reported.test.ts`, `report.test.ts`                                   |
| 047bfd9, 21c1631, f283808                   | Vary unrelated input, stale calls and duplicate events. Race answer against escalation and restart between acceptance and resolution.        | `src/session/fold.test.ts`, `ask.test.ts`                                          |
| 198e063, 68bba30, 6cb4f2a, 67532a4, 90c905b | Generate queue edits, interrupt and restart. Replay Box claims, apply the wake budget and deliver overflow once.                             | `src/session/queue.test.ts`, `src/box/waking.test.ts`                              |
| 08d70d6, 4028b7a, 58caa5f, 51cfda9          | Compare all caller/member combinations with generated trees. Vary deletion, reparenting, settlement, revisions, spend and Desk cleanup.      | `src/home/object.test.ts`, `desk.test.ts`                                          |
| a0a3684, 283d45c, c5e1df2, 8dfc550          | Vary report destinations, overlapping IDs, stop timing, takeover, successful reads, check commands, later edits and explicit answer targets. | `eval/score.test.ts`                                                               |

Historical UI layout, provider outages, deployment failures and removed shipping flows have no universal generated oracle here. The eval still enforces each task’s session cap. A paid run with additional nested workers needs a separate budget.

## Local simulation

Run `pnpm sim:crew` for the current checkout. It uses local Workerd and SQLite, with one warm-up and seven timed samples. Each cycle checks 12 member lookups including three misses, ordered crew listing, refusal to settle a busy subtree, and selection of the three most recent owner keys. The changing scenario publishes a new status and checks that revision every cycle. Compare the median milliseconds divided by cycles per sample. The shortest individual phases can fall below timer resolution.

The small case has two descendants, 24 unrelated sessions and 32 submissions. The medium and wide cases have 16 and 128 descendants respectively, each with 4,096 unrelated sessions and 2,048 submissions. Both live and settled descendants are represented. The measurement excludes cold start, inter-object transport, message content and file loading, model work and sandbox time. A local speedup applies only to these operations.

The settlement case alternates eight individual RPCs and one batch against the same local Home. Each of the eight Threads has three workers. Setup and final state assertions run outside the timer. The samples include the local RPC round trip and scheduling sandbox rest. They exclude actual sandbox shutdown. Durations are in milliseconds, so small differences near one millisecond are imprecise.
