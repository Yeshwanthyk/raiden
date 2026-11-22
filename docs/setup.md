# Setup

How to run raiden on your machine and on the `raiden-dev` stage. There is no prod deploy yet;
nothing here touches a Worker not named `raiden-dev*`.

## 1. Local

```sh
pnpm install
git submodule update --init
cp .dev.vars.example .dev.vars   # set RAIDEN_DEV_EMAIL and ACCESS_EMAILS to your email
pnpm dev
```

Workers AI is a remote binding even under `pnpm dev`, so `pnpm dev` and `pnpm verify` need a
`wrangler login` session. `pnpm verify` runs the verifier against a fresh `pnpm dev`
(`.agents/skills/verify-raiden/SKILL.md`).

## 2. Cloudflare token

The stage reuses scotty's API token from the macOS Keychain, service `scotty-cloudflare`
(scotty `docs/setup.md` §3 lists its permissions). Use it inline only:

```sh
CLOUDFLARE_API_TOKEN=$(security find-generic-password -s scotty-cloudflare -w) <cmd>
```

Never print it, write it to a file or commit it. To check it, print its length or a sha256
prefix. The token needs Workers Scripts edit, Workers Routes edit and Access apps edit on the
`yeshyendamuri.dev` account and zone. It has no Access Organizations read, so `deploy/access.ts`
reads the team domain from Access's own redirect instead of the API.

## 3. Stage variables

The account id, owner email and URL are not committed. Generate `work/dev-env.sh` (gitignored)
from scotty's `~/.config/scotty/config.json`; do not source scotty's `work/dev-env.sh`, which
holds other secrets.

```sh
mkdir -p work
node -e '
const c = require(process.env.HOME + "/.config/scotty/config.json");
console.log(`export CLOUDFLARE_ACCOUNT_ID=${c.accountId}`);
console.log(`export RAIDEN_OWNER_EMAIL=${c.email}`);
console.log(`export RAIDEN_URL=https://raiden-dev.${c.domain}`);
' > work/dev-env.sh
```

## 4. Deploy raiden-dev

```sh
. work/dev-env.sh
CLOUDFLARE_API_TOKEN=$(security find-generic-password -s scotty-cloudflare -w) pnpm deploy:dev
```

`pnpm deploy:dev` runs three things:

1. `CLOUDFLARE_ENV=dev vite build` writes `dist/raiden/wrangler.json` with name `raiden-dev`.
2. `wrangler deploy` uploads it and applies the `env.dev` routes in `wrangler.jsonc`: the custom
   domain `raiden-dev.yeshyendamuri.dev` and the zone route `raiden-dev.yeshyendamuri.dev/*`, and
   the zone route `*-raiden-dev-preview.yeshyendamuri.dev/*` for the preview origins.
   `workers.dev` and preview URLs are off, so Access is the only door.
3. `deploy/access.ts` creates or updates the self-hosted Access app `raiden-dev` (Worker and
   preview-Worker destinations, one allow policy for `RAIDEN_OWNER_EMAIL`, 720h sessions). It
   then waits up to two minutes until an anonymous `GET /api/health` answers 302 with this
   app's aud as `kid`, and sets the Worker secrets `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` and
   `ACCESS_EMAILS` with `wrangler secret bulk`, and a new random `PREVIEW_SECRET`, which ends
   every open preview's cookie. It also creates or updates `raiden-dev-preview`, an Access app
   for `*-raiden-dev-preview.yeshyendamuri.dev` with a public destination and a bypass policy.

Rerunning it is safe: each step finds what exists and updates it.

What it leaves on Cloudflare:

| Resource                                                       | Made by            |
| -------------------------------------------------------------- | ------------------ |
| Worker `raiden-dev` and its Durable Objects                    | `wrangler deploy`  |
| Custom domain `raiden-dev.yeshyendamuri.dev` (DNS, cert)       | `wrangler deploy`  |
| Zone route `raiden-dev.yeshyendamuri.dev/*`                    | `wrangler deploy`  |
| Zone route `*-raiden-dev-preview.yeshyendamuri.dev/*`          | `wrangler deploy`  |
| Access app `raiden-dev`                                        | `deploy/access.ts` |
| Access app `raiden-dev-preview` (bypass; signed links gate it) | `deploy/access.ts` |
| Secrets `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `ACCESS_EMAILS`    | `deploy/access.ts` |
| Secret `PREVIEW_SECRET`                                        | `deploy/access.ts` |

### The wildcard route

scotty owns a `*.yeshyendamuri.dev/*` route. A custom domain alone does not beat it: requests
to `raiden-dev.yeshyendamuri.dev` reached scotty's Worker behind scotty's Access app. The zone
route `raiden-dev.yeshyendamuri.dev/*` is more specific, so it wins. The preview route
`*-raiden-dev-preview.yeshyendamuri.dev/*` has a longer fixed part than scotty's, so it wins for
raiden's preview hosts and matches no other host. `deploy/access.ts` stops
with "behind another Access app" if the `kid` it sees is still someone else's aud after two
minutes. Never edit scotty's route or DNS to fix this.

### Preview origins

Each (session, port) preview is served from its own host, `<label>-<port>` followed by the
Worker var `PREVIEW_SUFFIX`; `wrangler.jsonc` `env.dev` sets it to
`-raiden-dev-preview.yeshyendamuri.dev`. A stage needs three things for it:

1. A proxied DNS record that answers for those hosts. `yeshyendamuri.dev` already has a wildcard
   record, so dev adds none; a zone without one needs `*` (or `*.<sub>` with a suffix under it).
2. A zone route `*<PREVIEW_SUFFIX>/*` to this Worker.
3. An Access bypass for `*<PREVIEW_SUFFIX>`, which `deploy/access.ts` makes, since an Access
   login cannot complete inside the Preview frame. The Worker's signed link and cookie gate it.

Same-site risk: a preview host under the app's registrable domain is same-site to the app. Repo
JavaScript in a preview can set cookies on the whole domain (cookie tossing), and browsers send
same-site requests whatever the cookie's `SameSite`. raiden reads only cookies it signed, its
preview cookie is `__Host-` so no other host can set it, and the app refuses same-site `/api/`
calls, but other apps on the same domain get no such guard. A self-hoster should give previews a
registrable domain of their own: point `PREVIEW_SUFFIX`, the route and the bypass at a separate
zone. The frame is then cross-site to the app, so its cookie would need `SameSite=None;
Partitioned`, which raiden does not set yet.

## 5. Sign in

```sh
cloudflared access login https://raiden-dev.yeshyendamuri.dev
```

It opens a browser for the owner email and stores the token in `~/.cloudflared`.
`cloudflared access token -app=https://raiden-dev.yeshyendamuri.dev` prints it while it lasts;
the verifier and any script read it from there (scotty `cli/client.ts:257-300`).

## 6. Verify the stage

```sh
. work/dev-env.sh
CLOUDFLARE_API_TOKEN=$(security find-generic-password -s scotty-cloudflare -w) pnpm verify --stage dev
```

It drives `raiden-dev` through Access and redeploys it once mid-turn
(`.agents/skills/verify-raiden/features/chat-survives-redeploy.md`), so the branch you run it
from is what `raiden-dev` serves afterwards. Without a token it exits 3 and says
`run cloudflared access login <url>`.

## Containers

Only `env.dev` has containers. `pnpm deploy:dev` first runs `deploy/image.ts`, which builds the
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
