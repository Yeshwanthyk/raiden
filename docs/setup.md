# Setup

How to run raiden on your own Cloudflare account, and on your machine for development. The short
version is the README's "Set up raiden in 5 minutes".

## 1. Install the CLI

```sh
curl -fsSL https://raw.githubusercontent.com/Yeshwanthyk/raiden/main/install.sh | sh
```

It clones raiden to `~/.raiden` (or installs the checkout it runs from), runs
`pnpm install --frozen-lockfile`, and writes a `raiden` shim to `~/.local/bin`. Inside a checkout,
`pnpm raiden <command>` does the same without the shim.

## 2. Deploy: `raiden init`

```sh
raiden init --name raiden-me [--email you@example.com] [--account <id>] [--dry-run] [--force]
```

| Step    | What it does                                                                                                      |
| ------- | ----------------------------------------------------------------------------------------------------------------- |
| Check   | Validates `--name` and the email, then lists accounts, scripts, buckets and Access apps to prove each permission  |
| Owner   | Refuses an Access app `<name>` that guards anything else; asks before deploying over a non-raiden Worker `<name>` |
| Build   | `vite build`, then a deploy config with your name, your bucket, and `workers_dev` on                              |
| Bucket  | Creates the R2 bucket `<name>-files` unless it exists                                                             |
| Worker  | `wrangler deploy` to `https://<name>.<subdomain>.workers.dev`                                                     |
| Access  | Creates or updates the self-hosted Access app whose destination is this Worker, admitting only your email         |
| Secrets | Waits until Access answers in front of the Worker, then sets `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `ACCESS_EMAILS`  |
| Config  | Writes `~/.config/raiden/config.json` (`name`, `accountId`, `url`) for the other commands                         |

The token is `CLOUDFLARE_API_TOKEN` only: `wrangler login`'s OAuth scopes include no Access scope,
so it cannot create the Access app. The account is the one the token reaches, or
`--account <id or name>`. The email is `--email`, else `git config user.email`; it is stored in the
Worker secret `ACCESS_EMAILS` and in the Access app's policy.

`--dry-run` prints the plan (create, keep or update per resource) and changes nothing. Running
`init` again updates every resource in place.

The token needs these permissions; `init` checks them before building, and when one is missing
it stops, names it, and prints a token page link with all four filled in:

- Account Settings: Read
- Workers Scripts: Edit
- Workers R2 Storage: Edit
- Access: Apps and Policies: Edit
- Containers: Edit (optional; for the container sandbox, see below)

The account needs a `workers.dev` subdomain. A new account gets one the first time you open
Workers & Pages in the dashboard; `init` says so if it is missing.

## 3. Sign in and connect

```sh
cloudflared access login https://raiden-me.<subdomain>.workers.dev
raiden login github
raiden login chatgpt
```

Every CLI command after `init` reaches the Worker through Access with the token cloudflared keeps
in `~/.cloudflared` (scotty `cli/client.ts:257-300`). `login github` takes the token from
`gh auth token`'s stdout (or stdin with `--stdin`) and sends it in the request body to the Worker's
vault, never in argv or output. `login chatgpt` prints a device code,
opens the page, and waits until you enter it.

## 4. Check: `raiden doctor`

| Line    | Passes when                                                      | Fix it prints                    |
| ------- | ---------------------------------------------------------------- | -------------------------------- |
| Setup   | A config or `RAIDEN_URL` names the address                       | `raiden init --name <name>`      |
| Access  | An anonymous `/api/health` redirects to `*.cloudflareaccess.com` | `raiden init --name <name>`      |
| Sign-in | cloudflared has a token for the address                          | `cloudflared access login <url>` |
| Worker  | `/api/health` answers with a version id and timestamp            | `raiden init --name <name>`      |
| Home    | The session list answers                                         | `raiden init --name <name>`      |
| GitHub  | The stored token lists repositories                              | `raiden login github`            |
| Models  | At least one model is usable (Workers AI always is)              | `raiden login chatgpt`           |

It exits 3 when a line fails. `--json` prints the checks as JSON, which is also the default when
stdout is not a terminal.

## 5. Remove: `raiden destroy`

```sh
raiden destroy --name raiden-me
```

It removes the Access app whose destination is this Worker, the Worker with every Durable Object,
and the bucket after emptying it, then lists the account again and fails if any of them is left.
It refuses unless this machine's config names `raiden-me` and the Worker exports raiden's `Home`
and `Session` classes; `--force` skips both checks. In a terminal it asks you to type the name.
An Access app that guards another Worker is never removed.

## 6. Local development

```sh
pnpm install
git submodule update --init
cp .dev.vars.example .dev.vars   # set RAIDEN_DEV_EMAIL and ACCESS_EMAILS to your email
pnpm dev
```

Workers AI is a remote binding even under `pnpm dev`, so `pnpm dev` and `pnpm verify` need a
`wrangler login` session. `pnpm verify` runs the verifier against a fresh `pnpm dev`
(`.agents/skills/verify-raiden/SKILL.md`).

## raiden-dev (maintainer)

The `raiden-dev` stage is the `env.dev` block in `wrangler.jsonc`: a custom domain and zone route
on the maintainer's zone instead of `workers.dev`, because scotty's wildcard route on that zone
would otherwise capture the host. Deploy it with that environment as written:

```sh
CLOUDFLARE_API_TOKEN=$(security find-generic-password -s scotty-cloudflare -w) pnpm deploy:dev
```

`pnpm deploy:dev` is `raiden init --env dev --name raiden-dev`: the same steps, with the address
taken from the built `env.dev` config, which must be the Worker `raiden-dev`. The maintainer's token has no Access Organizations read, so
`init` reads the team domain from Access's own redirect and refuses to set secrets until that
redirect's `kid` is this app's aud. `pnpm verify --stage dev` then needs `RAIDEN_URL`,
`CLOUDFLARE_ACCOUNT_ID` and a `cloudflared access login` for the stage.

## Containers

`init` asks Cloudflare whether the token reaches Containers (`/containers/me`). If it does, the
plan has a `sandbox Session container` step: `init` gives the `Session` class the container block
`env.dev` has, pinned to the same image, and runs `deploy/image.ts` before `wrangler deploy`. If
not, the step is `skip sandbox worker-shell`, the Worker deploys without containers, and chats get
only the worker-shell tool. `raiden doctor` reports which, from what `init` recorded. `destroy`
removes the container application bound to the Worker's `Session` namespace before the Worker.
With `--env dev`, the environment's own containers block decides, and `init` stops if the token
cannot reach Containers.

In `wrangler.jsonc`, only `env.dev` has containers. `init` first runs `deploy/image.ts`, which builds the
sandbox image with no Docker: it copies the pinned `node:22.23.5-trixie` and computerd layers by
digest, the way scotty's `deploy/image.ts` copies images, adds a layer with Debian's
`fuse3`/`libfuse3-4` 3.17.2 (computerd needs libfuse 3.17+), and pushes the result to
`registry.cloudflare.com/<account>/raiden/sandbox`. `wrangler.jsonc` pins that image by digest
with no account in it. When an input changes, the script stops and prints the new reference; put
it in `wrangler.jsonc` and deploy again. `node --experimental-strip-types deploy/image.ts --digest`
prints it without pushing. Container stdout (computerd's startup errors) is in Workers
Observability under the container's application id, not under `raiden-dev`.

## Not here yet

- Prod and CI.
