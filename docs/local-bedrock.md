# Run Raiden locally with Amazon Bedrock

Raiden can already run a **No project** Thread or Captain with Bedrock. The web app, Worker, sessions and files run on your machine. AWS receives the model requests and bills for inference. No Cloudflare account, deployment or AWS CLI is required.

## Connect once

1. Use the Node version in [the checkout](../.nvmrc) and pnpm. On a fresh checkout run `pnpm install --frozen-lockfile`, then `pnpm local`. Open the loopback address it prints. If the server is already running, go straight to [local Model providers](http://127.0.0.1:5173/settings#connections) on the default port.
2. In the [Bedrock console](https://console.aws.amazon.com/bedrock/), select your AWS region. Under **API keys**, generate a short-term key. It works only in that region and expires with the session or after 12 hours, whichever comes first. See [AWS key generation](https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys-generate.html).
3. In **Settings → Model providers → Amazon Bedrock**, enter that region and the Bedrock API key. Click **Save**. Raiden stores the key locally. There is no automatic refresh or AWS profile lookup. To replace an expired key, choose **Remove** and save a fresh one.
4. In **Default models** or the composer, explicitly select **Amazon Bedrock** and a model your account can invoke. Start a **No project** Thread. To check streaming and file tools, ask it to write `bedrock-ok` to `check.txt`, read the file back and return its contents. Verify the tool results and reply. Restart with the same state directory and reopen the Thread to check persistence.

To use Rune, point it at that same server with `RAIDEN_URL=http://127.0.0.1:5173 pnpm desktop`. For the CLI use `RAIDEN_URL=http://127.0.0.1:5173 node cli/main.ts ls`. Adjust the port to match the server. See [desktop prerequisites](../README.md#try-the-rune-desktop-prototype-on-macos).

## If the key saves but a turn fails

**Save** calls the regional `ListFoundationModels` API without sending a prompt. An invocation-only key can fail this check. Conversely, a successful check only proves the key can list models. The [picker](../src/providers/models.ts) uses a pinned catalog, independent of your account's entitlements.

Check the selected model, source region, key expiry and [Bedrock runtime permissions](https://docs.aws.amazon.com/bedrock/latest/userguide/endpoints.html), including `bedrock:InvokeModelWithResponseStream`. Claude uses global inference profiles that may process requests in other regions. GPT-OSS 20B and 120B use regional model IDs. OpenCode Go has its own credential and model list.

The [provider adapter](../src/providers/inference.ts) sends Claude requests to [Anthropic Messages](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-messages-api.html) and GPT-OSS requests to [OpenAI Chat Completions](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-chat-completions.html) on the AWS Bedrock runtime. Both run through the [same session harness](../src/session/object.ts).

## Local boundaries

- Keep `pnpm local` bound to `127.0.0.1`. Local mode grants owner access without a Cloudflare login. Avoid public tunnels and shared hosts. [`pnpm local`](../scripts/local.sh) serves a production build on `127.0.0.1` only, without remote Cloudflare bindings. GitHub, network tools and external model providers still contact their own services.
- Protect `~/.local/share/raiden`. The [vault](../src/home/vault.ts) stores credentials as text in local SQLite. For a separate instance, use a private directory outside the checkout, for example `RAIDEN_LOCAL_STATE="$HOME/.local/share/raiden-test" pnpm local --port 5194`. Use the same directory to resume. Changing only the port shares the state.
- A project-free chat has a private persistent workspace and can delegate. It has no terminal or direct access to your machine's source tree. [Home](../src/home/object.ts) requires a project for a session runner. The normal [Git clone](../src/session/git.ts) starts a [sandbox](../src/session/sandbox.ts) first, and the [local Worker configuration](../wrangler.jsonc) supplies no container. Pairing a runner alone cannot supply that checkout. A local repository backend would be separate work.

## Verification on 2026-12-17

Checked Raiden `b618e72` with Node 24.21.0, pnpm 11.29.0 and Pi 1.10.0. The loopback Worker returned `local: true`, the CLI listed the empty isolated instance, and an invalid region returned HTTP 400. In isolated storage, Claude and GPT-OSS model preferences survived a full server restart.

```sh
pnpm exec vitest run src/providers/providers.test.ts src/session/models.test.ts src/ui/settings.test.tsx src/access/access.test.ts
```

All 51 tests passed. The [provider test](../src/providers/providers.test.ts) uses [intercepted AWS responses](../tools/model/scripted.ts) for key validation, both streaming formats and key removal. Live AWS inference and Bedrock tool execution remain unverified without an owner-configured key. No deployed resources were changed.
