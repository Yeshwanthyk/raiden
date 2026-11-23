# Program

Coordinator: the parent thread. Each unit runs in its own child thread and worktree, branching from `main`. The coordinator reviews each unit's evidence, merges it to `main`, and updates this file.

| Unit                                      | Owner (model)                                  | Owns                                                      | Needs            | State                                                                                                                                                                                      |
| ----------------------------------------- | ---------------------------------------------- | --------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Foundation: lint stack, vendored Effect   | coordinator                                    | repo root                                                 | —                | done `ed106b4`                                                                                                                                                                             |
| A. Shape brief                            | Opus 5.5                                       | `docs/shape.md`                                           | —                | done `345a64a`                                                                                                                                                                             |
| B. Spike S1: container on a real repo     | Opus 5.5                                       | `work/spikes/s1`                                          | Cloudflare token | partial `92b105d`: Q3, Q4 from source; Q1, Q2 need a deploy                                                                                                                                |
| C. Spike S2: PiHarness + ChatGPT token    | Opus 5.5                                       | `work/spikes/s2`                                          | ChatGPT sign-in  | done `7c57de5`: harness yes; ChatGPT blocked 403, needs a real token                                                                                                                       |
| D. Spike S3: pi-durable ↔ pi CLI JSONL    | Opus 5.5                                       | `work/spikes/s3`                                          | —                | done `161d6bc`: works with loss; see `docs/spikes/s3-session-convert.md`                                                                                                                   |
| E. UI design                              | Fable 5.2                                      | `docs/ui/`                                                | —                | done `21a7b9e`                                                                                                                                                                             |
| F. State model (I1–I6, statechart)        | Opus 5.5 high                                  | `docs/model.md`, `src/session/state.ts`                   | A                | done `86a2724`                                                                                                                                                                             |
| G. Local stack = prod + verify-raiden     | Opus 5.5                                       | `wrangler`/`vite` config, `.agents/skills/verify-raiden/` | A                | done `eb4fd06`: pnpm check 47 tests; pnpm verify 8/8 locally                                                                                                                               |
| Design challenge of A + F + E             | Fable 5.2 + GPT-6 Astra                        | read-only                                                 | A, E, F          | done: 12 findings, applied by F2                                                                                                                                                           |
| F2. Model fixes from the challenge        | Opus 5.5 high                                  | `docs/model.md`, `src/session/`                           | challenge        | done: 124 tests, 17 planted breaks caught                                                                                                                                                  |
| H. Deploy raiden-dev (reuse scotty setup) | Opus 5.5 high                                  | `deploy/`, dev env, verify stage-dev                      | chunk 1          | merged `eb4eca7`; stage verify waits on sign-in                                                                                                                                            |
| Chunks 1–8                                | Opus 5.5 each, reviewed by a separate Opus 5.5 | per chunk                                                 | F, G, spikes     | chunk 1 done (`7b9eff1`); chunk 2 done (`3de9474`); chunk 3 done with V2 folded in (`047e950`); chunk 6 done (`fce68bf`); chunk 5 done (`c4e5101`); chunk 4 done (`3b6ff9e`, fixes merged) |

Deferred from the chunk 1 review, each assigned to a later chunk:

- Typed error contract for session commands (`NoKey`, `BadBody`, `SubmitFailed` with refusals, per `docs/shape.md:116`); the composer shows only the message.
- Memoize `Conversation` in the chat (moved to `src/protocol/` in chunk 2).
- Reconnect at once after a rev gap (close code 4000).
- `SubmitBody.text`: non-blank and a max length.

Deferred from the chunk 2 review:

- Producer for the `removed` list frame (session delete).
- Tests log "Binding AI needs to be run remotely": no local Workers AI path without a fake.
- The publish-retry test uses about 3 s of the 5 s per-test limit.
- Size cuts: fold `creates` into a `key` column on `sessions`; share browser and step helpers in `verify.ts`.

Deferred from the chunk 3 review:

- I1 under a crash between an effect and its record: pi-durable has no hook to inject one; the replay test covers replay-safe marks only.
- Ship popover with an editable title and body, and Commit, Push and PR step rows in the chat: to the UI chunk.
- Size: about 1,270 lines against a budget of about 1,100.
- Stage proof: `pnpm verify --stage dev` passes on raiden-dev (`20261121T153035Z-54407`). A busy Durable Object keeps the old code until it idles, so redeploy-mid-turn proves the turn spans the deploy; resuming on new code after an eviction is proved locally by restart-mid-turn.

Deferred from the chunk 6 review:

