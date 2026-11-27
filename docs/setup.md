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
raiden init --name raiden-me [--zone example.com] [--email you@example.com] [--account <id>] [--dry-run] [--force]
```

| Step    | What it does                                                                                                      |
| ------- | ----------------------------------------------------------------------------------------------------------------- |
| Check   | Validates `--name` and the email, then lists accounts, scripts, buckets and Access apps to prove each permission  |
| Owner   | Refuses an Access app `<name>` that guards anything else; asks before deploying over a non-raiden Worker `<name>` |
| Build   | `vite build`, then a deploy config with your name and your bucket                                                 |
| Bucket  | Creates the R2 bucket `<name>-files` unless it exists                                                             |
| Worker  | `wrangler deploy` to `https://<name>.<subdomain>.workers.dev`, or with `--zone` to `https://<name>.<zone>`        |
| Access  | Creates or updates the self-hosted Access app whose destination is this Worker, admitting only your email         |
| Preview | With `--zone` only: the preview route, a wildcard DNS record if the zone has none, and the bypass app (below)     |
| Secrets | Waits until Access answers, then sets `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `ACCESS_EMAILS` (and `PREVIEW_SECRET`)  |
| Config  | Writes `~/.config/raiden/config.json` (`name`, `accountId`, `url`, `sandbox`, `zone`) for the other commands      |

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
- Zone: Read, Workers Routes: Edit, DNS: Edit (only with `--zone`; see "Previews" below)

Without `--zone` the account needs a `workers.dev` subdomain. A new account gets one the first
time you open Workers & Pages in the dashboard; `init` says so if it is missing.

### Previews: `--zone`

The Preview pane serves a session's dev server from its own host,
`<label>-<port>-<name>-preview.<zone>`. Those hosts need a zone, so on `workers.dev` alone
previews are off: the plan shows `skip preview off`, and `raiden doctor` says the same. With
`--zone <a zone on the account>`, `init` puts raiden at `https://<name>.<zone>` (a custom domain
and a zone route, `workers_dev` off), because the preview cookie works only when preview hosts are
same-site with the app, and makes:

1. the zone route `*-<name>-preview.<zone>/*` to the Worker, with the Worker var
   `PREVIEW_SUFFIX=-<name>-preview.<zone>`;
2. a proxied wildcard record `*.<zone>` (`AAAA 100::`, comment `raiden <name> preview`), unless
   the zone already has a wildcard record, which it leaves alone;
3. the Access app `<name>-preview`: a `public` destination `*-<name>-preview.<zone>` with a bypass
   policy, since an Access login cannot complete inside the Preview frame;
4. a fresh `PREVIEW_SECRET` on every run, which ends every preview cookie.

`init` refuses an Access app named `<name>-preview` that covers anything else; it takes over one
that covers `<name>-preview.<zone>`, the single preview host earlier raiden made. Same-site risk
applies (see "Preview origins" below).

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
| Sandbox | `init` found Containers (skip: no session can start)             | add "Containers: Edit", re-init  |
| Preview | `init` ran with `--zone` (skip: off, workers.dev only)           | `raiden init --zone <zone>`      |
| GitHub  | The stored token lists repositories                              | `raiden login github`            |
| Models  | At least one model is usable (Workers AI always is)              | `raiden login chatgpt`           |

It exits 3 when a line fails. `--json` prints the checks as JSON, which is also the default when
stdout is not a terminal.

## 5. Remove: `raiden destroy`

```sh
raiden destroy --name raiden-me
```

It removes the zone routes and custom domain bound to this Worker, the wildcard record whose
comment is `raiden <name> preview`, the container application, the Access app whose destination is
this Worker and the `<name>-preview` bypass for this Worker's preview hosts, the Worker with every
Durable Object, and the bucket after emptying it, then lists the account and zone again and fails
if any of them is left. Routes, records and Access apps it did not make are never touched.
It refuses unless this machine's config names `raiden-me` and the Worker exports raiden's `Home`
and `Session` classes; `--force` skips both checks. In a terminal it asks you to type the name.
An Access app that guards another Worker is never removed.

## 6. Local development

```sh
pnpm install
git submodule update --init
pnpm dev:setup                   # creates .dev.vars from git email & checks auth readiness
pnpm dev
```

Workers AI is a remote binding even under `pnpm dev`, so `pnpm dev` and `pnpm verify` need a
`wrangler login` session. Use `pnpm dev:reset` to clear local sessions/projects/Session DOs/R2
files while keeping your Home vault, settings, instructions, and skills intact.

### E2E verification & logs

```sh
pnpm verify:smoke                              # fast ~5s local E2E smoke test
pnpm verify --only chat,subagents              # targeted local suites
pnpm verify --url http://localhost:5173 --only smoke  # run against an already-running pnpm dev
pnpm verify:dev --only smoke                   # fast cloud E2E against raiden-dev (auto-reads config)
pnpm verify:dev --no-redeploy                  # full cloud E2E without redeploying
pnpm logs [--session <id>] [--errors]          # live Cloudflare Worker + DO logs
pnpm debug <session-id> [--local <url>]        # inspect Session DO phase, sandbox & SQLite events
```

