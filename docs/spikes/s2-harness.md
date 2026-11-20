# Spike S2: PiHarness on agents 0.34 / pi-durable 1.6

Date: 2026-11-20. Branch `unit/s2-harness`.

## Short answers

| Question                                                            | Answer                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A turn runs in a DO under `wrangler dev`, and the live view streams | **Yes.** `session.watch()` streams the user entry, then the run and generation docs, then partial text, then the assistant entry. `viewState()` was removed in pi-durable 1.5, so use `watch()`.                                                                                                                                                                                                                        |
| A turn survives a hard kill of `wrangler dev` mid-turn              | **Yes, with no client call.** The Lifecycle alarm reopens the harness, and pi resumes on its own. A tool marked `replay: "safe"` runs again. An unsafe tool returns "interrupted and may have partially run" to the model. A generation cut off mid-stream is retried from scratch after about 4 s of backoff.                                                                                                          |
| A ChatGPT (Codex) subscription token from the device flow works     | **Not proven end to end.** The device flow starts fine, but nobody approved the code within 20 minutes, so no real token was issued. The provider is wired and per-request auth works: with no token, the turn fails with `Provider is not configured: chatgpt`. With a fake JWT, local `wrangler dev` gets chatgpt.com's **403 "Unable to load site" HTML** page, the same block ky works around for deployed Workers. |
| `submit` with the same id twice is applied once                     | **Yes.** The second submit returns `accepted: false`. This holds for concurrent duplicates, for duplicates after the op settles, and after 5 hard restarts. Content is not compared: the same id with different text is dropped silently.                                                                                                                                                                               |

## Setup

The scratch package was `work/spikes/s2`. It is gitignored and kept locally only. Its pins: `agents@0.34.0`, `@earendil-works/pi-durable@1.6.0`, `pi-ai@1.6.0`, `pi-schema@1.6.0`, `wrangler@4.166.0`. `wrangler.jsonc` sets `compatibility_date: 2026-09-23` and `nodejs_compat`, binds `ai` as `AI`, and binds the DO `SESSION` → `Session` with a `new_sqlite_classes` migration.

The Session DO has the mount below. Note the import paths and the factory shape.

```ts
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { openAICodexResponsesApi } from "@earendil-works/pi-ai/api/openai-codex-responses.lazy";
import { OPENAI_CODEX_MODELS } from "@earendil-works/pi-ai/providers/openai-codex.models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { PiHarness } from "agents/harness/pi";
import { Lifecycle } from "agents/lifecycle";
import { createAI } from "agents/models/pi-ai";

export class Session extends DurableObject<Env> {
  ai = createAI({ binding: this.env.AI });
  registry = createRegistry();

  harness = new PiHarness({
    harness: ({ storage, context, onWake }) => {
      const models = createModels();
      models.setProvider(this.ai.provider);
      models.setProvider(this.codex());
      this.registry.install({ name: "spike", sections: [...], tools: [...] });
      return Harness.open(storage, { models, registry: this.registry, onWake, onReport }, context);
    },
    defaults: { model: this.ai("@cf/deepseek-ai/deepseek-v4.1-flash-1017"), thinkingLevel: "low" }
  });

  lifecycle = Lifecycle.install(this).use(this.harness);
}
```

Each route took `?do=<name>` to pick the DO and called the session API:

- `/submit`: `session.submit(text, { operationId })`
- `/wait`: `session.wait(op)`
- `/pending`: `this.harness.pending({ session })`
- `/model`: `session.setModel`
- `/watch`: SSE summaries of `session.watch()` frames: entry kinds, length of the streaming text, `docs["pi.live"]` keys and `runFailure`
- `/chatgpt/begin`, `/chatgpt/poll`, `/chatgpt/forget`: the device flow, with the token kept in DO kv

Two test tools, `wait_safe` (`replay: "safe"`) and `wait_unsafe` (the default, unsafe), sleep N seconds. Each one logs `start #n` and `end #n` from a counter in DO kv, so a rerun is visible.

To force a restart, `restart.sh` SIGKILLs both the `wrangler dev` node process and `workerd`, then starts `wrangler dev --port 8799` again. Everything ran on local `wrangler dev`. The Workers AI binding is always remote, even in local dev.

