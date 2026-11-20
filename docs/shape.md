# Shape

The shape raiden's code copies. Each part gives raiden's choice and the precedent it copies, as `repo path:line`. `ky` is `~/code/personal/ky` at `20752047`; `scotty` is `~/code/personal/scotty` at `9a53344a`. Where the two differ, the row says which one raiden takes and why. `docs/decisions.md` wins over this file; this file wins over code that disagrees with it.

## Overview

| Part                   | Raiden takes                                                                                | From                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 1. Worker entry        | `worker(access)` factory, Access JWT checked in the Worker, explicit `getByName` routing    | ky `src/server.ts:1371`, scotty `src/worker.ts:116`                |
| 2. Durable Objects     | Plain `DurableObject` classes: Session per chat, Home per owner, `GithubProxy` entrypoint   | ky `src/server.ts:114`, ky `src/vault.ts:117`                      |
| 3. Socket protocol     | ky's frame set, decoded with Effect Schema, snapshot first on every watch                   | ky `src/protocol.ts:162`, ky `src/sockets.ts:686`                  |
| 4. Effect              | `Context.Service` + static layer, `Schema.TaggedError` with `refusal`, one `Edge` per DO    | ky `src/core/edge.ts:39`, ky `src/access/access.ts:51`             |
| 5. Providers and vault | ky's `Source` registry, device flow polled by an alarm, vault tables in the Home DO         | ky `src/providers/endpoint.ts:44`, ky `src/vault.ts:139`           |
| 6. GitHub              | `GithubProxy` WorkerEntrypoint, identity from `ctx.props`, push prefix `refs/heads/raiden/` | ky `src/github.ts:184`, scotty `docs/design.md:375`                |
| 7. Config and deploy   | `wrangler.jsonc` + `@cloudflare/vite-plugin`, explicit named stages                         | ky `wrangler.jsonc`, ky `vite.config.ts:20`, scotty `AGENTS.md:19` |
| 8. Local vs prod       | One entry, one `wrangler.jsonc`; only vars and the stage's added bindings differ            | ky `vite.config.ts:13`, ky `wrangler.jsonc:44`                     |
| 9. Test lanes          | Unit: pure folds and lint rules. Contract: pool-workers on the real config. Rest: dev stage | scotty `AGENTS.md:38`, ky `src/tests/vitest.config.ts:9`           |
| 10. Layout             | scotty's per-owner folders, ky's file names inside them                                     | scotty `docs/design.md:18`                                         |

## One turn, end to end

1. The browser opens `/api/sessions/<id>/live`. `src/worker.ts` checks the Access JWT, then calls `env.Session.getByName(id).fetch(request)` (part 1).
2. `Session` accepts the socket with a session tag and sends `hello`, then an `events` batch that starts with a `snapshot` (part 3).
3. The browser sends a command as `POST /api/sessions/<id>/<command>` with an `Idempotency-Key`, through the one typed client. `Session` decodes it with Schema and runs it through its `Edge`; the key becomes pi's `operationId` (parts 3 and 4, `docs/decisions.md`).
4. PiHarness runs the turn. The model call goes through a provider `Source`, which asks `Home` for the token (part 5). Workspace tools read and write repo files in the same SQLite (part 2).
5. Harness events stream to every socket on that session as `events` frames. The HTTP reply says only accepted or duplicate; it and the live ops can arrive in either order, so the client renders from the live view (part 3).
6. A push from a container goes to `github.internal`, which `GithubProxy` forwards only for `refs/heads/raiden/<session>` (part 6).
7. If the DO hibernates, `reattach()` on wake gives each socket a fresh snapshot. If the socket drops, the client reconnects and gets a fresh snapshot too (part 3).

## Whole shapes considered

| Shape                                           | What it is                                                                                                                  | Verdict                                                                                                                         |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| scotty whole: alchemy + Effect DOs + event log  | Each DO is one Effect (scotty `src/session/object.ts:89-98`); deploy through `deploy/deployer.ts`; no local run; e2e only   | Rejected. PiHarness and Workspace are plain class members; alchemy's local containers need Docker; every loop would be a deploy |
| ky whole: plain DOs + wrangler + stack of fakes | A god-object DO (ky `src/server.ts:114`), a second entry with fake subclasses for local and tests (ky `src/tests/stack.ts`) | Rejected as is. The stack entry is a second config to keep in sync, and its fakes break raiden's no-test-doubles rule           |
| Chosen: ky's runtime, scotty's discipline       | ky's plain DOs, `Edge`, providers, proxy and wrangler; scotty's owner folders, explicit names, Schema at entry, no mocks    | One entry and one config for local and prod. Each part below names which repo it copies and why                                 |

