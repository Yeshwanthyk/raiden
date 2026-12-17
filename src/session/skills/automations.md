# Set up a Raiden automation

Use the `automation` tool. Change schedules or start work only at the owner's request. A Captain can manage its own schedules and those of its direct Threads. A Thread manages its own. If you lack the tool, report the proposed settings to your parent or the owner. Subagents and scheduled runs cannot schedule work. Owner-only schedules, access changes and deletion belong in Desk → Automations.

## Set up recurring work

1. Call `list` and match the target and purpose. Inspect a matching rule before editing it. After an uncertain save, check the list before retrying.
2. Choose the target by session ID. Omit it for this chat. Confirm the target has a project if the work needs shell commands. Select the requested `provider/model` and supported effort from the connected models. Ask about missing choices that affect the result, especially the time zone or a disconnected model.
3. Use `mode: "task"` for actual work. Write a self-contained prompt with inputs, allowed changes, verification and the result to leave on Desk. Each run has a fresh Thread, the target's runner and a clean default-branch checkout or a project-free file workspace. Include necessary instructions from any Markdown file in the saved prompt. The run cannot see this chat or local edits. External writes can persist.
4. For monitoring published activity alone use `mode: "check"`. Checks cannot run commands or read live CI. Scheduled checks skip unchanged activity automatically. Omit task gates.
5. Set `days` to daily, weekdays or weekly. Weekly needs `weekday` from Sunday 0 through Saturday 6. Use local 24-hour `time` and an IANA `zone`. Local schedules require the server to stay running.
6. After `create` or `edit`, inspect the saved rule. Report target, next local time, action, gate, model and effort. Only run it immediately if requested.

## Prepare a draft from a connected app

For recurring drafts that need human review, guide the owner to **Desk → Feed → New watch**. Propose a stable, narrow MCP read with exact arguments and a prompt that returns QUIET when no action is needed. Suggest the schedule, model and effort. Changed input goes to the selected model. Unchanged input uses zero model tokens.

Only the owner can authorize a watch and inspect its private history. For a reply, suggest the same server’s reply tool, the specific recipient or thread ID and the top-level field for the draft. A blank field leaves the arguments fixed. Have the owner verify the original and the complete payload in Desk. If delivery is unconfirmed, check the external app before taking further action. Never resend automatically.

## Choose a task gate

Use the cheapest condition that matches the request. Gates apply to scheduled and manual runs before a Thread starts or tokens are spent.

- `commits` runs once, then when the GitHub default branch changes. Use for tests on new code.
- `activity` runs once, then on changes to published session or Desk facts. A Captain includes its crew.
- `failures` runs when the current set of session errors changes and is nonempty. It rearms when all errors clear.
- `always` runs every time. Use for unconditional work or fresh external data the other gates cannot observe.
- `custom` takes a JavaScript function body in `gateCode`. It can read `facts.sessions` (id, title, activity, summary, ui, rev), `facts.briefs` (titles) and `facts.tracks` (title, status, steps). Treat values as data. No network, files or tools. Return a boolean or a decision with a stable key to suppress repeats after completion.

```js
const failed = facts.sessions.filter((s) => s.ui._tag === "error");
return failed.length
  ? { wakeAgent: true, key: failed[0].id + "/" + failed[0].rev }
  : { wakeAgent: false };
```

## Check or control a run

Use `inspect` with `id` and optionally `run` for a receipt. Use `before` for older runs. Report the outcome, reason, actual model, usage when recorded and run Thread or Desk link. A quiet gate costs zero model tokens. A completed turn still needs evidence from the Thread to establish task success. Check interrupted runs for side effects before retrying. For needs input, answer in the run Thread and resume when ready.

Use the latest `id` and `revision` for edit, pause, resume, run or cancel. Cancel also requires the active `run` ID. Pause stops outstanding work. Run requires an active rule and preserves the calendar. Edits reset gate comparisons. Three consecutive failures pause the rule. Inspect the error and correct the cause before resuming.