## Q1: a turn with the live view

```sh
curl -sN "$B/watch" > logs/q1-watch.sse &
curl -s -XPOST "$B/submit" -d '{"text":"Say hello in five words.","operationId":"q1-op"}'
# {"operationId":"q1-op","session":"1","accepted":true}
curl -s "$B/wait?op=q1-op"
# {"status":"done","text":"Hello there, how are you?", ...}
```

The SSE frames, trimmed:

```
{"first":true,"entries":0,"lastKinds":[],"liveKeys":[]}
{"entries":1,"lastKinds":["pi.user"],"liveKeys":["run"]}
{"entries":2,"lastKinds":["pi.user","pi.system"],"liveKeys":["run"]}
{"entries":2,"liveKeys":["run","generation"]}
{"entries":2,"streaming":20,"tail":"Hello there, how are","liveKeys":["run","generation"]}
{"entries":3,"lastKinds":["pi.user","pi.system","pi.assistant"],"streaming":0,"liveKeys":[]}
```

The first frame after `watch()` is a full snapshot. Each later frame carries `ops`, which `applyImmutable` folds into the client copy, and a new `value`. Partial text lives in `docs["pi.live"].generation` until the assistant entry lands. Then `run` and `generation` are cleared. `entries` is a window: 50 entries, growing to 100, with `before` for paging.

## Q2: restart mid-turn

**Replay-safe tool** (op `q2-safe`, asks for `wait_safe` with 20 s). The process was SIGKILLed about 3 s into the tool. After the restart, no client request was sent.

```
[tool] wait_safe start #1 seconds=20
-- SIGKILL, restart --
[harness] factory open #1        <- alarm, not a client
[tool] wait_safe start #2 seconds=20
[tool] wait_safe end #2
```

`/wait?op=q2-safe` → `done`, "Done — waited 20 seconds.", and the counter shows `wait_safe: 2`.

**Unsafe tool** (op `q2-unsafe`, `wait_unsafe` 20 s):

```
[harness] factory open #1 t=1795204856828
[tool] wait_unsafe start #1 seconds=20 t=1795204859472
-- SIGKILL ~1795204862000, restart at 1795204866 --
[harness] factory open #1 t=1795204886868     <- alarm, ~20 s after restart
```

The tool did not run again; the counter stays at `wait_unsafe: 1`. Its result in the transcript is `[error] Tool wait_unsafe was interrupted and may have partially run`. The model answered that it would not retry, and the op settled `done`.

**Mid-generation** (op `q2-gen`, a 600-word story). The kill came after 264 streamed characters. After the restart, a `watch` request opened the harness at t=1795204960751. About 4 s later, the backoff after a failed model attempt, the generation started again from 0 and streamed to about 3730 characters. The transcript has exactly one `pi.assistant` entry, with `stopReason: stop`, and the op is `done`. The cut-off partial is discarded, not merged. pi-durable 1.5+ also defers progress writes (`persistWithinMs`, default 1000 ms), so a crash can lose up to about 1 s of live text even without a retry.

**What to mark replay-safe.** A safe tool runs again after a crash, possibly more than once. Mark a tool safe only if running it twice gives the same result and leaves the same state:

- Safe: file reads, `ls`/`glob`/`grep`, `git status`/`diff`/`log`, web fetch of a public URL, and computing a plan.
- Unsafe (the default): file writes and edits, shell `exec`, `git commit`/`push`, PR or issue creation, sending messages, and anything that spends money or calls an external API with side effects.

When a write tool is interrupted, the model is told and decides what to do, which is the behavior we want. To make a write tool safe, give it an idempotency key first, for example "write file X with content hash H".

## Q3: ChatGPT subscription via device flow

The flow follows ky's `src/providers/chatgpt.ts`:

```sh
curl -s -XPOST "$B/chatgpt/begin"
# {"status":200,"userCode":"TH1A-S6DBI","interval":5,"verify":"https://auth.openai.com/codex/device"}
```