## 1. Worker entry, routing, auth

The Worker is a thin router. It checks Access, then hands the request to the Durable Object that owns it, or to static assets.

| Concern              | Raiden                                                                                                                                  | Precedent                                                                |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Entry export         | `src/worker.ts` exports `worker(access)` returning `{ fetch } satisfies ExportedHandler<Env>`; default export is `worker(new Access())` | ky `src/server.ts:1371`, `:1426`                                         |
| Order inside `fetch` | bypassed paths → `access.refuse(request, env)` → API and socket routes → `env.ASSETS.fetch(request)`                                    | ky `src/server.ts:1371-1424`                                             |
| Bypassed paths       | A fixed list checked before Access (sign-out page, manifest)                                                                            | ky `src/access/contract.ts:4`, `:8`                                      |
| Access check         | Verify `Cf-Access-Jwt-Assertion` (RS256) against `https://<team>/cdn-cgi/access/certs`, check `aud` and the allowed emails              | ky `src/access/access.ts:107`, `:129-144`; ky `src/access/contract.ts:6` |
| Key cache            | `Keys` service holds the team's certs with a TTL                                                                                        | ky `src/access/access.ts:51`                                             |
| Refusal → status     | `SignInRefused` 401, `NotSetUp` 500, `KeysUnavailable` 503                                                                              | ky `src/access/wiring.ts` (`refuse`), ky `src/access/contract.ts:39-55`  |
| Dev admission        | One var-driven branch admits a fixed email when the dev var is set                                                                      | ky `src/access/access.ts:135`                                            |
| Cross-site writes    | Non-GET `/api/*` from a foreign `Origin` gets 403                                                                                       | scotty `src/worker.ts:101-109`                                           |
| Session socket       | `/api/sessions/:id/live` with `Upgrade: websocket` → `env.Session.getByName(id).fetch(request)`                                         | scotty `src/worker.ts:116-128`                                           |
| List socket          | `/api/live` → `env.Home.getByName("owner").fetch(request)`                                                                              | scotty `src/creds/object.ts:353-358`                                     |
| Unhandled defect     | Caught at the entry and answered with a 500 JSON body                                                                                   | ky `src/server.ts:1371-1424`                                             |

**Where the repos differ.**

- _Who verifies Access._ scotty puts an Access policy on the route and trusts the edge; the Worker reads `cf-access-authenticated-user-email` (scotty `src/worker.ts:45-47`, `src/http/api.ts:282`). ky verifies the JWT inside the Worker. Raiden takes ky: the `workers.dev` URL and `pnpm dev` hit the same Worker without the edge in front, and a header the Worker doesn't verify can be forged there (ky `src/tests/access.test.ts` refuses the forged email header).
- _Router._ scotty uses alchemy's `HttpRouter` (scotty `src/worker.ts:57-64`); ky chains plain functions with `??`. Raiden takes ky's plain chain because it drops alchemy (part 7).
- _Socket addressing._ ky routes through `routeAgentRequest` (ky `src/server.ts:1403`), which derives the DO from the URL. Raiden takes scotty's explicit `getByName(id)`: names are explicit, never derived (scotty `AGENTS.md:19`), and raiden has many sessions, where ky has one agent.

## 2. Durable Objects

Ownership follows `docs/decisions.md:6`. Every class is a plain `DurableObject<Env>` (ky `src/server.ts:114`, ky `src/vault.ts:117`), because `PiHarness` and `Workspace` are members built over `this.ctx.storage` (ky `src/server.ts:169-182`, `:486`). scotty's `Cloudflare.DurableObject` (scotty `src/session/object.ts:89`) needs alchemy.

| Class         | Owns                                                                                                          | Addressed by                         | Precedent                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------- |
| `Session`     | One chat: `PiHarness`, the `Workspace` (repo files + git), live sockets for that chat, its Lifecycle host job | `env.Session.getByName(sessionId)`   | ky `src/server.ts:114`, `:169-182`, `:486`, `:692-701`                                       |
| `Home`        | Session index, projects, vault (secrets, device logins), list socket                                          | `env.Home.getByName("owner")`        | ky `src/server.ts:123`; scotty `src/session/object.ts:171`; scotty `src/creds/object.ts:203` |
| `GithubProxy` | Nothing; a `WorkerEntrypoint` that adds the token to git traffic                                              | `ctx.exports.GithubProxy({ props })` | ky `src/github.ts:184-197`, ky `src/cloud.ts:123`                                            |
| `Machine`     | A disposable container exec backend for one session (later chunk)                                             | `env.Machine.getByName(sessionId)`   | ky `wrangler.jsonc:44-45`, ky `src/cloud.ts:123`                                             |

