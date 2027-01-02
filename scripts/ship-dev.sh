#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"
url=https://raiden-dev.yeshyendamuri.dev

account=${CLOUDFLARE_ACCOUNT_ID:-$(pnpm exec wrangler whoami --json | sed -n '/^{/,$p' | jq -er '.accounts | select(length == 1) | .[0].id')} || {
  echo "ship: log in with pnpm exec wrangler login, or set CLOUDFLARE_ACCOUNT_ID if you have several accounts." >&2
  exit 1
}

git fetch --quiet origin main
sha=$(git rev-parse origin/main)
echo "ship: $(git log -1 --format='%h %s' "$sha")"

tmp=$(cd "$(mktemp -d)" && pwd -P)
trap 'cd "$root"; git worktree remove --force "$tmp/raiden" 2>/dev/null || true; rm -rf "$tmp"; git worktree prune' EXIT
git worktree add --quiet --detach "$tmp/raiden" "$sha"
cd "$tmp/raiden"

git submodule --quiet update --init --depth 1 vendor/effect
pnpm install --frozen-lockfile
pnpm providers:refresh
pnpm check
RAIDEN_OFFLINE=1 pnpm verify:smoke

CLOUDFLARE_ENV=dev pnpm build
config=dist/raiden/wrangler.json
jq -e '.name == "raiden-dev" and .vars.RAIDEN_STAGE == "dev" and .r2_buckets[0].bucket_name == "raiden-dev-files"' "$config" >/dev/null

token=${CLOUDFLARE_API_TOKEN:-$(pnpm exec wrangler auth token | tail -1)}
CLOUDFLARE_API_TOKEN=$token CLOUDFLARE_ACCOUNT_ID=$account RAIDEN_IMAGE_CACHE="$root/work/image-cache" \
  node --experimental-strip-types --no-warnings deploy/image.ts

if [[ "$(git ls-remote origin refs/heads/main | cut -f1)" != "$sha" ]]; then
  echo "ship: main moved while this ran; run it again." >&2
  exit 1
fi

export CLOUDFLARE_ACCOUNT_ID=$account
CI=1 pnpm exec wrangler deploy --config "$config" --tag "$sha"

version=$(pnpm exec wrangler deployments list --name raiden-dev --json |
  jq -er 'max_by(.created_on).versions | select(length == 1 and .[0].percentage == 100) | .[0].version_id')
pnpm exec wrangler versions view "$version" --name raiden-dev --json |
  jq -e --arg sha "$sha" '.annotations["workers/tag"] == $sha' >/dev/null
response=$(curl --silent --show-error --header 'Accept: text/html' --output /dev/null --write-out '%{http_code} %{redirect_url}' "$url/api/health")
[[ "$response" == "302 https://little-firefly-fba8.cloudflareaccess.com/cdn-cgi/access/login/"* ]]

echo "ship: $url runs ${sha:0:7}, version $version"
