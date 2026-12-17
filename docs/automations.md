# Automations and proactivity in Raiden

Open **Desk → Automations → New automation** or **Actions → Automations** in a chat. Choose a Captain or Thread, an action, a schedule, a time zone and a model. The editor previews the next two dates in that zone. Each automation has its own model and effort. Changing a chat model or server default leaves saved automations alone.

## MCP watches

Ask a Captain or Thread to set up a watch, for example “Every weekday at 9 am Asia/Kolkata, check issue 42 with our GitHub connection and prepare a comment in Desk if it needs a reply. Use my current model.” The agent uses `watch_sources` to discover permitted reads and same-server actions. It can inspect, edit, pause, resume, run and cancel shared watches. A Subagent can manage only the watches it creates on its direct parent, using connections open to subagents. That restriction survives later edits. Scheduled tasks cannot create watches.

Watches created through chat are shared with the target and its Captain. Watches created in Desk default to private. Only you can change visibility, delete a watch, configure connections or confirm a proposed action. Sharing starts agent history at the newly shared revision. If MCP access or the tool definition changes, an outdated watch is hidden from agents. Review and save it with the new permissions in Desk.

1. Connect a trusted MCP server in Settings. Refresh older connections to discover their read-only annotations. Choose **Desk → Feed → New watch**. Pick a Captain or Thread, read tool and JSON arguments that return one stable result, such as an issue or a conversation. The server must declare the read tool read-only or expose a resource. A server can mislabel a tool, so check its behavior first.
2. Describe the draft you want. For example, “If this customer asked a new question, prepare a short answer using only the supplied facts. Otherwise return QUIET.” Choose a schedule, model and effort. The owner approves sending changed content to that model. A watch reads up to 48,000 characters, compares the trimmed response by SHA-256 and skips unchanged input before calling the model. Volatile timestamps can defeat this check. The model prepares at most one card per watch and has no tools.
3. Optionally select an action from the same server. Supply the target and other arguments. Set **Draft field** to a top-level string field such as `body`. Leave it blank for fixed arguments, in which case the draft is just a review note. The model cannot select the action, recipients or other arguments.
4. Save and choose **Run now**. Check the receipt for usage, errors or a link to the prepared item. In Feed, expand **Original**, edit and save the draft, and choose **Review changes**. Inspect every argument before **Confirm and apply**. Raiden rereads the source, checks access and card version, and records the attempt before calling the tool. The external app may still change between the read and write. If delivery is unconfirmed, inspect the app. Raiden never retries that write automatically.

**Later** snoozes the current watch item. **Done** moves it to History without applying anything. Both are reversible while the item is current. A replacement inherits the remaining snooze. Changed or paused watches retire pending approvals. Approval expires after seven days. Use **Run now** to refresh an expired card. Recheck and save a watch after a connection, access or tool catalog change. Deleting a watch removes its cards and receipts. History shows recent cards, with pending items first and up to 100 cards total. Rune lists pending cards and supports Later and Done. Editing, rating, confirmation and History open in web Desk.

Desk can suggest a weekly automation when the same owner request appears three times in a chat at least 20 hours apart. Only a digest is stored in the pattern table until the third occurrence. Suggestions expire after 35 days without a match. Dismiss or review the prefilled schedule, model and gate. Nothing is scheduled until the owner saves it.

## Run a task

**Run a task** is the default in the editor. Write self-contained instructions that describe the result you want and how to verify it. For example, ask a Captain in a project.

> Every weekday at 09:00 Asia/Kolkata, run the project tests. Fix any failures, rerun the affected tests and leave a diff for me to review. Use OpenCode Go DeepSeek V4.1 Flash on high.

Each admitted task starts a separate Thread with the target’s project and runner. A project run starts from a fresh checkout of the default branch. A project-free run gets a fresh file workspace without a shell. Neither copies the original chat, files or uncommitted work. This keeps the original chat free for other work and preserves each result for inspection.

The agent can use the available file, project and connected tools. Commands and external writes can have lasting effects. Only schedule work you want performed unattended. Task Threads cannot create more automations or delegate. A task can ask for a decision on Desk. That ends the scheduled run as **Needs input** and pauses the rule. Answer in the run Thread and resume the schedule when ready.