### Storage tables

| Owner     | Table                    | Shape                                                                                                                              | Precedent                         |
| --------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `Session` | PiHarness tables         | Owned by `agents/harness/pi`; raiden does not write them                                                                           | ky `src/server.ts:486`            |
| `Session` | Workspace tables         | Owned by `@cloudflare/computer`; raiden does not write them                                                                        | ky `src/server.ts:169-182`        |
| `Session` | none of raiden's own yet | If `docs/model.md` needs an event log, it copies `events(seq, at, src, kind, op, data)`, appended under a semaphore, folded purely | scotty `src/session/log.ts:19-65` |
| `Home`    | `sessions`               | One row per session id (index for the list)                                                                                        | scotty `src/creds/object.ts:203`  |
| `Home`    | `vault_secrets`          | `generation PK AUTOINCREMENT, kind, id, value, meta, updated_at, error, UNIQUE(kind, id)`                                          | ky `src/vault.ts:139-147`         |
| `Home`    | `vault_logins`           | `id PK, device, expires_at, poll_at, state, error` (pending device flows)                                                          | ky `src/vault.ts:167-173`         |
| `Home`    | `vault_keys`             | `name PK, key` (encryption keys, if values are sealed)                                                                             | ky `src/vault.ts:165`             |

Raiden prefixes no table names; each DO has its own SQLite, so ky's `ky_vault_` prefix (ky `src/vault.ts:139`) only guards against sharing a database with PiHarness, which `Home` does not hold.

