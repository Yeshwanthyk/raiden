# Decisions

Settled choices. Code that disagrees is wrong; change this file first to change a choice.

- Name: raiden (repo and CLI).
- Architecture: one Session DO per chat holds PiHarness and a `@cloudflare/computer` Workspace in the same SQLite. Containers are disposable exec backends. A Home DO holds the session index, projects and vault.
- Agent pushes only to `raiden/<session>`.
- Lint: oxlint 1.94 with tsrs (type-aware + typeCheck), `@cloudflare/oxlint-config`, landmines, vendored anti-slop (with Effect rules), raiden rules.
- Effect 4.1.5, vendored at `vendor/effect`, checked by `pnpm vendor:check`.
- Package manager: pnpm.
- Shape: `docs/shape.md` (unit A) is the precedent map. ky for the DO, protocol, providers and config; scotty for folders, test lanes and e2e.
- Vault stays in `Home`. `Session` resolves the model token from `Home` over RPC on every model request, through the provider's `apiKey.resolve` (S2 Q3); it never caches it per turn and never stores it.
- Workspace git in `Session` fetches through `ctx.exports.GithubProxy({ props: { session } })`; no GitHub token is held by `Session` or a container (I4, I5).
- Commands go over HTTP with an `Idempotency-Key`, through one typed client shared by the UI, CLI and e2e (scotty `docs/design.md:59-111`). The WebSocket carries only the live view (snapshot, then events).
- The Worker refuses every request when the dev Access var is set together with a real `ACCESS_AUD`.
- I2 is enforced by raiden, not computer: on pull-back a container's write silently overwrites a Workspace write made during the command (S1, `docs/spikes/s1-container.md`). Lock direction is settled in `docs/model.md`.
- Local runs never fake Cloudflare: `pnpm dev` uses the production entry and `wrangler.jsonc`; what can't run locally (Access, containers, ChatGPT egress, hibernation) is proved on `raiden-dev`.
- A ChatGPT proof counts only from `raiden-dev`: S2 got chatgpt.com's 403 HTML page even from local `wrangler dev`, so local proves nothing about ChatGPT.
- UI: `docs/ui/design.md` (unit E) is the UI spec. "Sandbox" means the session's container; there are no repo-less sessions. Ship is a header button. Take back (push) ships, since S3 proved push; `raiden push` imports into the same Session DO, keyed by the pull id and a payload hash, with the S3 `cliId ↔ entryId` map. The preview tab uses `fetchPort` (S1, from source) on the `serve` dev server, after a `Workspace.push()`. Plain CSS and TanStack Router follow scotty. `@pierre/words` is checked in chunk 3, with Streamdown as the fallback.
- Harness (S2): agents 0.34 `PiHarness` mounted as S2 "What later work should copy". `Lifecycle.install(this).use(harness)` owns resume; raiden adds no alarm or resume code: it registers as a Lifecycle participant and keeps one fixed-id host job queued (`lifecycle.jobs.push`, handled in `onJob`) while `owed(state)` is non-empty. The live view is `session.watch()`. One `operationId` per user message; `accepted: false` means already applied. Tools are unsafe by default; only read-only tools are `replay: "safe"`.
- ChatGPT: chatgpt.com answered a Worker request with a 403 HTML page even under local `wrangler dev` (fake token; no approved token yet). Plan for ky's container fallback (`viaCloudWhenTurnedAway`) in a separate egress-only container class, never the agent's sandbox (I4); settle it with a real token on `raiden-dev`. Workers AI is the default model until then.
- Chunk 1 skips the raiden event log and the `decide` gate. `POST /api/sessions/:id/messages` decodes the `Idempotency-Key` and `{ text }` and calls `session.submit(text, { operationId: key })` directly; pi's `operationId` is the only dedupe, and `accepted: false` is the duplicate answer. `src/session/fold.ts` and `state.ts` stay unwired until the log lands.
- Live frames: `LiveFrame` in `src/protocol/session.ts` is a Schema `TaggedUnion` of `snapshot { view, rev }` and `ops { ops, rev }`. `rev` counts frames per socket from 0; a client that sees `rev` skip closes and reconnects for a new snapshot. The socket is read-only (a client frame closes it with 1008). No `ui` frame yet; nothing is ported from ky's `events` frames.
- Chunk 2 publishes `view` over a fixed `ready` State; chunk 3 replaces it with the folded log.
- Home's `sessions.prompt` holds only the first non-blank line of the first message, clipped to 120 chars; the full text lives in the Session transcript.
- A failed `Home.publish` queues the fixed-id `publish` host job (`lifecycle.jobs.push`, handled in `Session.onJob`); it re-pushes the latest row and reschedules with backoff from 1 s, growing with the job's age, capped at 60 s, until Home acks. No DO alarm code.
- Title generation runs outside the publish chain under `ctx.waitUntil`, guarded by `#titling`, and lands through `Home.title`, so a slow title never delays a later row.
- A `new` row still at rev 0 more than 60 s after it was written means `begin` never reached the Session: the sidebar shows it as failed ("Not started"). Home does not expire it.
- `creates` stores a SHA-256 of `[repo, text]` beside the id and key. A reused key with another body or another id, or a reused id with another key, is `Conflict`.
- Phone `/` is the Sessions screen alone; the composer for a new session is `/new` (`docs/ui/design.md:30`, one screen at a time). `POST /api/projects` is removed; projects are written by session create.
- `raiden-dev` (chunk 1 stage): the `env.dev` Worker serves `raiden-dev.yeshyendamuri.dev` through a custom domain plus the zone route `raiden-dev.yeshyendamuri.dev/*`, because a custom domain alone lost to scotty's `*.yeshyendamuri.dev/*` route. `workers_dev` and preview URLs are off. Access is a self-hosted app with Worker-type destinations (scotty `deploy/deployer.ts:418-422`) and one owner-email policy, made by `deploy/access.ts`, which refuses to set secrets until the anonymous 302's `kid` is this app's aud. `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` and `ACCESS_EMAILS` are Worker secrets, never committed vars. Setup is `docs/setup.md`.
- Stage verify signs in with the owner's `cloudflared access login` token (header for scripts, `CF_Authorization` cookie for the browser), not a service token. Its mid-turn proof is a real `wrangler deploy`: the socket stays closed until `wrangler tail` shows an alarm on the new version, and the first snapshot after that must already be settled.
