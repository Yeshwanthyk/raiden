# Automations and proactivity in Raiden

Open **Desk → Automations** or **Actions → Automations** in a chat. Choose **New reminder** for a one-shot notice or a reminder about a current question. Choose **New automation** for a recurring task, activity check or MCP watch. The calendar editor previews the next two dates in the saved time zone. Changing a chat model or server default leaves saved calendar and draft model choices alone.

## Reminders and follow-ups

- **A notice** runs once at the chosen time and posts to Desk and the linked chat without calling a model. An offline server can deliver a still-active notice when it comes back; a late notice is marked in its receipt.
- **An unanswered question** brings the original question back to Desk, even if it was snoozed. Answering, withdrawing or replacing that exact question ends the reminder quietly. It never creates a new question or answers one for you.
- **A crew follow-up** watches a fixed set of direct child IDs (1–32). It waits until each shows as settled or PR open. If the captured assignments no longer match, it ends instead of following replacements. Ask the Captain or Thread to set `when.reports: true` to wait for the parent to accept a `done` or `failed` report for each captured assignment. A new assignment invalidates the group. A blocker, an unreported stop or a terminal status alone cannot satisfy this option. Check the reports for evidence of success.
- **An MCP follow-up** checks one pinned read when the source sends an event or on a read interval. Ask a Captain or Thread to create it. Choose a notice, a tool-free Desk draft or a scoped continuation. The event supplies neither the instructions nor authority to act.

Choose **Review reminder** to check its destination, message and timing. **Back to edit** keeps the form values. In a chat, a Captain or Thread can use `action: "preview"` with the proposed settings to see the resolved rule, evidence, cost and approval requirements. Preview validates the setup without saving, subscribing or reading the external source. A relative delay starts when you save.

For example, this `automation` tool call creates a notice in the current chat. The delay resolves to an absolute deadline on save. Use `when.at` instead for a future ISO timestamp with an explicit offset or `Z`.

```json
{
  "action": "create",
  "name": "Review rollout",
  "prompt": "Check the rollout report before increasing traffic.",
  "when": { "afterMinutes": 20 },
  "then": "notify"
}
```

Agent-created source rules and scoped continuations start **Awaiting owner approval**. Use the **Review automation** link in Desk, check the target, instructions, source arguments, condition, delivery and outcome, then choose **Approve and enable**. Only the owner can enable or re-enable a source follow-up or scoped continuation. This approval does not approve a future Feed action.

A scoped continuation (`then: "resume"`) uses the existing chat and its current model, not a fresh task Thread. It is not a new owner message. Its tools are limited to an allowlist of reads, asking the owner, reporting or posting a brief. No shell, writes, MCP calls, delegation or scheduling. It waits rather than interrupting a busy chat or an open question. **Completed** on this receipt means the chat accepted the turn; inspect the chat to see what it did.

Open the rule for its status, coverage and next check. **Pause** stops intake and holds accepted work. **Resume** keeps the checkpoint, pending events and any interrupted decision. A source without replay can miss changes during a pause. Cancel or delete to discard pending work. **Ended** means it will not run again, whether it delivered, went quiet or was cancelled. Read the last receipt to tell which. Trigger rules have no **Run now** or in-place **Edit**: pause or delete the old rule and create a replacement. The API and chat tool can also cancel a trigger rule with its `id` and `revision`, without a run ID. Pausing or cancelling stops new admissions. A turn already authorized by Home may finish admission after a pause. Check its chat if the receipt says the outcome is unknown. An applied external change stays in effect.

### Source conditions and coverage

Use `watch_sources` with `server` to pin a permitted read, and with `server` and `events: true` to discover that connection’s event types, selector schemas and delivery modes. A readable tool is not proof of event support. Executor’s `executor.app_event` requires a specific app and event; use only a delivery mode it advertises. An event requests a reread of the pinned source. Several events may result in one read; this is not a record of every occurrence.

| Condition           | What the rule checks                                                                                                                                                              |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `changed` (default) | Save a baseline on the first successful read, then act when the trimmed result differs.                                                                                           |
| `matches`           | Act when a dotted field in the JSON result exactly equals the configured string and the snapshot differs from the prior one. A missing field is unverified, not a negative match. |
| `unchanged`         | Take a complete baseline before the deadline, end quietly on a change, and act at the deadline only if a fresh, complete reread still matches.                                    |

### Choosing the evidence

