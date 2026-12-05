#!/usr/bin/env bash
set -eu
: "${TB:?set TB to the Tinybrowser executable}"
[[ $("$TB" --version) == 'tinybrowser 0.0.16' ]]
fixture=.agents/skills/verify-raiden/fixtures/reading
mkdir -p work
run=$(mktemp -d "$PWD/work/reading-XXXXXX")
export XDG_DATA_HOME="$run/profile" WRANGLER_SEND_METRICS=false
pnpm exec vite build --config "$fixture/vite.mjs" --outDir "$run/dist" >"$run/build.log"
# Start the built fixture worker, never the repository's default Worker.
node_modules/.bin/wrangler dev --local --ip 127.0.0.1 --port 5180 --inspector-port 0 --config "$run/dist/reading_fixture/wrangler.json" --persist-to "$run/state" >"$run/server.log" 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || :; "$TB" daemon stop --profile reading >/dev/null 2>&1 || :' EXIT
for i in {1..60}; do
  kill -0 "$server"
  grep -q 'Ready on http://127.0.0.1:5180' "$run/server.log" && break
  sleep 1
done
grep -q 'Ready on http://127.0.0.1:5180' "$run/server.log"
unset TINY_CDP
if [[ -n ${AGENT_BROWSER_EXECUTABLE_PATH:-} ]]; then node eval/browser/agent-browser/run.mjs --reading-only; fi
node eval/browser/reading-keyboard.mjs
args=()
[[ ${ISOLATED_NO_SANDBOX:-0} != 1 ]] || args+=(--no-sandbox)
endpoint=$("$TB" daemon start --profile reading "${args[@]}")
TINY_CDP=$(node -pe 'JSON.parse(require("fs").readFileSync(0)).url' <<<"$endpoint") node eval/browser/reading-keyboard.mjs