See `.agents/skills/verify-raiden/SKILL.md` for the full suite list and evidence layout.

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

### The wildcard route

scotty owns a `*.yeshyendamuri.dev/*` route. A custom domain alone does not beat it: requests
to `raiden-dev.yeshyendamuri.dev` reached scotty's Worker behind scotty's Access app. The zone
route `raiden-dev.yeshyendamuri.dev/*` is more specific, so it wins. The preview route
`*-raiden-dev-preview.yeshyendamuri.dev/*` has a longer fixed part than scotty's, so it wins for
raiden's preview hosts and matches no other host. `raiden init` stops
with "behind another Access app" if the `kid` it sees is still someone else's aud after two
minutes. Never edit scotty's route or DNS to fix this.

### Preview origins

Each (session, port) preview is served from its own host, `<label>-<port>` followed by the
Worker var `PREVIEW_SUFFIX`; `wrangler.jsonc` `env.dev` sets it to
`-raiden-dev-preview.yeshyendamuri.dev`. A stage needs three things for it:

1. A proxied DNS record that answers for those hosts. `yeshyendamuri.dev` already has a wildcard
   record, so dev adds none; a zone without one needs `*` (or `*.<sub>` with a suffix under it).
2. A zone route `*<PREVIEW_SUFFIX>/*` to this Worker.
3. An Access bypass for `*<PREVIEW_SUFFIX>`, which `raiden init` makes, since an Access
   login cannot complete inside the Preview frame. The Worker's signed link and cookie gate it.

Same-site risk: a preview host under the app's registrable domain is same-site to the app. Repo
JavaScript in a preview can set cookies on the whole domain (cookie tossing), and browsers send
same-site requests whatever the cookie's `SameSite`. raiden reads only cookies it signed, its
preview cookie is `__Host-` so no other host can set it, and the app refuses same-site `/api/`
calls, but other apps on the same domain get no such guard. A self-hoster should give previews a
registrable domain of their own: point `PREVIEW_SUFFIX`, the route and the bypass at a separate
zone. The frame is then cross-site to the app, so its cookie would need `SameSite=None;
Partitioned`, which raiden does not set yet.

## Containers

`init` asks Cloudflare whether the token reaches Containers (`/containers/me`). If it does, the
plan has a `sandbox Session container` step: `init` gives the `Session` class the container block
`env.dev` has, pinned to the same image, and runs `deploy/image.ts` before `wrangler deploy`. If
not, the step is `skip sandbox off`, the Worker deploys without containers, and no session can
start. `raiden doctor` reports which, from what `init` recorded. `destroy`
removes the container application bound to the Worker's `Session` namespace before the Worker.
With `--env dev`, the environment's own containers block decides, and `init` stops if the token
cannot reach Containers.

The same step adds the `Claude` container, which runs Claude Code for the Claude subscription and
nothing else. Without Containers, Settings cannot save a setup token and Claude models stay locked.
To sign in, run `claude setup-token` on your own machine and paste the `sk-ant-oat…` token into
Settings → Models → Claude. Settings saves it once a test call answers. raiden stops a request that
Anthropic wants to charge to usage credits. It only learns of an accepted charge when that answer
ends, so one answer, plus any already running, can be charged first. Turn usage credits off in your
Claude account to rule that out.

In `wrangler.jsonc`, only `env.dev` has containers. `init` first runs `deploy/image.ts`, which builds the
sandbox image with no Docker: it copies the pinned `node:22.23.5-trixie` and computerd layers by
digest, the way scotty's `deploy/image.ts` copies images, adds a layer with Debian's
`fuse3`/`libfuse3-4` 3.17.2 (computerd needs libfuse 3.17+), and pushes the result to
`registry.cloudflare.com/<account>/raiden/sandbox`. `wrangler.jsonc` pins that image by digest
with no account in it. When an input changes, the script stops and prints the new reference; put
it in `wrangler.jsonc` and deploy again. The script also builds the Claude image on the same node
base: the npm tarball that holds the Claude Code binary, pinned by digest, and a bundle of
`deploy/claude/main.ts`, pushed to `raiden/claude`. A change to the bridge or its packages changes
that reference. `node --experimental-strip-types deploy/image.ts --digest`
prints it without pushing. Container stdout (computerd's startup errors) is in Workers
Observability under the container's application id, not under `raiden-dev`.

## GitHub Actions

Pull requests run `pnpm check` and `pnpm verify:smoke`. The smoke test starts a local Worker and checks HTTP and WebSocket session behavior.

On a push to `main`, the same checks gate deployment to `raiden-dev`. The workflow publishes the pinned container images and tags the Worker with the commit SHA. It verifies that the tagged version receives all traffic and that an anonymous request reaches the Access login. The job summary links to the Desk.

Configure the GitHub environment `raiden-dev` to allow only the `main` branch. Set its variable `CLOUDFLARE_ACCOUNT_ID` and environment secret `CLOUDFLARE_API_TOKEN`. Use a dedicated deploy token for the existing Worker, container registry and zone routes. Initial Access setup still runs locally through `raiden init`.

Authenticated cloud fixture runs and production deployment are manual.