Use `when.require: "latest"` for the current state of a ticket or check. For “tell me about every new message”, use `"each"` with `changed` and `notify`. For “only if there was no reply”, use `"absence"` with `unchanged` and a deadline. Both stronger modes require a trusted read that reports a complete time range. Discovery alone cannot certify that a mail, Linear or CI connector supports this. Use a read scoped to the relevant conversation or issue and the kinds of events that count.

A history read must return a JSON object like this, with timestamps in Unix milliseconds.

```json
{
  "complete": true,
  "from": 1797500000000,
  "through": 1797500600000,
  "items": [{ "id": "message-42", "title": "Reply received", "at": 1797500300000 }]
}
```

The first read sets a baseline. Each later read must cover the previous endpoint and move forward or stay there. Supply at most 100 distinct occurrences with stable IDs and immutable timestamps per read. Widening the window does not surface older history as new work. Missing intervals, stale data and incomplete pages block delivery. **Each** creates one Desk item per new occurrence. **Absence** needs a baseline before the deadline, disarms on a new occurrence and waits for coverage through the deadline. A source that only supports current snapshots can use the original `unchanged` comparison, which can miss a change that reverted. For ordinary time reminders, no source is needed.

For separate notices about a collection, set `when.collection` to `true` with `changed` and `notify`. The pinned read must start on page one and return an `items` array with unique string `id` and `title` fields. Home follows `nextCursor` by passing `cursor` to that same read. The last page must include `complete: true`. The limit is eight pages and 100 items combined. A failed or incomplete pass leaves the prior snapshot intact. The initial pass establishes a baseline. Subsequent passes update a separate Desk item for each new or changed subject and preserve its own snooze. Removed subjects produce no notice.

For `unchanged`, choose a JSON read that covers the full subject and explicitly reports `complete: true`. For a conversation, that means relevant received **and sent** messages, not unread search results or a single page. Empty, partial, paged, stale or failed reads, or a missing pre-deadline baseline, do not prove nothing happened. If the connection cannot supply that evidence, use a time reminder instead of an automatic follow-up. Even complete snapshots can miss changes that appear and clear between reads.

- **Snapshot interval** (`when.intervalMinutes`): use a stable read when no suitable event is available. A baseline or unchanged snapshot can produce a quiet receipt without inference. Local checks run only while the server is up.
- **Event polling** (`delivery: "poll"`): Home polls the advertised stream in pages of up to 50, saves the opaque cursor with accepted events, and schedules further pages when available. With no interval set, its idle poll target is one minute, subject to the server’s requested delay. No inbound callback is needed.
- **Signed webhook** (`delivery: "webhook"`): Home renews the subscription before its refresh deadline. Without an interval, a maintenance check alone cannot trigger a change notice. Set an interval to allow snapshot checks even without events, including when event polling or webhook maintenance fails. A gap, truncation or termination can leave coverage at **Delivery gap · checking current state only**. A quiet recovery read means the current state did not call for action, not that all events were seen. Three consecutive source failures pause the rule with a Desk warning. Resuming recovers the saved cursor and pending work. Busy chats wait without consuming this failure allowance.

Subscription renewal and cursor maintenance continue while a chat is busy or a model budget is exhausted. Home saves the operation, input boundary and observed checkpoint before asking a chat to run. After a lost reply, Home looks up that operation in the chat before retrying. Later signals stay pending for a separate decision. An interrupted draft with an uncertain model result ends for review. Check usage before replacing it.

### Cloud webhook setup

Use the HTTPS origin from which you create or enable the rule as owner. The sender must be able to `POST /hooks/events/<rule>/<revision>` on that origin. If Cloudflare Access protects the host, add a path-scoped Access application with a **Bypass** policy for `/hooks/events/*` only (or a narrower callback path). Keep Access on the rest of the host, including `/api/*`, and use the main Raiden host, not the preview origin. Never expose a local owner server for cloud webhooks. Use polling or snapshots on local servers unless the sender can reach an allowed loopback callback.

Raiden generates the callback secret, verifies signatures against the raw request body (256 KiB max; timestamp within five minutes), answers signed verification challenges, and binds deliveries to the subscription and rule revision. It deduplicates deliveries and acknowledges accepted work only after saving it. A `200` means receipt, not that a notice, draft or turn ran. Verify the sender’s signed challenge and a real event, then confirm the source read and receipt in Desk. If verification fails, check that the callback reaches Raiden without an Access login redirect and that the sender supports the discovered webhook mode. Never send owner credentials to the callback.

