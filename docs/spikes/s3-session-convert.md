# S3: pi-durable ↔ pi CLI session conversion

Question: can a pi-durable 1.6.0 session become a pi CLI 1.6.0 session file and come back without loss, and can the pi CLI continue it?

## Verdict: works with loss, in both directions

- **Cloud → CLI works.** pi 1.6.0 opened a converted file with `--session`, rebuilt the right model context (including the compaction, thinking, the tool result and the image) and appended a new turn. It only appends; it did not rewrite the file.
- **CLI → cloud works.** The CLI-continued file was imported into a new pi-durable JSONL store. All 10 original entries came back identical in `kind`, `model` and `data`. The fork and the compaction head landed on the same logical entries, and pi-durable then ran another turn on the imported session.
- **The losses are metadata and context-shaping entries, not messages** (list below). Ids are not stable across pi-durable, so chunk 7 needs an id map.

Message content needs almost no translation: a pi-durable entry's `model[0]` and a CLI `message` entry's `message` are the same pi-ai `Message` type (`user`, `assistant`, `toolResult`, `system`). Both packages use the same compaction wrapper text (`pi-durable/dist/harness/compaction.js:12`, `pi-coding-agent/dist/core/messages.js:7`).

## Setup

- `work/spikes/s3` (uncommitted) installs `@earendil-works/pi-durable@1.6.0` and `@earendil-works/pi-coding-agent@1.6.0`. The installed `pi` CLI is also 1.6.0.
- The model is pi-ai's faux provider (`@earendil-works/pi-ai/providers/faux`) on both sides, so there are no network calls or credentials. On the CLI side a 15-line extension registers it with `pi.registerProvider(faux.provider)`. Its scripted answer reports what context the CLI sent: the role string, plus whether the image, thinking, tool result, summary and fork text appear.
- `gen.mjs` builds a real pi-durable session with JSONL storage, `CodingTools` and a `NodeExecutionEnv` on `repo/`:
  - a turn with thinking, a real `bash` call (`cat README.md`) and its result;
  - a user turn with a PNG image;
  - `root.fork()` at the first answer, plus a turn on the fork;
  - a manual `compact()` with `keepRecentTokens: 20`, which writes `pi.compaction` with `head` = the image turn.
- `convert.mjs export|import` is the prototype converter. The CLI runs isolated: `PI_CODING_AGENT_DIR=agent-home pi --offline -ne -e faux-ext.mjs -nc -ns -np --no-mcp`.

## Evidence

```text
$ node gen.mjs
settled done ×3 · compaction {"status":"completed","result":{"submissionId":32}}
$ node convert.mjs export durable-session out/cli.jsonl $PWD/repo $PWD/local-repo
{"sessionId":"01a1fa85-…","entries":12,"conversations":2}
$ cd local-repo && pi … --model faux/faux-1 --session ../out/cli-continued.jsonl -p "Continue locally: what did we do?"
CLI-CONTEXT {"roles":"suuasu","image":true,"thinking":false,"toolResult":false,"summary":true,"fork":false}   exit=0
$ diff <(head -13 out/cli.jsonl) <(head -13 out/cli-continued.jsonl)   → first 13 lines unchanged; 3 lines appended
```

`suuasu` is the compaction's system checkpoint, the summary, the kept image turn and its answer, the CLI's new system diff, and the new prompt. The turns before the compaction are correctly out of context. The same run on an uncompacted export gives `usatauasu` with `image`, `thinking` and `toolResult` all true. Through `SessionManager.open()`, `getTree()` shows the fork as a sibling branch under `0000000f`. After `branch("0000001d")`, `buildSessionContext()` gives `usataua`: the shared prefix plus the fork's turn.

```text
$ node convert.mjs import out/cli-continued.jsonl durable-back $PWD/local-repo $PWD/repo
{"rootId":1,"idMap":{"00000007":7,"0000000a":8,…,"33cc668b":15,"71a0d82a":16,"ccb98d5f":17,"0000001a":24,"0000001d":25},"lost":[]}
$ node verify.mjs
original entries 10 identical after round trip 10 diffs []
convs A {"1":…,"20":{"parent":{"conversationId":1,"at":15},…}}   convs B {"1":…,"18":{"parent":{"conversationId":1,"at":11},…}}
compaction head A 16 B 12          (both = the image user entry)
durable continue: done "DURABLE-CONTEXT roles=suuauaus"
$ node convert.mjs export durable-back out/cli-again.jsonl …   (second trip)
session id changed | cwd same | entries 15, same id 3, changed 12 (0000000a->00000008 … 33cc668b->0000000f)
```

