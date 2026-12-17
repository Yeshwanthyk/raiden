# Automations and proactivity in Raiden

Open **Desk → Automations → New automation** or **Actions → Automations** in a chat. Choose a Captain or Thread, a question, a schedule, a time zone and a model. The editor previews the next two dates in that zone. Each check has its own model and effort. Changing a chat model or server default leaves saved checks alone.

## One automation, two ways to manage it

You can also ask a Captain in chat.

> Every weekday at 09:00 Asia/Kolkata, check this crew for newly failing Threads that still need attention. Use OpenCode Go DeepSeek V4.1 Flash on high and put new findings on Desk.

Then ask “Did the release check run?”, “Try it now”, “Switch the check to another model” or “Pause it”. Inspecting history costs no extra automation call. Normal chat costs still apply.

The owner manages every rule. By default, a Thread can manage its own rules and a Captain can manage its own and its direct Threads’ rules. Select **Only I can manage this automation and view its history** to disable chat access. That setting protects the definition and run history. Published findings still go to Desk. Only the owner can delete a rule or change access. Subagents and the model performing a check have no scheduling tool.

### What the check can see

A check reads the latest published title, activity, summary and status for its target. A Captain includes its active crew. It also reads matching Desk brief titles and track steps. It has no tools, raw transcript, files, shell or live CI access. A failure that clears between checks can be missed. Checks never submit chat messages, answer questions or start fixes.

A scheduled check skips inference if its snapshot is unchanged since the last successful check. **Run now** checks the current snapshot even if it is unchanged. A finding must cite a session in the snapshot. A matching previous finding still on Desk stays quiet. Deciding which changes matter is a model judgment.

### Run history

Open an automation and expand any run. The receipt records the trigger, due and start times, outcome and reason, saved model and effort, actual model and token and cost data when available. Estimates depend on provider reporting. An interrupted request can still incur charges. Each published finding links to its source and Desk brief. **View automation run** on the brief opens the exact receipt. Older runs are available in pages of 20. Deleting a rule or its target removes its history. Deleting just the rule leaves existing Desk cards in place.

| Outcome      | Meaning                                                                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Running      | A check has claimed its target. **Cancel run** attempts to abort inference and discards any late result.                                         |
| Quiet        | No change, no new finding or a repeat of an open finding.                                                                                        |
| Brief posted | Desk accepted the finding.                                                                                                                       |
| Skipped      | The target was unavailable, busy, waiting, already being checked or changed during evaluation. The time window or a limit can also cause a skip. |
| Failed       | Check the provider connection, model or response. Three consecutive failures pause the schedule and post one warning.                            |
| Interrupted  | The worker lost the result. The request is never automatically retried.                                                                          |
| Cancelled    | The check stopped before publication.                                                                                                            |

### Schedule and limits

- **Daily, weekdays or weekly.** The saved time zone stays fixed when you travel. Effect Cron resolves daylight saving transitions. A repeated hour fires once. A missed wake can run once within ten minutes. Older slots are skipped without a backlog.
- **One check per target.** Scheduled checks skip busy targets. An explicit manual snapshot may run during a chat turn so a Captain can request one. Both paths skip open questions and recheck the facts before delivery.
- **Pause** cancels outstanding work. **Resume** starts at the next future slot. **Run now** requires an active schedule and leaves that time alone. Settling a crew pauses its rules. Reopening a chat leaves those rules paused.
- **Edits** apply to future runs. A model-only edit lets an active run finish on its original model. Changing the prompt or access cancels it. The server validates the provider and effort and never substitutes another model. After an Ollama tag change, edit and save to accept the new tag.
- **Per server** there are up to 32 saved rules and 100 model attempts in a rolling 24 hours. Deleting a rule does not reset the allowance. Checks accept up to 100 sessions and 48,000 characters of facts, request up to 4,096 output tokens and have a three-minute recovery deadline. There is no dollar cap.
- **Local** schedules run while the server is up. Cloud schedules run in the deployed Worker. The two servers have separate rules and credentials.

### Implementation

[Home](../src/home/object.ts) owns one alarm for login polling, the next schedule and recovery deadlines. The [scheduler](../src/home/automations.ts) advances the calendar and claims a unique scheduled instant in one SQLite transaction. Manual requests use an idempotency key. The [model call](../src/home/check.ts) runs outside the transaction. A second transaction rechecks the target, saves the receipt and checkpoint, and publishes the [Desk card](../src/home/desk.ts). An interrupted claim becomes visible as interrupted after the deadline.

The [web client](../src/ui/automations.tsx) and [chat tool](../src/session/automation.ts) share the [request and response types](../src/protocol/automation.ts). The owner endpoint is `POST /api/automations`. Use `list` or `inspect` for reads. Pass `id` and the current `revision` for changes to existing rules. Writes require an `Idempotency-Key`. The tool derives caller identity from the Session and uses the tool call ID as its key. Home checks scope again for every action.

## Evidence and release checks

[Contract tests](../src/home/automations.test.ts) exercise the shared alarm, calendar, provider selection, a live Captain tool call, replay after eviction, scoped access, cancellation, overlap, repeated failures, recovery and history pagination. They use intercepted provider requests. Run them with `pnpm vitest run --project contract src/home/automations.test.ts`. Verify a deployed run separately on raiden-eval before shipping.
