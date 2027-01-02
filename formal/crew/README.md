# Who answers a child’s question?

A child sends its question to the session that assigned the work. That parent can answer from the brief or escalate the original question. After escalation the owner answers the child directly. Ordinary messages keep the question open.

## Reproduce

Run `pnpm formal crew`. The checked versions were EveryState 0.4.12 and Spock 0.18.0. Output goes to `work/formal/crew`. Run `pnpm formal` for every suite.

| Transition    | Implementation                                | Required effect                                                                                   |
| ------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Report        | `Session.#state`, `fold`, `readyView`         | Record the call and tell the parent. Block settlement. Leave Desk untouched.                      |
| Escalate      | `Home.childMeta`, `Session.reviewQuestion`    | Only the direct parent can promote the original call. A repeated promotion has no second effect.  |
| Begin         | `Session.reviewQuestion`, `Session.#answer`   | Check the current call and who can answer it. Protect a parent answer from concurrent escalation. |
| Steer         | `Session.deliver`, `Session.#submit`          | Preserve the open call.                                                                           |
| Finish, Retry | `Session.#answered`, `Session.#recoverAnswer` | Append one resolution for a matching accepted input. A stale call cannot close a replacement.     |

The TLA+ and Spock models cover one question and two overlapping attempts. The controls disable parent review, allow unrelated messages to resolve a question, or allow two resolutions. Each must violate its designated invariant. The corrected model has eight reachable states. Spock also checks induction with the answer count tied to the terminal state. These models assume atomic transitions and successful delivery. They do not establish eventual response, network availability, SQLite durability or conformance of the running code. The Worker tests exercise those boundaries with scripted model responses.

## What a child is told, and where it starts

`Brief` models one brief, from the moment a Thread reads the owner's standing rules to the child's clone, while the owner keeps changing those rules. `Current` says a brief carries the rules in force when it was composed. `Same` says a retried delivery carries the same brief. `Based` says a child given a base never starts from the default branch.

| Transition | Implementation                                 | Required effect                                                                                                                |
| ---------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Owner      | `createRulesTool`, `openRules`                 | Keep only text quoted from an owner message. Drop by exact text.                                                               |
| Resolve    | `Session.#commit`, `probeCommit`               | Turn a branch into one commit. Refuse the spawn if GitHub has none.                                                            |
| Compose    | `Session.enclose`, `Session.standing`, `ruled` | Read the rules after the GitHub lookup, then freeze the text and base under one key.                                           |
| Deliver    | `Home.spawnChild`, `Session.begin`             | Store the base with the child. Include it in the digest that identifies a repeat.                                              |
| Retry      | `openAssignments().freeze`                     | Return the frozen brief. Never read the rules again for the same key.                                                          |
| Clone      | `Session.#base`, `Session.#checkout`           | Start the branch at the base commit.                                                                                           |
| Down       | `Event.clone_failed`                           | Fail with a retry when GitHub cannot give the head or the AGENTS.md at the base commit. Never fall back to the default branch. |

`before` reads the rules before the lookup and breaks `Current`. `retry` composes again on a retry and breaks `Same`. `main` falls back to the default branch and breaks `Based`. A rule changed after composition reaches the child with the next message, not the one already frozen.

## When a pull request needs its Thread

`Pulls` models one CI failure or review on a linked pull request. `Kept` says a recorded failure always reaches the Thread. `Woken` says it costs at most one turn.

| Transition     | Implementation                         | Required effect                                                        |
| -------------- | -------------------------------------- | ---------------------------------------------------------------------- |
| Look           | `Session.#look`, `newsOf`, `pulled`    | Mark the news seen and queue the event in the same turn of the object. |
| Claim, Deliver | `openEvents().wake`, `Session.#roused` | Take the queued events once and submit them under the claim's key.     |
| Again          | `Session.#submit`                      | A repeated submission with that key starts no second turn.             |
| Clear          | `openEvents`                           | Delete the batch only after it was accepted.                           |

`before` marks the news seen and queues it in two steps, so a crash between them breaks `Kept`. `double` submits without a key and breaks `Woken`. The model assumes that the watch runs. It does not cover GitHub being down, a pull request linked for more than 14 days, or an owner comment on their own pull request, which looks the same as the agent's.

The Worker tests for both are in `src/session/direction.test.ts`.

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
