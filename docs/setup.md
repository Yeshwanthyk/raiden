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
raiden init --name raiden-me [--email you@example.com] [--account <id>] [--dry-run]
```

| Step       | What it does                                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------------------------------- |
| Token      | `CLOUDFLARE_API_TOKEN`, else `wrangler auth token` from your `wrangler login`                                    |
| Account    | The one account the token reaches; with several, `--account <id or name>`                                        |
| Email      | `--email`, else `git config user.email`; it is stored only as a Worker secret                                    |
| Build      | `vite build`, then a deploy config with your name, your bucket, and `workers_dev` on                             |
| Bucket     | Creates the R2 bucket `<name>-files` unless it exists                                                            |
| Worker     | `wrangler deploy` to `https://<name>.<subdomain>.workers.dev`                                                    |
| Access     | Creates or updates the self-hosted Access app `<name>` that admits only your email                               |
| Secrets    | Waits until Access answers in front of the Worker, then sets `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `ACCESS_EMAILS` |
| Config     | Writes `~/.config/raiden/config.json` (`name`, `accountId`, `url`) for the other commands                        |
| Containers | Deployed only when the build declares them; the plan line says how many                                          |

`--dry-run` prints the plan (create, keep or update per resource) and changes nothing. Running
`init` again updates every resource in place.

The token needs these permissions; when one is missing, `init` stops, names it, and prints a
token page link with all four filled in:

- Account Settings: Read
- Workers Scripts: Edit
- Workers R2 Storage: Edit
- Access: Apps and Policies: Edit

The account needs a `workers.dev` subdomain. A new account gets one the first time you open
Workers & Pages in the dashboard; `init` says so if it is missing.

## 3. Sign in and connect

```sh
cloudflared access login https://raiden-me.<subdomain>.workers.dev
gh auth token | raiden login github
raiden login chatgpt
```

Every CLI command after `init` reaches the Worker through Access with the token cloudflared keeps
in `~/.cloudflared` (scotty `cli/client.ts:257-300`). `login github` reads the token from stdin,
else from `gh auth token`, and stores it in the Worker's vault; the token is passed in the child's
environment and the request body, never in argv or output. `login chatgpt` prints a device code,
opens the page, and waits until you enter it.

## 4. Check: `raiden doctor`

| Line    | Passes when                                                      | Fix it prints                          |
| ------- | ---------------------------------------------------------------- | -------------------------------------- |
| Setup   | A config or `RAIDEN_URL` names the address                       | `raiden init --name <name>`            |
| Access  | An anonymous `/api/health` redirects to `*.cloudflareaccess.com` | `raiden init --name <name>`            |
| Sign-in | cloudflared has a token for the address                          | `cloudflared access login <url>`       |
| Worker  | `/api/health` answers with a version id and timestamp            | `raiden init --name <name>`            |
| Home    | The session list answers                                         | `raiden init --name <name>`            |
| GitHub  | The stored token lists repositories                              | `gh auth token \| raiden login github` |
| Models  | At least one model is usable (Workers AI always is)              | `raiden login chatgpt`                 |

It exits 3 when a line fails. `--json` prints the checks as JSON, which is also the default when
stdout is not a terminal.

## 5. Remove: `raiden destroy`

```sh
raiden destroy --name raiden-me
```

It removes the Access app, the Worker with every Durable Object, and the bucket after emptying it,
then lists the account again and fails if anything named `raiden-me` is left.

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

`pnpm deploy:dev` is `raiden init --env dev`: the same steps, with the name and address taken
from the built `env.dev` config. The maintainer's token has no Access Organizations read, so
`init` reads the team domain from Access's own redirect and refuses to set secrets until that
redirect's `kid` is this app's aud. `pnpm verify --stage dev` then needs `RAIDEN_URL`,
`CLOUDFLARE_ACCOUNT_ID` and a `cloudflared access login` for the stage.