**Run now** uses the same tools as a scheduled run. Expand a receipt and select **Open run Thread** to see the transcript, review changes and continue the work. **Completed** means the agent returned a final response. Check the report and diff for evidence that the task succeeded. By default tasks run every time.

### Run only when something changes

Choose **Run when** to evaluate a deterministic gate before spending any model tokens. A false result or a repeat of the last completed key produces a **Quiet** receipt with zero tokens. It consumes no task allowance and starts no Thread. **Run now** honors the same gate.

| Run when                   | Condition                                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Every time                 | Run unconditionally. Use for fresh external data the other gates cannot observe.                                               |
| Default branch changes     | Read the latest GitHub commit before checking out the project. Run once, then when the commit differs. Requires GitHub access. |
| Published activity changes | Run once, then when the target’s published session state, revision or Desk facts change. A Captain includes its crew.          |
| Failing sessions change    | Run for a changed, nonempty set of session errors. Seeing all errors clear resets the comparison.                              |
| Custom JavaScript          | Evaluate a bounded function body on the same published facts. No network, files or tools.                                      |

A custom gate can return a boolean or an object with `wakeAgent` and an optional nonempty string `key` up to 512 characters. For example, run once for each new revision of the first failing session.

```js
const failed = facts.sessions.find((s) => s.ui._tag === "error");
return failed ? { wakeAgent: true, key: failed.id + "/" + failed.rev } : { wakeAgent: false };
```

The gate receives session IDs, titles, activity, summaries, UI state and revision in `facts.sessions`, brief titles in `facts.briefs` and track titles, statuses and steps in `facts.tracks`. The sandbox uses a fixed clock and random seed. Errors, invalid output and timeouts fail the run before inference. Three consecutive failures pause the rule. Only completed tasks advance the saved key. Editing the rule resets the comparison.

Use **Import .md** to copy up to 4,000 characters into the instructions. Review and edit them before saving. The schedule stores the text. Reimport to pick up later file edits.

## Manage automations

Type `$automations` in chat or ask for a schedule in plain language. The built-in [automations skill](../src/session/skills/automations.md) guides Captains and Threads through setup, gate selection and verification. Subagents can also use it for MCP watches. For example, ask “Run the tests on weekdays at 09:00 Asia/Kolkata only when the default branch changes. Use the same model as this chat.”

You can also schedule a read-only check in chat.

> Every weekday at 09:00 Asia/Kolkata, check this crew for newly failing Threads that still need attention. Use OpenCode Go DeepSeek V4.1 Flash on high and put new findings on Desk.

Then ask “Did the release check run?”, “Try it now”, “Switch the check to another model” or “Pause it”. Inspecting history costs no extra automation call. Normal chat costs still apply.

The owner manages every rule. By default, a Thread can manage its own rules and a Captain can manage its own and its direct Threads’ rules. Select **Only I can manage this automation and view its history** to disable chat access. That setting protects the definition and run history. Desk cards and separate run Threads remain visible. Only the owner can delete a rule or change access. Subagents cannot schedule tasks or activity checks. Automated runs have no scheduling tool.

### Check activity

A check reads the latest published title, activity, summary and status for its target. A Captain includes its active crew. It also reads matching Desk brief titles and track steps. It has no tools, raw transcript, files, shell or live CI access. A failure that clears between checks can be missed. Checks never submit chat messages, answer questions or start fixes.

A scheduled check skips inference if its snapshot is unchanged since the last successful check. **Run now** checks the current snapshot even if it is unchanged. A finding must cite a session in the snapshot. A matching previous finding still on Desk stays quiet. Deciding which changes matter is a model judgment.

### Run history

Open an automation and expand any run. The receipt records the trigger, due and start times, outcome and reason, saved model and effort, actual model and token and cost data when available. Estimates depend on provider reporting. An interrupted request can still incur charges. Each published finding links to its source and Desk brief. **View automation run** on the brief opens the exact receipt. Older runs are available in pages of 20. Deleting a rule or its target removes its history. Existing Desk cards and separate run Threads survive deletion of a rule. Delete a run Thread separately to remove its workspace.

