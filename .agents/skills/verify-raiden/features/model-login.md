# Model login

Settings (`/settings`) holds the model logins: ChatGPT through the openai-codex device flow, and
OpenCode Go and Anthropic API keys and a Claude setup token, each test-called before it is saved.
Every login lives in the Home vault; a Session reads it over Home RPC (`modelKey`) on each model request and never stores
it. Home's alarm polls a pending device flow; the ChatGPT token is refreshed on the first model
request within an hour of its expiry.
The composer's model chip picks the session's model; Workers AI is the default and needs nothing.

## Behaviors

- M1: Sign in with ChatGPT starts a device flow: Settings shows a one-time code and an Open
  ChatGPT link to `https://auth.openai.com/codex/device`, and polls until the flow ends. Cancel
  returns it to signed out.
- M2: a key the vendor refuses is not stored. The form shows the vendor's reason in red and the
  vendor stays signed out. An Anthropic key form refuses a subscription token (`sk-ant-oat…`), and
  the Claude form refuses anything else, without a call.
- M3: the chip lists every offered model, grouped by provider; a provider without a login is
  disabled with a Sign in link. Choosing a model sets it on the session (`setModel`), and the
  next turn is answered by that model.
- M4: Workers AI answers a new session with no login at all.
- M5: with a login present, a turn on that provider is answered by it (owner-gated, below).
- M6 (I4): no stored secret (GitHub token, model keys, ChatGPT access, refresh and id tokens)
  appears in a browser socket frame or fetch body, the live snapshot, the listing, the models
  status, the built bundle, or the evidence directory.

## User entry points

- Browser: `/settings` (sidebar foot "Settings"); the model chip at the left of the composer bar.
- HTTP: `GET /api/models`; `POST|DELETE /api/models/chatgpt`; `PUT|DELETE /api/models/keys/:vendor`
  with `{ key }`; `PUT /api/sessions/:id/model` with `{ provider, model }`.

## Drive

1. `models-status`: read `GET /api/models`. Only the state tags are recorded.
2. `chatgpt-device-start`: `POST /api/models/chatgpt`, open `/settings`, expect `pending` with the
   verification URL and a user code on screen, then `DELETE` and expect `signed_out`. Writes
   `settings-device-code.png`; records the code's shape only. Skipped when ChatGPT is already
   signed in, so a real login is never cancelled.
3. `key-refused-opencode-go`, `key-refused-anthropic`, `key-refused-claude`: type
   `sk-raiden-verify-<pid>-<vendor>` (for Claude, `sk-ant-oat01-raiden-verify-<pid>-claude`) into
   the form and Save. Expect `.key-form[data-refused]` with the vendor's reason and the status
   still `signed_out`. Writes `settings-key-refused-<vendor>.png`.
4. `model-switch`: a new session on the fixture with the alpha prompt; expect the reply from
   `cloudflare/<default>`. Open the chip (`model-menu.png`), choose
   `cloudflare/@cf/zai-org/glm-5.3`, send the beta prompt. Expect the agent doc's model and
   the second reply's `provider/model` to equal the choice. Writes `model-switched.png`.
5. `turn-chatgpt`, `turn-opencode-go`, `turn-anthropic`, `turn-claude`: when the provider is unlocked, set its
   model on the session, send a prompt, and expect the reply from that provider and model. A key
   in the keychain (`raiden-opencode-go`, `raiden-anthropic`, `raiden-claude`) is stored through Settings first.
   When still locked, `model-locked-<provider>` expects `PUT /model` to answer 409 "isn't signed
   in", and the turn step is reported unrun.
6. `secrets-absent`: `vite build`, then scan every source in M6 for the secrets verify knows (the
   GitHub token, the refused keys, keychain keys), and send the sources to the dev-only
   `POST /api/dev/secrets-scan`, where Home checks them against every stored secret, a ChatGPT
   login split into its three tokens. Home answers only a count and the names of sources that
   matched. Only lengths, counts and source names are recorded.

## Proof

Each step's JSON holds the status tags, the code shape, the refusal text, both replies'
`provider/model`, the scanned byte counts and `found: []`. Contract tests in
`src/providers/providers.test.ts` cover the routes' refusals (bad body, unknown vendor, unoffered
model, locked provider, subscription token) and that every offered model exists in the pi
catalog.

## Owner actions

These need the owner and prove M5 on `raiden-dev` once it is deployed:

1. Settings → ChatGPT → Sign in, then enter the code at the link. Proves `turn-chatgpt`.
2. An OpenCode Go key, in Settings or as keychain entry `raiden-opencode-go`. Proves
   `turn-opencode-go`.
3. An Anthropic API key (`sk-ant-api…`), in Settings or as keychain entry `raiden-anthropic`.
   Proves `turn-anthropic`.
4. A Claude setup token (`claude setup-token`, `sk-ant-oat…`), in Settings or as keychain entry
   `raiden-claude`. Proves `turn-claude`.

Then `pnpm verify --stage dev`.

## Gotchas

- `key-refused-claude` and `turn-claude` need the `Claude` container, which local dev does not
  have: the form says "try again" (`TestUnfinished`) there, so `key-refused-claude` is skipped. The
  first call after 10 idle minutes also starts the container.
- chatgpt.com answered with a 403 HTML page from local `wrangler dev` in S2, so a local ChatGPT
  turn proves nothing; prove it on a stage.
- The secrets scan route answers only on local dev and `raiden-dev` (`RAIDEN_STAGE=dev`); a stage
  deployed before it existed answers 404 and `secrets-absent` fails there until it is redeployed.
- The device code is single-use and expires in 15 minutes; an expired flow lands in `signed_out`
  with the reason.