The code was shown to the user, and `/chatgpt/poll` ran every 5 s for 15 minutes. A manual poll about 20 minutes after begin still returned `{"state":"pending","status":403}`. **Nobody approved**, so no real token was ever issued.

What could still be checked:

- **No token.** The session's model was set to `chatgpt/gpt-6-luna` and op `c-notoken` was submitted. It returned `unanswered`, `reason: model_error`, and `docs["pi.live"].runFailure.detail` was `"Provider is not configured: chatgpt"`. The apiKey `resolve` runs per request, so a token saved later works for the next turn with no reopen.
- **Fake JWT** (`alg: none`, with a `chatgpt_account_id` claim, so `extractAccountId` passes). Op `c-dummy` returned `unanswered`, `model_error`. The failure detail was chatgpt.com's HTML block page, "Unable to load site … Ray ID: a5da433818a3f46c". This came from **local** `wrangler dev`, not only from a deployed Worker. A 401 JSON would have meant the request reached the API. ky gets the same 403 HTML from deployed Workers and works around it with `viaCloudWhenTurnedAway` (ky `src/providers/sources/chatgpt.ts`), which retries through a container. A real token is unlikely to get past this, because the block happens before auth is checked. That is an inference: no real token was tested.

The provider, as built in the spike:

```ts
const provider = createProvider({
  id: "chatgpt",
  baseUrl: "https://chatgpt.com/backend-api",
  auth: {
    apiKey: {
      name: "ChatGPT sign-in",
      resolve: async () => (token ? { auth: { apiKey: token }, source: "..." } : undefined),
    },
  },
  models: Object.values(OPENAI_CODEX_MODELS).map((m) => ({ ...m, provider: "chatgpt" })),
  api: openAICodexResponsesApi(),
});
// stream / streamSimple wrapped to force { transport: "sse" }, as ky's `sending` does
```

pi-ai 1.6 also ships its own `openaiCodexProvider()`, with id `openai-codex` and OAuth through `lazyOAuth`. It expects pi's OAuth store rather than our Vault, so the hand-built provider above, ky's shape, fits raiden better. Codex model ids in 1.6: `gpt-5.6-luna/sol/terra`, `gpt-6-astra`, `gpt-6-luna`, `gpt-6-sol`, `gpt-6.1-sol/terra`, `gpt-6.2-astra/sol`.

## Q4: duplicate submit

```sh
# settled op, sent again
curl -s -XPOST "$B/submit" -d '{"text":"Say hello in five words.","operationId":"q1-op"}'
# {"operationId":"q1-op","session":"1","accepted":false}

# two concurrent submits with the same id
curl ... -d '{"text":"Name a color, one word.","operationId":"q4-op"}' & curl ... (same) & wait
# {"accepted":true}  {"accepted":false}   -> one turn, answer "Blue."

# same id, different text
curl ... -d '{"text":"Something else","operationId":"q4-op"}'
# {"accepted":false}   -> silently ignored

# after 5 hard restarts
# q1-op and q2-safe -> {"accepted":false}; transcript has 5 pi.user entries for 5 ops
```

`operationId` on PiHarness maps to pi's `requestId`, which is stored in the same SQLite as the transcript, so the dedupe survives restarts. Because the text is not compared, a client that reuses an id for new text loses that message without an error. The client must create a fresh id for each user send and reuse it only for retries of that send.

## API changes since ky (agents 0.30 / pi-durable 1.4)

**agents 0.30.1 → 0.34.0 (`agents/harness/pi`)**

| ky uses (0.30)                                                                    | 0.34                                                                                                |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `session.events()` (AgentEventStream)                                             | `session.watch(window?, context?)` returns a ConversationView, plus `session.entries(query, limit)` |
| `retry()`, `retryParked()`, the pending status `"parked"`                         | removed; use `continue({ operationId, notify })`                                                    |
| `harness.conversation(s).submit({..., requestId}, BACKGROUND_CONTEXT)` (internal) | public `session.submit(text, { operationId, whenBusy, whenIdle, onAbort, notify })`                 |
| `whenBusy: "steer"\|"queue"`                                                      | adds `"reject"`; new `whenIdle: "reject"`, `onAbort: "withdraw"\|"keep"`                            |
| sessions created implicitly                                                       | `root({ agent, init })` returns `{ session, created }`; `sessions.create/fork({ agent, init })`     |
| —                                                                                 | `signal(taskId, token, key, value)` for parked tools; `defaults.maxTurns`                           |
| `session.pending()`                                                               | only `harness.pending({ session })`                                                                 |
| factory without `onWake`                                                          | `onWake` existed in 0.30 too; pass it so alarms wake the harness                                    |

