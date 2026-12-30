# Crew handoffs

## Using the tools

Give each child a prompt. Add `scope`, `success` and an exact `check` command when applicable. For example, a Captain can send this to `subagent_spawn`.

```json
{
  "kind": "thread",
  "title": "Preserve staged files",
  "prompt": "Fix checkout recovery after eviction.",
  "scope": "Keep the existing save format readable.",
  "success": "A staged file and a later edit both survive a restart.",
  "check": "pnpm check",
  "words": 1
}
```

The parent freezes the rendered brief, original excerpts, source IDs, file IDs and resolved model per child operation before dispatch. A retry reuses them. A correction goes through `subagent_send` as a new operation. The latest placed assignment supplies the current check. `words` selects direct owner messages. Threads receive one by default and Subagents receive none. A Thread may pass on the latest already granted excerpts with `inherit`. It defaults to zero. The owner text budget is 32 KiB of whole message blocks and the rendered brief is capped at 128 KiB. A brief transfers no checkout. Resume the same writer for dirty work.

Use `report` or `ask_owner` directly as the sole tool call in a response. A mixed response refuses the terminal effect. Another call in that response may still run. A child can add `decision` and `next` to its report. A `done` report is refused once per assignment when its repository check failed or went stale. The child sees the command and the reason, and can fix it or report again. The next report is accepted whatever its check state. A missing check is never refused, nor is any report filed during report-only recovery. Missing evidence and nonzero exits remain visible to the parent. The existing outbox also returns available facts if a child finishes without filing a report.

## Reading the result

A Captain can read one child with `subagent_status` and inspect saved changes with `subagent_diff`. For a group, use this in Code Mode.

```js
const { rows } = await tools.subagent_snapshot({ ids: ["child-a", "child-b"], evidence: true });
return rows.filter((row) => row.check !== "passed");
```

The version 1 snapshot accepts up to eight IDs. It reads published crew state and optionally asks authorized descendants for current evidence. An unavailable ID reveals no title or transcript. A busy child cannot confirm a pass. With `RAIDEN_SUPERVISE=1`, Captain scripts use read-only tools with a five-second deadline, eight nested reads and at most 4,000 output tokens. Each Captain inspection waits up to three seconds. Direct crew actions, Desk, skills, memory and project-free file work remain available. Assign shell commands, external tools, builds and CI waits to a Thread.

| Host result    | Meaning                                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| `passed`       | The observed command exited zero, its input and saved output matched, and the current saved revision still matches. |
| `failed`       | Same identity checks, with a nonzero exit.                                                                          |
| `stale`        | The command changed its inputs, the paired runner landed different files, or the checkout changed later.            |
| `unverified`   | Evidence is missing, in progress or for a different operation, required command or backend.                         |
| `not_required` | A project-free assignment has no repository check.                                                                  |

The command must be a standalone root invocation from [the supported list](../../src/session/handoff.ts) with no custom environment or setup override. An explicit requirement narrows that list to one command. Beginning a new matching attempt supersedes the previous result. The host measures the Git base, HEAD, non-ignored working tree and staged index. Paired runners additionally compare the path, mode and content hashes sent and landed. Ignored dependencies, external services, test quality and remote CI heads are outside this evidence. A prior report retains its original observation. Inspect the current one before accepting work. Settlement and shipping remain separate decisions.

## Reuse, recovery and cost

The Worker bindings below are independent. Each defaults to off and only the string `1` enables it. Leave them unset for the standard rollout.

| Binding               | Effect when enabled                                                                                               |
| --------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `RAIDEN_SUPERVISE`    | Restrict Captain tools and Code Mode and let the Captain coordinate without a checkout when the head probe fails. |
| `RAIDEN_REPORT_RETRY` | Allow one extra model call to request a structured report after a prose answer.                                   |
| `RAIDEN_PROBE_GO`     | Check OpenCode Go access with a short inference before allocating a new child.                                    |

Check `subagent_status` before opening a workstream. Continue on the existing id with `subagent_send` to keep its branch and history. A new assignment with the same open Thread title gets the existing id and a choice to send or pick a distinct title. A title alone never authorizes automatic redirection.