- Video is shown in chat but not sent to the model; images can't be pasted on the new-session page; R2 files aren't deleted with a session.
- SSRF hardening for screenshot URLs (IP literals, localhost, internal hosts) and redacting the mapped URL in `Failed.said` land with serve (chunk 4).
- Read `<raiden-file>` tags only inside `<raiden-files>` or from screenshot results; fail instead of falling back to `ctx.id.name ?? ""`; style pass on `src/files/store.ts`.
- Size: about 1,700 changed lines against the ~1,200 aim.
- `pnpm -s check` failed one test once after the merge and passed 183/183 on rerun: a flaky test to find.

Deferred from the chunk 5 review:

- Home's alarm only polls the ChatGPT device flow; any future Home alarm must share it (noted in `docs/decisions.md`).
- A failed re-sign-in while a login is active isn't shown; a new session doesn't start on the last model; the new-session page has no model chip.
- Home's refresh backoff and sign-out rule are tested as pure functions only, not end to end.
- `turn-chatgpt`, `turn-opencode-go`, `turn-anthropic` wait on the owner's logins on raiden-dev; `secrets-absent` on raiden-dev needs the redeploy.
- Size: about 2,400 changed lines against the ~1,200 aim.

Wave 3 (owner go, 2026-11-21): self-host for anyone (each person deploys to their own Cloudflare account), GitHub via `gh auth token` like scotty; end to end first, then Codex-desktop-level ease.

- L. Launch: `raiden` CLI (init, login github, login chatgpt, doctor, destroy), install script, README, repo picker. Opus 5.5 high, branch `unit/L-launch`. Proof creates then destroys `raiden-try` on the owner's account (approved). Code at `7a6858a`; review: merge after fixes (destroy and init must only touch what raiden made; install.sh under curl; permissions; --json noise; size ~2,350 lines). Fixes queued after its live proof.
- M. Chat Markdown and mermaid: replies render GitHub Markdown (no raw HTML); ```mermaid blocks drawn by pele, themed from raiden tokens, source while streaming. Merged `2c01c71`. Proof: `pnpm verify` all green incl. new `chat-draws-diagram`, evidence `work/verify/20261122T-chat-diagram`. `pnpm -s check` green 3 of 4 on main; one run timed out in `object.test.ts` "ends the turn when the message can't be read" (unrelated flake).
- D. Ease-of-use design (Needs-you inbox, sidebar status, ⌘K, composer chips, run view) from the owner's reference. Fable 5.1 high, `docs/ui/` only, branch `unit/D-design`; a GPT-6 Astra challenge follows. Done: merged with the Astra fixes (`40cb902`); build order is create/send/stop → tool output + Ship → preview → ask/answer → Needs you → ⌘K. Its new states (question park, preview record, published summary) go into `docs/model.md` when built.
- Chunk 4 merged (`3b6ff9e`) and raiden-dev redeployed from main: `pnpm verify --stage dev` 42 pass; unrun: turn-chatgpt, turn-opencode-go, turn-anthropic (owner sign-ins), adopted-clone-failed, restart-mid-turn. Evidence `work/verify/20261122T042103Z-17942`. Review verdict rework: preview runs repo JS on the app origin (critical), preview push races container exec, pull after release on settle timeout, stalled stream holds the lock, serve output undrained, stale "serving" UI, port 8080 reachable, conformance check weaker than claimed; diff ~3× budget. Fixes on `unit/c4-fix`. Flaky: contract tests time out at 5 s under load (different test each run).
- Chunk 4 fixes merged: per-session-and-port preview origins checked in the Worker before any Session wakes; single-use preview links; one chain for take, serve and preview pushes; bounded push and settle. Second review: merge after fixes, all applied. Not yet redeployed to raiden-dev or stage-verified there; cookie tossing across the shared zone is documented, not fixed.
- L merged: `raiden init|login|doctor|destroy`, install.sh, repo picker; `--zone` puts the app and per-session preview hosts on a zone, without it previews are off. Live proof on raiden-try from a clean clone: deploy with containers, a chat ran the fixture tests and served a preview, destroy left nothing (baseline counts match). Evidence `work/verify/20261122T-launch-zone-proof` (gitignored). Repo has no GitHub remote yet, so the curl install line in the README does not work; install from a checkout.
- S. Skills and global instructions: Settings → Skills syncs `Yeshwanthyk/agent-skills` (or any repo, branch and folder) into Home and R2; every chat lists the skills and loads one with the `skill` tool; Settings → Instructions holds a global AGENTS.md placed before the repo's. Merged `5b605bf`; check 297 tests green on main; verify 47/47 green, evidence `work/verify/20261123T-skills`. Contract tests run with `fsModuleCache: false` (workerd 1009 on large module replies). Not deployed to raiden-dev.
- E. End-to-end dogfood on raiden-dev after chunk 4 merges and the owner's sign-ins; output is a ranked gap list.
- Then chunk 7 (pull down) and building D's design, on a separate go.
