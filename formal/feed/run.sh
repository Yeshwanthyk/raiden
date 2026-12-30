#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
root="$(cd ../.. && pwd)"
out="$root/work/formal-feed"
mkdir -p "$out/negative"
traces=$(mktemp -d "$out/traces.XXXXXXXX")
chart="${TLA_CHART:-$PWD/tla_chart.py}"
spock="${SPOCK:-$(python3 "$chart" engine --spock)}"
(cd "$root" && pnpm -s types)
"$root/node_modules/.bin/tsc" -p .
python3 "$chart" types Feed.tla --config Feed.cfg |
  awk '/^\/\// || /^\/\*\*/ {next} /^export type/ {print ""} {print}' |
  "$root/node_modules/.bin/oxfmt" --disable-nested-config --stdin-filepath feed.types.ts > "$out/feed.types.ts"
diff -u feed.types.ts "$out/feed.types.ts"

run() {
  python3 "$chart" run Feed.tla \
    --require-rule NoInference --require-rule Rechecked --require-rule Fresh \
    --require-rule OneDispatch --require-rule TerminalReceipt \
    --require-rule NoLateEffect --require-rule WakeArmed \
    --graph-limit 100000 "$@"
}

run --config Feed.cfg --viz chart.viz -o "$out/chart.checked.viz" | tee "$out/fixed.log"

test "$(grep -c ': works$' "$out/fixed.log")" = 10
for pair in Skip:NoInference Recheck:Rechecked Fence:Fresh Persist:OneDispatch \
            Terminal:TerminalReceipt Expire:NoLateEffect Clear:WakeArmed; do
  switch=${pair%%:*}
  rule=${pair#*:}
  sed "s/$switch = TRUE/$switch = FALSE/" Feed.cfg > "$out/negative/$switch.cfg"
  if [ "$switch" = Skip ]; then
    diff -u Before.cfg "$out/negative/Skip.cfg"
  fi
  code=0
  run --config "$out/negative/$switch.cfg" --timeout 180 > "$out/negative/$switch.log" 2>&1 || code=$?
  if [ "$code" -ne 1 ]; then
    cat "$out/negative/$switch.log"
    echo "$switch: expected a broken rule (exit 1), got $code" >&2
    exit 1
  fi
  if ! grep -q "$rule: broken" "$out/negative/$switch.log"; then
    cat "$out/negative/$switch.log"
    echo "$switch: expected $rule broken" >&2
    exit 1
  fi
  sed -n '1,2p' "$out/negative/$switch.log"
done

check() {
  local command=$1 model=$2 expect=$3 outcome=$4 code=0
  "$spock" "$command" "${5:-Feed.spock}" --model "$model" --no-cache --ignore-expect --json > "$out/$model.json" || code=$?
  if [ "$code" -ne "$expect" ]; then
    cat "$out/$model.json"
    echo "$model: expected exit $expect, got $code" >&2
    exit 1
  fi
  python3 - "$out/$model.json" "$model" "$outcome" <<'PY'
import json, sys
path, model, expected = sys.argv[1:]
result = json.loads(open(path).read().splitlines()[-1])
outcome = result["outcome"]
name = outcome.get("name", outcome["kind"])
if result.get("unchecked") or name != expected:
    sys.exit(f"{model}: wanted {expected}, got {result}")
if expected == "proved" and not (0 < result.get("proved") == result.get("obligations")):
    sys.exit(f"{model}: missing proof obligations: {result}")
print(model, outcome, result.get("distinct", result.get("proved")))
PY
}

check check fixed 0 ok
for pair in skip:State::noInference recheck:State::rechecked fence:State::fresh \
            persist:State::oneDispatch terminal:State::terminalReceipt \
            expire:State::noLateEffect clear:State::wakeArmed; do
  model=${pair%%:*}
  rule=${pair#*:}
  check check "$model" 12 "$rule"
done
check prove safety 0 proved

access() {
  python3 "$chart" run Access.tla --require-rule NoLeak --require-rule CurrentGrant --require-rule OwnerConfirmed --config "$1"
}
access Access.cfg
check check access 0 ok Access.spock
for pair in Scope:NoLeak Grant:CurrentGrant Confirm:OwnerConfirmed; do
  switch=${pair%%:*}
  rule=${pair#*:}
  sed "s/$switch = TRUE/$switch = FALSE/" Access.cfg > "$out/negative/$switch.cfg"
  code=0
  access "$out/negative/$switch.cfg" > "$out/negative/$switch.log" 2>&1 || code=$?
  if [ "$code" -ne 1 ] || ! grep -q "$rule: broken" "$out/negative/$switch.log"; then
    cat "$out/negative/$switch.log"
    exit 1
  fi
  sed -n '1,2p' "$out/negative/$switch.log"
done
check check scope 12 Access::noLeak Access.spock
check check grant 12 Access::currentGrant Access.spock
check check confirm 12 Access::ownerConfirmed Access.spock
check prove accessSafety 0 proved Access.spock

node --experimental-strip-types --no-warnings conform.ts "$traces"
for name in watch refresh review stale recheckfail apply applyedit restart restartcheck \
            unconfirmed abortstale failpause timeout timeout-eval; do
  printf '%s ' "$name"
  python3 "$chart" conform "$traces/$name.jsonl" Feed.tla --config Feed.cfg
done
echo "formal/feed: all checks passed; chart $out/chart.checked.viz"