Home checks the model and effort before registering a fresh child. With `RAIDEN_PROBE_GO=1`, OpenCode Go gets a short model-specific inference probe. Concurrent starts share a probe. Success is cached for five minutes and refusal for thirty seconds at most, in memory. A credential change invalidates both. The spawn tool records reported probe usage. Other providers get catalog and sign-in checks only.

With `RAIDEN_REPORT_RETRY=1`, a child ending a delegated assignment in prose gets one report-only continuation. The original answer remains available on fallback. The Captain receives a short summary and proof excerpt with full questions, failure reasons, verdicts and report numbers. Use `subagent_read` with `id` and `report` to retrieve omitted details. Recheck the saved revision before accepting the work.

Run `pnpm eval compare before.json after.json --json` with one or more pairs. Use separate Captains on matching fixture commits, models and tasks. Side labels do not select a deployment. The result includes unsuccessful attempts in the spend and elapsed time per verified outcome. Missing histories or missing usage suppress ratios. Estimates are marked separately from provider billing. First action measures the observed first successful edit or command call. Review time starts at observed parent receipt and ends at a successful direct inspection or follow-up for that child. Missing observations remain null.

## Reproduce the checks

Use an installed checkout with Node 22.22.2 or compatible, Python 3, Git and Cargo. Run from the repository root.

```sh
pnpm check
RAIDEN_SUPERVISE=1 RAIDEN_REPORT_RETRY=1 RAIDEN_PROBE_GO=1 pnpm exec vitest run src/home/object.test.ts src/session/reported.test.ts
pnpm formal
bash formal/handoff/exercise.sh
```

[The TLA+ model](Handoff.tla) and [Spock model](Handoff.spock) follow one assignment, one check and repeat delivery. EveryState checks reachability, deadlocks and that every assignment ends with an acknowledged report, assuming turns end and delivery and confirmation are fair. The model covers the opt-in supervision and recovery policies. Spock checks the eight safety rules and proves them inductively. Each rule has a failing control. Disabling acknowledgment separately breaks liveness, as does dropping the fallback for a child that stops after a refusal.

| Rule      | Code exercised                                         | Failure injected                          |
| --------- | ------------------------------------------------------ | ----------------------------------------- |
| Bounded   | Report-only continuation                               | A second recovery after prose             |
| Stable    | Assignment freeze and replay                           | A retry replaces the brief                |
| Direct    | Terminal registration and live tool slot               | A nested or mixed call files a report     |
| Current   | Check receipt and revision comparison                  | Changed work keeps a passing check        |
| Single    | Refusal saved per assignment                           | A replayed call is refused a second time  |
| Warned    | Refusal of a done claim on a bad check                 | The claim is accepted without a refusal   |
| Once      | Frozen SQLite batch, submission key and acknowledgment | A retry produces another logical delivery |
| Available | Captain capability filter                              | Captain runs a blocking command           |

The model treats transitions as atomic. It cannot prove runtime latency, storage durability, test completeness or delivery across an indefinite outage. [Worker contracts](../../src/session/reported.test.ts) exercise real Session and Home objects with scripted model responses. The paired-runner tests use a simulated runner. The formal checks do not require a live provider.

[The exercise script](exercise.sh) installs Hegel 0.6.7, Jazzer.js 4.0.0 and esbuild 0.28.2 under ignored `work/handoff-tools`. It bundles the production exports in [boundary.ts](boundary.ts). The Worker has no dependency on these packages.

- [Hegel](properties.mjs) runs 1,000 assignment and SQLite outbox cases, 1,000 check histories and 500 terminal and Captain cases, seeded with 20261217. The adapters use in-memory KV and Node SQLite.
- [Trace replay](trace.mjs) maps two scripted executions to the TLA+ actions. It counts distinct batch IDs across a simulated lost acknowledgment. A disposable copy with the revision comparison disabled must fail conformance.
- [Jazzer](fuzz.mjs) instruments the bundled handoff code, excluding external libraries. It starts with Unicode, reserved markers and oversized text, and keeps discoveries in `work/handoff-tools/corpus`. The budget is 20,000 inputs or 60 seconds, 4 KiB per input, 3 seconds per invocation and 1,536 MiB RSS. The target expands some inputs across the owner text limit. It checks attachment selection, report framing, invalid reports and attempts to supply host facts.
