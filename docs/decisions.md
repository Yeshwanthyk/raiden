# Decisions

Settled choices. Code that disagrees is wrong; change this file first to change a choice.

- Name: raiden (repo and CLI).
- Architecture: one Session DO per chat holds PiHarness and a `@cloudflare/computer` Workspace in the same SQLite. Containers are disposable exec backends. A Home DO holds the session index, projects and vault.
- Agent pushes only to `raiden/<session>`.
- Lint: oxlint 1.94 with tsrs (type-aware + typeCheck), `@cloudflare/oxlint-config`, landmines, vendored anti-slop (with Effect rules), raiden rules.
- Effect 4.1.5, vendored at `vendor/effect`, checked by `pnpm vendor:check`.
- Package manager: pnpm.
- Shape: `docs/shape.md` (unit A) is the precedent map. ky for the DO, protocol, providers and config; scotty for folders, test lanes and e2e.
- Vault stays in `Home`. `Session` reads a model token from `Home` over RPC at the start of each turn and holds it in memory until it expires; it never stores it.
- Workspace git in `Session` fetches through `ctx.exports.GithubProxy({ props: { session } })`; no GitHub token is held by `Session` or a container (I4, I5).
- Commands go over HTTP with an `Idempotency-Key`, through one typed client shared by the UI, CLI and e2e (scotty `docs/design.md:59-111`). The WebSocket carries only the live view (snapshot, then events).
- The Worker refuses every request when the dev Access var is set together with a real `ACCESS_AUD`.
- I2 is enforced by raiden, not computer: on pull-back a container's write silently overwrites a Workspace write made during the command (S1, `docs/spikes/s1-container.md`). Lock direction is settled in `docs/model.md`.
- Local runs never fake Cloudflare: `pnpm dev` uses the production entry and `wrangler.jsonc`; what can't run locally (Access, containers, ChatGPT egress, hibernation) is proved on `raiden-dev`.
- A ChatGPT proof counts only from `raiden-dev`: chatgpt.com accepts the laptop's egress and may refuse a Worker's.
- UI: `docs/ui/design.md` (unit E) is the UI spec. "Sandbox" means the session's container; there are no repo-less sessions. Ship is a header button. Take back (push) ships, since S3 proved push. The preview tab uses `fetchPort` (S1, from source). Plain CSS and TanStack Router follow scotty. `@pierre/words` is checked in chunk 3, with Streamdown as the fallback.
- Harness (S2): agents 0.34 `PiHarness` mounted as S2 "What later work should copy". `Lifecycle.install(this).use(harness)` owns resume; raiden adds no alarm or resume code. The live view is `session.watch()`. One `operationId` per user message; `accepted: false` means already applied. Tools are unsafe by default; only read-only tools are `replay: "safe"`.
- ChatGPT: chatgpt.com answered a Worker request with a 403 HTML page even under local `wrangler dev` (fake token; no approved token yet). Plan for ky's container fallback (`viaCloudWhenTurnedAway`); settle it with a real token on `raiden-dev`. Workers AI is the default model until then.
