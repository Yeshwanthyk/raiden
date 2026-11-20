# Program

Coordinator: the parent thread. Each unit runs in its own child thread and worktree, branching from `main`. The coordinator reviews each unit's evidence, merges it to `main`, and updates this file.

| Unit                                    | Owner (model)                                  | Owns                                                      | Needs            | State                                                                    |
| --------------------------------------- | ---------------------------------------------- | --------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------ |
| Foundation: lint stack, vendored Effect | coordinator                                    | repo root                                                 | —                | done `ed106b4`                                                           |
| A. Shape brief                          | Opus 5.5                                       | `docs/shape.md`                                           | —                | running, branch `unit/a-shape`                                           |
| B. Spike S1: container on a real repo   | Opus 5.5                                       | `work/spikes/s1`                                          | Cloudflare token | running, branch `unit/s1-container`                                      |
| C. Spike S2: PiHarness + ChatGPT token  | Opus 5.5                                       | `work/spikes/s2`                                          | ChatGPT sign-in  | running, branch `unit/s2-harness`                                        |
| D. Spike S3: pi-durable ↔ pi CLI JSONL  | Opus 5.5                                       | `work/spikes/s3`                                          | —                | done `161d6bc`: works with loss; see `docs/spikes/s3-session-convert.md` |
| E. UI design                            | Fable 5.2                                      | `docs/ui/`                                                | —                | running, branch `unit/e-ui`                                              |
| F. State model (I1–I6, statechart)      | Opus 5.5 high                                  | `docs/model.md`, `src/session/state.ts`                   | A                | waiting on A                                                             |
| G. Local stack = prod + verify-raiden   | Opus 5.5                                       | `wrangler`/`vite` config, `.agents/skills/verify-raiden/` | A                | waiting on A                                                             |
| Design challenge of A + F + E           | Fable 5.2 + GPT-6 Astra                        | read-only                                                 | A, E, F          | waiting                                                                  |
| Chunks 1–8                              | Opus 5.5 each, reviewed by a separate Opus 5.5 | per chunk                                                 | F, G, spikes     | waiting                                                                  |