## MCP watches

Ask a Captain or Thread to set up a calendar watch, for example “Every weekday at 9 am Asia/Kolkata, check issue 42 with our GitHub connection and prepare a comment in Desk if it needs a reply. Use my current model.” The agent discovers permitted reads and actions with `watch_sources`. For event or interval triggers, see [source conditions and coverage](#source-conditions-and-coverage).

Watches created through chat are shared with the target and its Captain. Watches created in Desk default to private. Sharing starts agent history at the newly shared revision. If MCP access or the tool definition changes, an outdated watch is hidden from agents. Review the permissions and save or replace the watch in Desk.

1. Connect a trusted MCP server in Settings. Refresh older connections to discover their read-only annotations. Choose **Desk → Feed → New watch**. Pick a Captain or Thread, read tool and JSON arguments that return one stable result, such as an issue or a conversation. The server must declare the read tool read-only or expose a resource. A server can mislabel a tool, so check its behavior first.
2. Describe the draft you want. For example, “If this customer asked a new question, prepare a short answer using only the supplied facts. Otherwise return QUIET.” Choose a schedule, model and effort. The owner approves sending changed content to that model. A watch reads up to 48,000 characters, compares the trimmed response by SHA-256 and skips unchanged input before calling the model. A timestamp or counter in the result defeats this check, so ask the Captain or Thread to [ignore that field](#ignored-fields). The model prepares at most one card per watch and has no tools.
3. Optionally select a permitted action on the same or another connection. Pin the destination and arguments. **Draft field** accepts only a supported top-level text content field such as `body` or `comment`. Leave it blank for fixed arguments; the draft is then a review note. The model cannot select the destination, action, recipients or other arguments.
4. Save and choose **Run now** for a calendar watch. Check the receipt for usage, errors or the prepared item. In Feed, expand **Original**, edit and save the draft, and choose **Review changes**. Inspect the destination and every argument before **Confirm and apply**. For a cross-server action, confirm the destination explicitly. Raiden rereads the source, checks access and card version, and records the attempt before calling the tool. The external app may still change between the read and write. If delivery is unconfirmed, inspect the destination. Raiden blocks another send on the same watch, an identical request from another watch and a revised draft against the same pinned source and destination arguments while the outcome is uncertain. In **History → Record delivery status**, record the outcome you verified at the destination. This releases the hold without retrying the write.

**Later** snoozes the current watch item. **Done** moves it to History without applying anything. Both are reversible while the item is current. A replacement inherits the remaining snooze. Changed or paused watches retire pending approvals. Approval expires after seven days. Use **Run now** to refresh an expired calendar-watch card. An ended one-shot draft can still be reviewed until its approval expires. Deleting a watch removes its cards and receipts. History shows recent cards, with pending items first and up to 100 cards total. Rune lists pending cards and supports Later and Done. Editing, rating, confirmation and History open in web Desk.

Desk can suggest a weekly automation when the same owner request appears three times in a chat at least 20 hours apart. Only a digest is stored in the pattern table until the third occurrence. Suggestions expire after 35 days without a match. Dismiss or review the prefilled schedule, model and gate. Nothing is scheduled until the owner saves it.

### Ignored fields

`feed.ignore` on the `automation` tool or API lists up to 10 fields of a JSON result to leave out of the unchanged-source comparison. Use dotted keys, with `*` for every item of an array, for example `["fetchedAt", "items.*.updatedAt"]`. The last part must name a field. A key containing a dot, `*` or a space cannot be ignored. A result that is not JSON is compared whole. The model still receives the full result. Ignored fields do not apply to collections, `each` or `absence`, which compare items instead.

Approval ignores nothing: **Confirm and apply** compares the full result with the original the draft was prepared from, and a changed ignored field makes the card stale. An action on a read whose ignored field changes every time therefore cannot be approved; pin a read without that field instead. The web editor does not show ignored fields. Saving a watch there keeps them unless you choose a different read tool.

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

The owner manages every rule. A Thread can manage shared rules on itself; a Captain can also manage shared rules on its direct Threads. Select **Only I can manage this automation and view its history** in the calendar editor to protect the rule and run history from chat access. Desk cards and separate run Threads are not hidden by that setting. Only the owner can configure connections, change rule access or a saved source or destination, delete rules, or confirm a proposed action. A Subagent can manage only the calendar watches it created on its direct parent using connections open to Subagents. That audience survives edits. Automated turns cannot schedule work.

### Check activity

A check reads the latest published title, activity, summary and status for its target. A Captain includes its active crew. It also reads matching Desk brief titles and track steps. It has no tools, raw transcript, files, shell or live CI access. A failure that clears between checks can be missed. Checks never submit chat messages, answer questions or start fixes.

A scheduled check skips inference if its snapshot is unchanged since the last successful check. **Run now** checks the current snapshot even if it is unchanged. A finding must cite a session in the snapshot. The model also sees the check's last five posted findings (up to 600 characters each), with their dates and whether each is still open on Desk, and is told to report only what is new, materially changed or recurring after it was closed. These findings are not part of the snapshot, so a post never triggers another run. An exact repeat of a finding still on Desk stays quiet. Deciding which changes matter is a model judgment.

### Run history

Open an automation and expand any run. The receipt records the trigger, due and start times, outcome and reason, saved model and effort, actual model and token and cost data when available. Estimates depend on provider reporting. An interrupted request can still incur charges. Each published finding links to its source and Desk brief. **View automation run** on the brief opens the exact receipt. Older runs are available in pages of 20. Deleting a rule or its target removes its history. Existing Desk cards and separate run Threads survive deletion of a rule. Delete a run Thread separately to remove its workspace.

| Outcome      | Meaning                                                                                                                                                        |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Completed    | A task returned a final response, or the linked chat accepted a scoped continuation. Inspect the chat for the result.                                          |
| Needs input  | Answer the question in the run Thread. The schedule is paused.                                                                                                 |
| Running      | Work has started. **Cancel run** requests a stop and suppresses late delivery.                                                                                 |
| Quiet        | Nothing to deliver: for example, a baseline, a repeat, an answered question or a disarmed deadline. Read the receipt for the reason.                           |
| Brief posted | Desk accepted the finding.                                                                                                                                     |
| Skipped      | The target was unavailable, busy, waiting, already being checked or changed during evaluation. The time window or a limit can also cause a skip.               |
| Failed       | Check the gate, provider connection, model or response. Three consecutive failures pause the schedule and post one warning.                                    |
| Interrupted  | The worker did not recover a result in time. Calendar requests are not automatically dispatched again. Check the linked chat or source before manual recovery. |
| Cancelled    | A stop was requested. Commands, charges or external changes already made can persist.                                                                          |

### Schedule and limits

- **Daily, weekdays or weekly.** The saved time zone stays fixed when you travel. Effect Cron resolves daylight saving transitions. A repeated hour fires once. A missed wake can run once within ten minutes. Older slots are skipped without a backlog.
- **One active calendar run per target.** When automations on the same target fall due together, they run one after another. A waiting one retries every 15 seconds and is skipped once, with a receipt, if the target is still taken after ten minutes. **Run now** does not wait. Tasks run separately even if the target chat is busy. Scheduled checks skip busy targets. An explicit manual snapshot may run during a chat turn so a Captain can request one. Both kinds of activity check skip open questions and recheck the facts before delivery. Triggered notices do not wait for the run slot; triggered drafts and continuations do.
- **Calendar controls.** **Pause** cancels outstanding work, including a run waiting for its target. **Resume** starts at the next future slot. **Run now** requires an active schedule and leaves that time alone. Settling a crew pauses its rules. Reopening a chat leaves those rules paused.
- **Edits** apply to future runs, including one waiting for its target. Changing the schedule so its next time moves drops the waiting run. A model-only edit lets an active run finish on its original model. Changing the action, gate, prompt or access cancels it. The server validates the provider and effort and never substitutes another model. After an Ollama tag change, edit and save to accept the new tag.
- **Per server** there are up to 32 saved rules, including paused rules and excluding ended rules, and in a rolling 24 hours 100 automation starts or attempts and 60 million tokens. Once either is reached, new runs are skipped, including **Run now**, and the receipt says when capacity returns. Skipped calendar runs are not queued; a follow-up stays pending and checks again every 15 minutes. Tokens include cache reads. Tasks, checks and drafts report theirs. A scoped continuation counts as a start only, because its chat reports one total for all its work. So does a run whose model call failed without reporting usage. Runs already under way may finish past the daily limit. Draft and scoped continuation follow-ups also have a 12-per-rule allowance in that window. Notices do not use model quota. Deleting a rule does not reset the allowance. There is no dollar cap.
- **Per run.** A task may make many model and tool calls. Home stops one that passes 20 million tokens while it is working and marks it **Failed** with the reason. The total arrives after each model call, so a task can end slightly over. Home also requests a stop after one hour and marks it interrupted without a final response. Activity checks accept up to 100 sessions and 48,000 characters of facts and request up to 4,096 output tokens. Checks and follow-up claims have a three-minute recovery deadline. Source reads must return nonblank text at most 48,000 characters long. Delays and explicit intervals accept 1–525,600 whole minutes. A follow-up queues up to 1,024 pending event signals and retains up to 100 recent run receipts; history is not a delivery ledger.
- **Local** schedules run while the server is up. Cloud schedules run in the deployed Worker. The two servers have separate rules and credentials.

### Implementation

[Home](../src/home/object.ts) owns one alarm for login polling, the next schedule and recovery deadlines. The [scheduler](../src/home/automations.ts) advances the calendar and claims a unique scheduled instant in one SQLite transaction. Manual requests use an idempotency key. For tasks the run ID is also the Thread ID. [Session](../src/session/object.ts) checks that the claim is still active before submitting its first prompt. The task operation key keeps that prompt out of owner speech. Home consumes ordinary Session publications for progress, usage and completion. Cancellation queues a durable stop scoped to that first operation. A lost startup response never causes another dispatch. Check the Thread before starting a new run.

For activity checks the [model call](../src/home/check.ts) runs outside the transaction. A second transaction rechecks the target, saves the receipt and checkpoint, and publishes the [Desk card](../src/home/desk.ts). An interrupted claim becomes visible as interrupted after the deadline.

For [trigger rules](../src/home/follow-ups.ts), Home owns schedules, event receipts, cursor checkpoints, renewals and retries. The [receiver](../src/home/event-receiver.ts) binds callbacks to rule revisions and persists accepted deliveries before acknowledgement. Home checks pinned access again after the source read and leaves arrivals during a claimed read pending. Session checks the live claim before admitting a scoped turn and recovers admission by operation ID. If Session accepted a turn but Home lost the reply, Home records the original decision without starting a second turn. If Session confirms that the request never arrived, Home rechecks the source before retrying. A reply received in the meantime can cancel a no-reply reminder.

The [web client](../src/ui/automations.tsx) and [chat tool](../src/session/automation.ts) share the [request and response types](../src/protocol/automation.ts). Use `POST /api/automations` as owner. On calendar create send `mode` (`task`, `check` or `feed`); legacy calendar creates without a mode stay read-only. On trigger create send `when` and optionally `then` (`notify` by default), without calendar settings or task gates. A source trigger also requires `feed`; `then: "draft"` requires a model. `coverage` describes current limits, and `ended` distinguishes a terminal trigger from a paused one. For `feed`, select a pinned read and optional action from `GET /api/desk/tools`. Use `GET /api/desk/feed` for cards, `POST /api/desk/original` with the card ID as text for the saved original and `POST /api/desk/feed` for versioned reviews. Tasks accept `gate` values `always` (default), `commits`, `activity`, `failures` or `custom`; supply `gateCode` only for a custom gate. Use `list` or `inspect` to read, and pass `id` and the current `revision` to change an existing rule. Writes require an `Idempotency-Key`. The chat tool derives caller identity from the Session and uses the tool call ID as its key. Home checks scope again for every action.

## Evidence and release checks

[Follow-up contracts](../src/home/follow-ups.test.ts) cover one-shot reminders, unanswered questions, restart, cancellation, crew readiness and a real Session running against a scripted provider. [MCP integration tests](../src/home/events-integration.test.ts) cover the Worker callback route, signed renewal and replay, cursor recovery, fallback, revocation and independent collection snoozes. [EveryState and Spock](../formal/automation/README.md) check bounded delivery and effect models. [Hegel](../verification/automation/README.md) exercises the production Home scheduler against simulated admissions.

[Calendar contract tests](../src/home/automations.test.ts) exercise the shared alarm, calendar and gates, provider selection, question handling, workspace and shell work, access, cancellation, eviction recovery and history. Run them with `pnpm vitest run --project contract src/home/automations.test.ts`. The [webhook receiver](../src/home/event-receiver.test.ts), [MCP discovery and polling](../src/home/mcp-events.test.ts) and [scoped continuation](../src/session/follow.test.ts) contracts use controlled connections. Before relying on a deployed rule, verify an actual signed delivery or poll and its resulting receipt on `raiden-eval`.