The new peer dependency is `@earendil-works/pi-schema`, and all pi peers are now `~1.6.0`.

**pi-durable 1.4 → 1.6**

- 1.5:
  - Removed `viewState()`, `documentState()`, `taskGraph()`, `watchEvents()` and `AgentEvent`.
  - Watch listeners now take `({ value, ops, retired }, ctx)`.
  - `ConversationView.entries` is a window, and `Conversation.watch(context, window?)` takes the window.
  - Progress writes are deferred (`persistWithinMs`).
  - Tasks that hit the restart limit now end instead of parking, and `retryTask` was removed.
- 1.6:
  - `RunEndTask` became `HookTask`.
  - Tools may park (`{ sleep | wait }`) and resume on a signal, and `SubmissionSettled` notifications were added.
  - The schemas moved to `pi.tool` v4 and `pi.generation` v3. Storage written by 1.6 cannot be opened by 1.5, so there is no rollback.
  - Codemode namespaces moved to `Extension.namespace`.
- Already in 1.4, and ky relies on it: `TaskRuntime.sleep()` removed, SQLite schema v2, a crash-loop guard (`restartLimit` 5), and `defineDoc` requires `checkpointWhen`.

The reference app (earendil-works/pi-durable-cloudflare `src/session.ts`) is on raw pi-durable 1.5.2. It wires its own alarm heartbeat plus `harness.resume()`. With PiHarness, `Lifecycle.install(this).use(harness)` does that for us: Q2 recovered with no code of ours.

## What later work should copy

**Worker + Session DO + live view**

- The mount above: per-object `createRegistry()`, `createAI({ binding })`, `models.setProvider(...)` inside the factory, `onWake` passed through, and `Lifecycle.install(this).use(harness)`. Add no alarm or resume code of our own.
- The live view comes from `session.watch()` per WebSocket. Send the first frame as a snapshot and later frames as `ops` for `applyImmutable`. Partial text comes from `docs["pi.live"].generation`, and errors from `docs["pi.live"].runFailure`, whose `detail` is the user-facing reason. Page older entries with `before`.
- Sends: the client creates one `operationId` per user message and resends it on reconnect. The server treats `accepted: false` as already applied, not as an error.
- Tools: default to unsafe. Mark only the read-only set safe.
- Proof that `wrangler dev` passes: kill and restart mid-tool, then check the tool counter and that the op settles `done`.

**Settings and providers**

- The ChatGPT provider is the `createProvider` shape above, with `apiKey.resolve` reading the stored login per request and the transport forced to SSE. Take begin, poll and renew from ky `src/providers/chatgpt.ts`.
- Plan for the chatgpt.com 403 HTML from Workers from the start. It showed up even under local `wrangler dev`. Use ky's `viaCloudWhenTurnedAway` container fallback, or treat ChatGPT as unavailable from the Worker. This needs a real approved token to settle.
- Check `runFailure.detail` for an HTML body and show "ChatGPT blocked this request" rather than dumping the page.
- The model picker calls `session.setModel({ provider, id })`. The Workers AI model comes from `this.ai(id)`.

## Limits

- Restarts were local SIGKILLs of `wrangler dev` and workerd, not a deployed redeploy. Deployed eviction goes through the same alarm path, but it was not measured.
- No ChatGPT turn ever completed, because nobody approved the device code. The 403 finding used a fake token.
- Only the Workers AI model (`deepseek-v4.1-flash-1017`) produced turns.
- Cleanup: tokens and device state were deleted from every DO (`/chatgpt/forget` on `s2`, `c1`, `auth`), `work/spikes/s2/.wrangler` was removed, and no token was written to any file.