| Outcome      | Meaning                                                                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Completed    | The task returned a final response. Open its Thread to inspect the work.                                                                         |
| Needs input  | Answer the question in the run Thread. The schedule is paused.                                                                                   |
| Running      | Work has started. **Cancel run** requests a stop and suppresses late delivery.                                                                   |
| Quiet        | No change, no new finding or a repeat of an open finding.                                                                                        |
| Brief posted | Desk accepted the finding.                                                                                                                       |
| Skipped      | The target was unavailable, busy, waiting, already being checked or changed during evaluation. The time window or a limit can also cause a skip. |
| Failed       | Check the gate, provider connection, model or response. Three consecutive failures pause the schedule and post one warning.                      |
| Interrupted  | The worker lost the result. The request is never automatically retried.                                                                          |
| Cancelled    | A stop was requested. Commands, charges or external changes already made can persist.                                                            |

### Schedule and limits

- **Daily, weekdays or weekly.** The saved time zone stays fixed when you travel. Effect Cron resolves daylight saving transitions. A repeated hour fires once. A missed wake can run once within ten minutes. Older slots are skipped without a backlog.
- **One active run per target.** Tasks run separately even if the target chat is busy. Scheduled checks skip busy targets. An explicit manual snapshot may run during a chat turn so a Captain can request one. Both kinds of activity check skip open questions and recheck the facts before delivery.
- **Pause** cancels outstanding work. **Resume** starts at the next future slot. **Run now** requires an active schedule and leaves that time alone. Settling a crew pauses its rules. Reopening a chat leaves those rules paused.
- **Edits** apply to future runs. A model-only edit lets an active run finish on its original model. Changing the action, gate, prompt or access cancels it. The server validates the provider and effort and never substitutes another model. After an Ollama tag change, edit and save to accept the new tag.
- **Per server** there are up to 32 saved rules and 100 task starts or check attempts combined in a rolling 24 hours. A task may make many model and tool calls. Home requests a stop after one hour and marks the run interrupted if no final response arrived. Deleting a rule does not reset the allowance. Checks accept up to 100 sessions and 48,000 characters of facts, request up to 4,096 output tokens and have a three-minute recovery deadline. There is no dollar cap.
- **Local** schedules run while the server is up. Cloud schedules run in the deployed Worker. The two servers have separate rules and credentials.

### Implementation

[Home](../src/home/object.ts) owns one alarm for login polling, the next schedule and recovery deadlines. The [scheduler](../src/home/automations.ts) advances the calendar and claims a unique scheduled instant in one SQLite transaction. Manual requests use an idempotency key. For tasks the run ID is also the Thread ID. [Session](../src/session/object.ts) checks that the claim is still active before submitting its first prompt. The task operation key keeps that prompt out of owner speech. Home consumes ordinary Session publications for progress, usage and completion. Cancellation queues a durable stop scoped to that first operation. A lost startup response never causes another dispatch. Check the Thread before starting a new run.

For activity checks the [model call](../src/home/check.ts) runs outside the transaction. A second transaction rechecks the target, saves the receipt and checkpoint, and publishes the [Desk card](../src/home/desk.ts). An interrupted claim becomes visible as interrupted after the deadline.

The [web client](../src/ui/automations.tsx) and [chat tool](../src/session/automation.ts) share the [request and response types](../src/protocol/automation.ts). The owner endpoint is `POST /api/automations`. Send `mode` as `task`, `check` or `feed` on create. For `feed`, select a pinned read and optional action from `GET /api/desk/tools`. Use `GET /api/desk/feed` for cards, `POST /api/desk/original` with the card ID as text for the saved original and `POST /api/desk/feed` for versioned reviews. Tasks accept `gate` values `always` (default), `commits`, `activity`, `failures` or `custom`. Supply `gateCode` only for a custom gate. Legacy rules and API creates without a mode remain read-only. Use `list` or `inspect` for reads. Pass `id` and the current `revision` for changes to existing rules. Writes require an `Idempotency-Key`. The tool derives caller identity from the Session and uses the tool call ID as its key. Home checks scope again for every action.

## Evidence and release checks

[Contract tests](../src/home/automations.test.ts) exercise workspace writes, a shell command and Git diff, question handling, the shared alarm, calendar, provider selection, a live Captain tool call, replay after eviction, scoped access, cancellation, overlap, repeated failures, recovery and history pagination. They use intercepted provider requests. Run them with `pnpm vitest run --project contract src/home/automations.test.ts`. Verify a deployed run separately on raiden-eval before shipping.