Read rows through `SqliteClient` and a Schema per row (scotty `src/session/log.ts:20-30`, scotty `src/session/object.ts:992`), not raw `ctx.storage.sql` rows with casts (ky `src/vault.ts` uses `as` and `JSON.parse` at `:324`; raiden's lint bans both).

## 3. Client↔server socket protocol

| Concern            | Raiden                                                                                                                 | Precedent                                                                                               |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Server frames      | `hello {session, tools, version}`; `events {session, events}`; `error {message}`                                       | ky `src/protocol.ts:162-225`                                                                            |
| First batch        | Every watch starts with `events` whose first event is a `snapshot` that replaces client state                          | ky `src/sockets.ts:686-703`; scotty `src/session/object.ts:942`                                         |
| Client frames      | None. Commands go over HTTP with an `Idempotency-Key` (`docs/decisions.md`); the socket is read-only                   | ky `src/client-messages.ts:1-8`, `:39`                                                                  |
| Decoding           | Schema decode of each HTTP command body once at the edge; failure → 400                                                | scotty `ui/src/data/core.ts:75-97` (Schema per frame); ky `src/sockets.ts:826` (one decode at the edge) |
| Liveness           | `ctx.setWebSocketAutoResponse(PING, PONG)`, answered without waking the DO                                             | ky `src/server.ts:701`, ky `src/protocol.ts:262-264`                                                    |
| Socket tags        | `getConnectionTags` tags each socket with its session                                                                  | ky `src/sockets.ts:62`, `:583-602`                                                                      |
| After hibernation  | `reattach()` on wake gives every surviving socket a fresh watch                                                        | ky `src/sockets.ts:605-615`                                                                             |
| Client reconnect   | Reconnecting socket with states `connecting/open/reconnecting/offline/unreachable/signed-out`; PING probe after a send | ky `src/connection.ts:13`, `:40`, `:45`, `:67`, `:233`                                                  |
| Resume rule        | Reconnect gets a new snapshot; the client never replays missed pushes. A push is not state                             | scotty `docs/design.md:571-577`                                                                         |
| List socket (Home) | Server-only pushes of one session's row or its removal; client sends nothing                                           | scotty `src/creds/object.ts:343-361`                                                                    |

**Where the repos differ.**

- _Decoder._ ky checks client frames with TypeBox (ky `src/client-messages.ts:39`). Raiden takes Effect Schema, as scotty does, because raiden bans `JSON.parse` and decodes untrusted input with Schema (`AGENTS.md`).
- _Commands._ ky sends commands over the socket with an `id`. scotty sends them over HTTP, and its sockets close on any client message (scotty `src/session/object.ts:980-981`, `docs/design.md:571`). Raiden takes ky: PiHarness's session stream is what ky built this frame set around, and one socket orders a command's `result` against the events it caused.
- _Reconnect._ scotty's client is a small backoff loop, 1s doubling to 30s (scotty `ui/src/data/live.ts:1-12`). Raiden takes ky's `connection.ts`, because a socket that carries commands needs the after-send probe and a `signed-out` state when Access expires.

## 4. Effect usage

| Concern         | Raiden                                                                                                             | Precedent                                                             |
| --------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Services        | `class X extends Context.Service<X, Shape>()("raiden/<area>/X")` with a `static layer`                             | ky `src/access/access.ts:51`                                          |
| Steps           | Named steps as `Effect.fnUntraced`                                                                                 | ky `src/providers/chatgpt.ts:99`, `:109`, `:130`                      |
| Errors          | `Schema.TaggedError` classes in the area's `contract.ts`, each with a `refusal` getter (status + message)          | ky `src/access/contract.ts:39-55`, ky `src/core/edge.ts:31`           |
| Error → HTTP    | The boundary maps `refusal` to a response; defects throw and reach the 500 handler                                 | ky `src/core/edge.ts:39-50`, ky `src/access/wiring.ts`                |
| Runtime         | One `Edge` per DO, built from the DO's Layer with `ManagedRuntime`, held by the DO; `run`, `runPromise`, `dispose` | ky `src/core/edge.ts:1-20`, `:39-50`                                  |
| No module scope | No runtime at Worker module scope; the Worker builds a per-request edge for Access only                            | ky `src/core/edge.ts:1-20`, ky `src/access/wiring.ts`                 |
| Env             | Decode `env` vars with Schema where a DO or the Worker first reads them                                            | scotty `src/session/object.ts:99-102`                                 |
| SQL             | `SqliteClient.layer({ storage })` from `@effect/sql-sqlite-do`, rows decoded with Schema                           | scotty `src/session/object.ts:992`, scotty `src/session/log.ts:20-30` |
| Pure code       | Folds, pkt-line parsing, view reducers are plain functions                                                         | scotty `AGENTS.md:10-13`, ky `src/github.ts:73-96`                    |

**Host boundary list.** `raiden/no-effect-run` (`tools/oxlint/raiden/index.ts:23-30`) asks for a boundary list in `oxlint.config.ts`, and none exists yet (`oxlint.config.ts:86-96`). With the `Edge` above, the list is `src/core/edge.ts` and `cli/main.ts`; DO classes call `this.edge.runPromise`, which is not `Effect.run*`. scotty's list is wider (scotty `.oxlintrc.json:72-80`) because it has no `Edge`.

**Where the repos differ.** scotty writes each whole DO as one Effect inside alchemy (scotty `src/session/object.ts:89-98`). ky keeps plain classes and runs Effects through the `Edge`. Raiden takes ky, because PiHarness and Workspace are plain class members and alchemy is out (part 7).

## 5. Providers and vault

| Concern             | Raiden                                                                                                                         | Precedent                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| Provider registry   | `Source {kind, priority, background?, missing?, start(host)}`; the model list knows providers only through it                  | ky `src/providers/endpoint.ts:44-54`                       |
| Source list         | `SOURCES = [workersAi, apiKeys, chatgpt]`; a new provider is one file and one line                                             | ky `src/providers/sources.ts:12`                           |
| Provider kinds      | `Schema.Literals(["workers-ai", "api-key", "chatgpt"])`                                                                        | ky `src/providers/contract.ts:9`                           |
| API keys            | Vendor table (anthropic, openai, …) mapped to pi-ai providers; a key is saved only after a test call accepts it                | ky `src/providers/sources/api-keys.ts:12-52`               |
| ChatGPT device flow | `begin` → user code + verification URL; `poll` treats 403/404 `deviceauth_authorization_pending` as pending; `renew` refreshes | ky `src/providers/chatgpt.ts:10-26`, `:99`, `:109`, `:130` |
| Login lifecycle     | `chatgptLogin` inserts a pending `vault_logins` row and arms the alarm; `alarm()` polls due rows; `#arm` sets or clears it     | ky `src/vault.ts:287-302`, `:315-359`                      |
| Token refresh       | Refresh before expiry by a fixed margin                                                                                        | ky `src/vault.ts:366-386`                                  |
| Secret reads        | `status()` never returns values; only server code reads a token                                                                | ky `src/vault.ts:15-54`, `:191`                            |
| Errors              | `NoKey`, `KeyRefused`, `ChatGptRefused`, … as TaggedErrors                                                                     | ky `src/providers/contract.ts:97-167`                      |

**Where the repos differ.**

- _Device rows._ scotty keeps one device row (scotty `src/creds/object.ts:194`, `CHECK (id = 1)`). ky keeps one row per login with its own `poll_at`. Raiden takes ky: the alarm then polls each login on its own schedule, and a retried login doesn't overwrite one in flight.
- _Vault's home._ ky gives the vault its own DO (ky `src/vault.ts:117`). `docs/decisions.md:6` puts it in `Home`, so raiden keeps ky's tables and methods inside `Home`.

**Known constraint.** chatgpt.com answers Worker egress with 403. ky retries through its container (ky `src/providers/sources/chatgpt.ts:30-60`), and scotty runs the ChatGPT client in the container (scotty `docs/design.md:392`). S2 settled the route: ky's container fallback in a separate egress-only container class (`docs/decisions.md`).

## 6. GitHub through a Worker proxy

| Concern          | Raiden                                                                                                  | Precedent                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Entry            | `class GithubProxy extends WorkerEntrypoint<Env, Partial<GithubProps>>`; identity only from `ctx.props` | ky `src/github.ts:50`, `:184-197`; scotty `docs/design.md:375-419` |
| Container wiring | `container.interceptOutboundHttp("github.internal", ctx.exports.GithubProxy({ props: { session } }))`   | ky `src/cloud.ts:123`                                              |
| Path check       | Smart-HTTP paths only (`info/refs`, `git-upload-pack`, `git-receive-pack`) on allowed repos             | ky `src/github.ts:20`, `:58`                                       |
| Push rule        | Parse receive-pack pkt-lines; refuse any ref outside `refs/heads/raiden/<session>`                      | ky `src/github.ts:18`, `:73-96`; `docs/decisions.md:7`             |
| Forwarding       | Drop hop and auth headers, add Basic `x-access-token`, `redirect: "manual"`                             | ky `src/github.ts:25-41`, `:105-143`                               |
| Rate limits      | GitHub's rate-limited 403 becomes 429                                                                   | ky `src/github.ts:105-143`; scotty `docs/design.md:375-419`        |
| Token            | Read from the vault in `Home` per request; never handed to the container or the client                  | ky `src/vault.ts:399`                                              |

ky narrows pushes to a prefix (`refs/heads/ky/`); raiden narrows to the session's own branch, as `docs/decisions.md:7` requires, and takes the session from `ctx.props`.

## 7. Config and deploy

| Concern       | Raiden                                                                                                                 | Precedent                                                |
| ------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Config file   | One `wrangler.jsonc`, `main: "src/worker.ts"`                                                                          | ky `wrangler.jsonc`                                      |
| Build and dev | `vite` with `@cloudflare/vite-plugin` and `agents/vite`; `resolve.dedupe` for pi packages                              | ky `vite.config.ts:20-28`                                |
| Compat flags  | `nodejs_compat`, `global_fetch_strictly_public`                                                                        | ky `wrangler.jsonc:10`; scotty `src/worker.ts:27-49`     |
| Bindings      | `ASSETS` (SPA, `run_worker_first`), `LOADER` (worker loader), `AI` (remote), `Session`, `Home` DOs, `version_metadata` | ky `wrangler.jsonc:12`, `:18`, `:20`, `:21-26`, `:32-50` |
| Migrations    | `new_sqlite_classes` for each DO class                                                                                 | ky `wrangler.jsonc:51-64`                                |
| Container     | Not in the base config; the stage adds `containers` for `Machine`; without it the class never starts                   | ky `wrangler.jsonc:44-45`                                |
| Env types     | `wrangler types` generates `Env`                                                                                       | ky `package.json` (`types` script)                       |
| Stages        | Explicit names: `raiden-dev`, `raiden`. Resource names come from the stage, never derived from git or user             | scotty `AGENTS.md:19`, scotty `docs/design.md:644`       |
| Deploy        | `vite build` then `wrangler deploy` for the named stage                                                                | ky `package.json` (`deploy` script)                      |
| Secrets       | `wrangler secret put` per stage; `.dev.vars` locally                                                                   | ky `.dev.vars.example`                                   |

**Where the repos differ.** scotty deploys with alchemy and its own `deploy/deployer.ts` over the Cloudflare API (scotty `docs/design.md:633-648`). ky uses wrangler. Raiden takes wrangler: alchemy's local container runtime needs Docker (scotty `docs/design.md:643`), which this Mac doesn't have; alchemy also needs runtime workarounds (scotty `docs/design.md:673-678`); and `@cloudflare/vite-plugin` runs the same config locally, which part 8 needs.

ky forbids `wrangler deploy` from the repo because each owner's deploy merges an overlay (ky `AGENTS.md`, ky `vite.config.ts:13-17`). Raiden has one owner, so it has no overlay.

## 8. Local vs prod parity

### How each repo runs locally

| Repo   | Local command             | What runs                                                                                                                                                                                                 | Precedent                                                                                  |
| ------ | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| ky     | `pnpm start` (`vite dev`) | The production entry and `wrangler.jsonc` with `wrangler.local.jsonc` merged over it                                                                                                                      | ky `package.json`, ky `vite.config.ts:13-28`                                               |
| ky     | `pnpm stack`              | A separate config (`src/tests/wrangler.jsonc`, `main: "stack.ts"`) whose entry subclasses the production DOs with fakes for AI, executor and browser, behind a fake Access, on port 8790 with fresh state | ky `test/stack/vite.config.ts:12-52`, ky `src/tests/stack.ts:247`, `:404`, `:910`, `:1317` |
| ky     | `pnpm test`               | vitest-pool-workers on the stack config                                                                                                                                                                   | ky `src/tests/vitest.config.ts:9-11`                                                       |
| scotty | none                      | No local stack. e2e runs against a deployed stage with an Access service token in `cf-access-token`                                                                                                       | scotty `AGENTS.md:38-42`, scotty `e2e/live.ts:74`                                          |

ky's stack and prod differ in their entry file (`stack.ts` vs `server.ts`), their config file, their DO classes (subclasses with fakes) and their Access (a test-key signer, ky `src/tests/fake-access.ts`). scotty has no local run, so every loop is a deploy.

### Raiden's setup

- `pnpm dev` runs `vite dev` on the same `wrangler.jsonc` and the same `src/worker.ts` that deploy uses. There is no `stack.ts`, no second config, and no overlay file.
- What changes locally is only data: `.dev.vars` sets the dev Access var and the secrets. The base config has no stage block selected.
- Contract tests point `cloudflareTest` at the same `wrangler.jsonc` (ky `src/tests/vitest.config.ts:9-11` points at its stack config instead). It comes from `@cloudflare/vitest-plugin`, because `@cloudflare/vitest-pool-workers` was renamed to it and the old name pins a workerd too old for raiden's compatibility date. The tests set the dev Access vars as miniflare bindings in `vitest.config.ts`, because the lane must pass with no `.dev.vars`.
- `pnpm dev`, `wrangler deploy` and the contract tests run one workerd: `pnpm.overrides` pins `miniflare`, because the vite plugin, wrangler and the test plugin otherwise each bring their own.
- A stage deploy is `CLOUDFLARE_ENV=<stage> vite build && wrangler deploy` (`pnpm deploy:dev`), because the vite plugin resolves the stage block at build time and wrangler deploys the config it writes.
- `pnpm verify` (`.agents/skills/verify-raiden/`) launches `pnpm dev` on a free port and drives health, the Session ping over HTTP and WebSocket, and the refusals; `pnpm verify --stage dev` drives the same steps on `raiden-dev` with an Access service token.
- There are no fake subclasses. landmines `no-test-doubles` bans them, and scotty's rule is "Don't mock Cloudflare or GitHub" (scotty `AGENTS.md:38-42`). Whatever can't run locally is proved on `raiden-dev`.
- This is the "launch locally for fast loops, deploy to `dev` for the real surface" split in `docs/plan.md:108`.

### What cannot be identical, and why

| #   | Local (`pnpm dev`)                                                                                  | Prod (`raiden-dev`, `raiden`)                                                                                                  | Why it differs                                                                                                   | Proved where                                      |
| --- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| 1   | No Access in front; the dev var admits a fixed email (ky `src/access/access.ts:135`)                | Access app on the custom domain; JWT verified in the Worker                                                                    | Access lives at Cloudflare's edge; nothing signs a JWT locally                                                   | `raiden-dev` e2e with a service token             |
| 2   | No `containers`; `Machine` never starts; exec uses the Worker JS backend only                       | Stage adds `containers`; `Machine` runs shell commands. Not yet in `wrangler.jsonc`, because no `Machine` class exists to bind | Docker is not installed, and local Cloudflare containers need it (scotty `docs/design.md:643`)                   | `raiden-dev`                                      |
| 3   | `github.internal` is never intercepted                                                              | Container git goes through `GithubProxy`                                                                                       | `interceptOutboundHttp` exists only on a running container (ky `src/cloud.ts:123`)                               | `raiden-dev`                                      |
| 4   | ChatGPT calls from local `wrangler dev` got the 403 HTML page too (`docs/spikes/s2-harness.md:132`) | ChatGPT calls from a Worker get 403                                                                                            | chatgpt.com refuses Worker egress (ky `src/providers/sources/chatgpt.ts:30-60`); local proves nothing either way | `raiden-dev`, through the fallback                |
| 5   | `AI` (and `BROWSER` later) are `remote: true`: real Cloudflare, needs `wrangler login`, billed      | Same services, bound directly                                                                                                  | Workers AI and Browser Run have no local emulation (ky `wrangler.jsonc:16`, `:20`)                               | Both                                              |
| 6   | DO SQLite and R2 live in miniflare's `.wrangler/state`                                              | Durable storage in Cloudflare                                                                                                  | Same API on a local emulator; eviction and hibernation timing are not Cloudflare's                               | Contract tests local; hibernation on `raiden-dev` |
| 7   | Hibernation wake and `reattach()` rarely happen                                                     | DOs evict idle and wake on a socket message                                                                                    | workerd locally keeps the DO resident                                                                            | `raiden-dev`                                      |
| 8   | Secrets from `.dev.vars`                                                                            | Secrets from `wrangler secret put`                                                                                             | Deployed secrets never leave Cloudflare                                                                          | —                                                 |
| 9   | `localhost:<port>`, same-origin                                                                     | Custom domain per stage                                                                                                        | Routes and DNS exist only when deployed                                                                          | `raiden-dev`                                      |
| 10  | `version_metadata` gives a placeholder id                                                           | Real version id and tag                                                                                                        | Versions are minted by deploy                                                                                    | `raiden-dev`                                      |

Rows 1, 2 and 4 are the ones that change behavior. Row 4 fails locally as well as in prod, so a ChatGPT proof only counts from `raiden-dev`, through a separate egress-only container class, never the agent's sandbox (I4).

## 9. Test lanes

| Lane       | What it covers                                                                                                                             | Runs on                                               | Precedent                                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit       | Pure folds (`src/**/fold.ts`), replays of saved event logs, pure parsers (pkt-lines), raiden lint rules against their fixtures             | `vitest` in Node                                      | scotty `AGENTS.md:38-42`, scotty `vitest.config.ts`                                                                                           |
| Contract   | DO behavior through its real stub: Access refusals, frame decoding, command `result`/`error`, PiHarness invariants (I1, I3 property tests) | `@cloudflare/vitest-pool-workers` on `wrangler.jsonc` | ky `src/tests/vitest.config.ts:9-11`, ky `src/tests/drive.ts:1-2` (`SELF`, `runInDurableObject`, `runDurableObjectAlarm`); `docs/plan.md:133` |
| End to end | Access, containers, GitHub push, ChatGPT, hibernation, the UI: each chunk's `verify-raiden` recipe                                         | `raiden-dev`                                          | scotty `AGENTS.md:38-42`, scotty `e2e/live.ts:74`; `docs/plan.md:105-113`                                                                     |

scotty says unit tests cover only `src/session/fold.ts`, saved-log replays and the lint rules, and everything else is proved end to end with no mocks of Cloudflare or GitHub (scotty `AGENTS.md:38-42`). Raiden keeps that rule. It adds ky's middle lane because pool-workers runs the real DO with no double, and the plan's property tests need a real Session DO (`docs/plan.md:133`).

ky's contract tests sign JWTs with a fixed test key (ky `src/tests/fake-access.ts`). Raiden's contract lane does not copy that. It tests Access refusal paths, which need no signer, and proves admission on `raiden-dev`.

## 10. Directory layout

scotty groups code by owner (scotty `docs/design.md:18-55`); ky names files by role (`contract.ts`, `wiring.ts`, `access.ts`). Raiden uses scotty's folders with ky's role names inside them.

| Path                              | Holds                                                                                                    | Copies                                                                                            |
| --------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `src/worker.ts`                   | The entry: `worker(access)`, routing, assets                                                             | ky `src/server.ts:1371`; scotty `src/worker.ts`                                                   |
| `src/core/edge.ts`                | `Edge`, `Refusable`; the only `Effect.run*` site in `src/`                                               | ky `src/core/edge.ts`                                                                             |
| `src/access/`                     | `contract.ts` (header, schemas, errors), `access.ts` (`Keys`, `signedIn`), `wiring.ts` (`Access.refuse`) | ky `src/access/`                                                                                  |
| `src/session/object.ts`           | `Session` DO: harness, workspace, sockets, host job                                                      | scotty `src/session/object.ts`; ky `src/server.ts:114`                                            |
| `src/session/workspace.ts`        | Workspace tools as `ToolRegistration`s with `replay` safe/unsafe                                         | ky `src/workspace.ts:10-150`                                                                      |
| `src/session/sockets.ts`          | Watch, reattach, frame decode and dispatch                                                               | ky `src/sockets.ts`                                                                               |
| `src/session/fold.ts`, `state.ts` | Pure state, if `docs/model.md` adds a log                                                                | scotty `src/session/fold.ts`, `log.ts`                                                            |
| `src/home/object.ts`              | `Home` DO: session index, projects, list socket                                                          | scotty `src/creds/object.ts`                                                                      |
| `src/home/vault.ts`               | Vault tables, device-login alarm, token reads                                                            | ky `src/vault.ts`                                                                                 |
| `src/providers/`                  | `contract.ts`, `endpoint.ts`, `sources.ts`, `sources/*.ts`, `chatgpt.ts`                                 | ky `src/providers/`                                                                               |
| `src/github/proxy.ts`             | `GithubProxy`, `proxyGit`, push filter                                                                   | ky `src/github.ts`; scotty `src/creds/git.ts:8-14`                                                |
| `src/protocol/`                   | Client and server frame Schemas, shared with the UI and CLI                                              | ky `src/protocol.ts`, `src/client-messages.ts`; scotty `docs/design.md:18-55` (one protocol file) |
| `src/ui/`                         | The browser client, including `connection.ts`                                                            | ky `src/connection.ts`; `docs/plan.md` chunk 1 files                                              |
| `cli/main.ts`, `cli/client.ts`    | CLI entry (a host boundary) and the typed client shared with e2e                                         | scotty `docs/design.md:18-55`, scotty `.oxlintrc.json:72-80`                                      |
| `e2e/`                            | `verify-raiden` recipes against `raiden-dev`                                                             | scotty `e2e/`                                                                                     |

Tests sit beside their files as `*.test.ts` (landmines `colocated-tests`).

## Open questions

1. **Vault placement.** `docs/decisions.md:6` puts the vault in `Home`; ky keeps it in a DO that only the Worker calls (ky `src/vault.ts:15-54`). If `Session` must read a model token for each turn, `Home` becomes a hot per-turn dependency. Confirm `Home`, or amend decisions.
2. **Workspace git auth.** The Workspace's git client runs inside `Session` (ky `src/server.ts:169-182`, `allowGitNetwork`), not in a container, so `interceptOutboundHttp` never sees it. Does it fetch through `ctx.exports.GithubProxy({ props: { session } })`, or is clone and push container-only?
3. **Commands on the socket or over HTTP.** This file takes ky's socket commands. scotty's HTTP commands carry an Idempotency-Key and share one typed client with the CLI and e2e (scotty `docs/design.md:59-111`). If the CLI is a first-class client, HTTP may fit better.
4. **ChatGPT route.** It depends on S2. If the Worker is refused, the call needs a container, which brings gaps 2 and 4 into chunk 2.
5. **Live API name.** `docs/plan.md:48` says `session.watch()` + `applyImmutable`; ky on agents 0.30 calls `harness.session(id).events()` with `stream.snapshot` and `stream.start` (ky `src/sockets.ts:686-703`). Check the name against agents 0.34 in S2.
6. **Dev Access guard.** The dev var (ky's `KY_DEV`) must never reach a deployed stage. Should the Worker refuse to start when it is set alongside a real `ACCESS_AUD`, or is keeping it out of `wrangler.jsonc` enough?
