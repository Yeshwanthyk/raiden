# Program

Coordinator: the parent thread. Each unit runs in its own child thread and worktree, branching from `main`. The coordinator reviews each unit's evidence, merges it to `main`, and updates this file.

| Unit                                      | Owner (model)                                  | Owns                                                      | Needs            | State                                                                    |
| ----------------------------------------- | ---------------------------------------------- | --------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------ |
| Foundation: lint stack, vendored Effect   | coordinator                                    | repo root                                                 | —                | done `ed106b4`                                                           |
| A. Shape brief                            | Opus 5.5                                       | `docs/shape.md`                                           | —                | done `345a64a`                                                           |
| B. Spike S1: container on a real repo     | Opus 5.5                                       | `work/spikes/s1`                                          | Cloudflare token | partial `92b105d`: Q3, Q4 from source; Q1, Q2 need a deploy              |
| C. Spike S2: PiHarness + ChatGPT token    | Opus 5.5                                       | `work/spikes/s2`                                          | ChatGPT sign-in  | done `7c57de5`: harness yes; ChatGPT blocked 403, needs a real token     |
| D. Spike S3: pi-durable ↔ pi CLI JSONL    | Opus 5.5                                       | `work/spikes/s3`                                          | —                | done `161d6bc`: works with loss; see `docs/spikes/s3-session-convert.md` |
| E. UI design                              | Fable 5.2                                      | `docs/ui/`                                                | —                | done `21a7b9e`                                                           |
| F. State model (I1–I6, statechart)        | Opus 5.5 high                                  | `docs/model.md`, `src/session/state.ts`                   | A                | done `86a2724`                                                           |
| G. Local stack = prod + verify-raiden     | Opus 5.5                                       | `wrangler`/`vite` config, `.agents/skills/verify-raiden/` | A                | done `eb4fd06`: pnpm check 47 tests; pnpm verify 8/8 locally             |
| Design challenge of A + F + E             | Fable 5.2 + GPT-6 Astra                        | read-only                                                 | A, E, F          | done: 12 findings, applied by F2                                         |
| F2. Model fixes from the challenge        | Opus 5.5 high                                  | `docs/model.md`, `src/session/`                           | challenge        | done: 124 tests, 17 planted breaks caught                                |
| H. Deploy raiden-dev (reuse scotty setup) | Opus 5.5 high                                  | `deploy/`, dev env, verify stage-dev                      | chunk 1          | running                                                                  |
| Chunks 1–8                                | Opus 5.5 each, reviewed by a separate Opus 5.5 | per chunk                                                 | F, G, spikes     | chunk 1 running                                                          |

Deferred from the chunk 1 review, each assigned to a later chunk:

- Typed error contract for session commands (`NoKey`, `BadBody`, `SubmitFailed` with refusals, per `docs/shape.md:116`); the composer shows only the message.
- Move `Conversation`/`transcript` into `src/protocol/` and memoize it in the chat.
- Reconnect at once after a rev gap (close code 4000).
- `SubmitBody.text`: non-blank and a max length.