Real input: 40 recent local CLI sessions imported with 0 failures. They contained 1335 `message`, 57 `model_change`, 50 `thinking_level_change`, 88 `custom`, 14 `session_info`, 9 `context_edit` and 4 `custom_message` entries. No content was copied out; only counts were recorded.

## Field mapping

| pi-durable                                                  | pi CLI JSONL v3                                                                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| root `pi.provider.sessionId` (UUIDv7)                       | header `id`                                                                                                         |
| agent `cwd`                                                 | header `cwd`, remapped by prefix (cloud workspace root ↔ local checkout)                                            |
| agent `model`, `thinkingLevel`                              | leading `model_change`, `thinking_level_change` entries                                                             |
| `pi.user` / `pi.assistant` / `pi.tool-result` / `pi.system` | `message` with `message = model[0]`                                                                                 |
| entry `id` (session-wide integer)                           | `id` = 8-char zero-padded hex; `parentId` = previous entry on that conversation's path                              |
| `model[0].timestamp` (ms)                                   | entry `timestamp` (ISO); pi-durable entries carry no time of their own                                              |
| `pi.compaction` (`model` = wrapped summary, `head`)         | `compaction` (`summary` unwrapped, `firstKeptEntryId` = hex(head), `systemMessage` = folded `pi.system`s)           |
| `pi.reset`                                                  | `compaction` with `firstKeptEntryId` = its own id (retain-none); not exercised                                      |
| entry `edits`                                               | `context_edit` entries; not exercised                                                                               |
| ownerless fork (`parent.at`)                                | sibling branch in one file; the active conversation is written last, because the CLI's leaf is the file's last line |
| other kinds                                                 | `custom` with `customType` = kind                                                                                   |

On export, every entry also gets an extra `durable: {id, kind, data, byTaskId}` field. The CLI keeps unknown fields on lines it doesn't rewrite, which makes `data` (for example `diagnostics` and the compaction `reason`) and the exact compaction message survive a round trip.

## What is lost

- **Ids.** pi-durable mints its own integer ids on import, so CLI ids (`33cc668b`) and the session UUID don't survive cloud → CLI → cloud. Of 15 entries, 3 kept their id. Fixed with an id map (below).
- **CLI → cloud, dropped from pi-durable's model context.** These are stored as data-only `pi-cli.<type>` entries:
  - `custom_message` (extension context);
  - `context_edit` (could map to pi-durable `edits`; not done in the prototype);
  - `branch_summary`;
  - `bashExecution` / `custom` message roles (`!cmd`); none appeared in the 40 real files, so this is inferred from the CLI types.
- **CLI → cloud, kept only as data.** `session_info` (the session name, which belongs in the Home DO title), `label`, `usage` and extension `custom` state.
- **Model changes collapse.** `model_change` and `thinking_level_change` become the final agent choice; their position in the history is lost.
- **Compaction details.** CLI `tokensBefore` is set to 0 on export, and CLI `details` (read and modified files) has no pi-durable field.
- **Cloud → CLI.** `byTaskId`, task records, submissions, and the `pi.live`, `pi.inbox` and `pi.usage` documents don't carry over. Spend totals are rebuilt from the per-message `usage`. Task-owned (subagent) conversations are skipped. Export a settled session; an in-flight run does not transfer.
- **Not lost:** text, thinking blocks, tool calls and results (including `isError` and `durationMs`), user images (base64 inline), per-message usage and `stopReason`, forks/branches, and compaction boundaries. Images in tool results go through the same `Message` type and are expected to survive, but no test covered them.

## cwd

The CLI runs a session in its header `cwd`, and `--session` from another directory still uses that `cwd`. Export must therefore rewrite the prefix from the Workspace root to the local checkout path given by `raiden pull`, and import must do the reverse. Paths inside tool-call arguments and results are not rewritten. They stay as the cloud's absolute paths, which is harmless when tools used relative paths.

## What chunk 7 should build

1. A converter in both directions, in Effect, with Schema-decoded CLI JSONL on import. It is the fuzz target named in the plan. The mapping table above is the spec.
2. `raiden pull <id>`: read the settled Session DO's entries for the root and its ownerless forks, write `~/.pi/agent/sessions/--<local cwd>--/<ts>_<sessionId>.jsonl`, then `pi --session <id>`.
3. `raiden push`: import into a Session DO (pull sets the I6 `pulled` state and push clears it). Store a `cliId ↔ entryId` map and the CLI session UUID next to the transcript, so that a second pull reuses the same ids and the same file and appends only what changed. Without the map, every trip re-ids the file (measured above).
4. Map `context_edit` ↔ `edits`, and `session_info.name` ↔ the Home DO title. Treat `custom_message` and `branch_summary` on push as a known loss, and report each one to the user.
