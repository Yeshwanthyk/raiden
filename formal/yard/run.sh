#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
out=../../work/formal/yard
mkdir -p "$out"
chart="${TLA_CHART:-$PWD/../feed/tla_chart.py}"
spock="${SPOCK:-$("$chart" engine --spock)}"
rules=(--require-rule Owned --require-rule Private --require-rule Spared --require-rule Told --require-rule Ends)
"$chart" run Yard.tla --config Yard.before.cfg --fix Yard.cfg "${rules[@]}" \
  --viz chart.viz -o "$out/chart.checked.viz" | tee "$out/before.log"
grep -q 'Owned: broken' "$out/before.log"
breaks() {
  local code=0
  "$chart" run Yard.tla --config "Yard.$1.cfg" "${rules[@]}" > "$out/$1.log" || code=$?
  test "$code" = 1
  grep "$2: broken" "$out/$1.log"
}
breaks slow Owned
breaks disk Private
breaks blind Spared
breaks silent Told
breaks frozen Ends
check() {
  local command=$1 model=$2 expected=$3 code=0
  "$spock" "$command" Yard.spock --model "$model" --ignore-expect --json > "$out/Yard.$model.json" || code=$?
  test "$code" = "$expected"
  python3 - "$out/Yard.$model.json" "$model" "$4" <<'PY'
import json, sys
path, model, expected = sys.argv[1:]
result = json.loads(open(path).readlines()[-1])
outcome = result["outcome"]
if result["unchecked"] or outcome.get("name", outcome["kind"]) != expected:
    sys.exit(str(result))
print(model, outcome, result.get("distinct", result.get("proved")))
PY
}
check check early 12 State::owned
check check slow 12 State::owned
check check disk 12 State::private
check check blind 12 State::spared
check check silent 12 State::told
check check fixed 0 ok
check prove safety 0 proved
