#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
out=../../work/formal/crew
mkdir -p "$out"
chart="${TLA_CHART:-$HOME/.codex/skills/invariants/scripts/tla_chart.py}"
spock="${SPOCK:-$(python3 "$chart" engine --spock)}"
run() {
  python3 "$chart" run Review.tla --config "$1" --require-rule Screened --require-rule Explicit --require-rule Once "${@:2}"
}
run Review.before.cfg --fix Review.cfg --viz chart.viz -o "$out/chart.checked.viz" | tee "$out/before.log"
grep -q 'Screened: broken' "$out/before.log"
grep -q 'Explicit: broken' "$out/before.log"
code=0
run Review.double.cfg > "$out/double.log" || code=$?
test "$code" = 1
grep 'Once: broken' "$out/double.log"
check() {
  local command=$1 model=$2 expected=$3 code=0
  "$spock" "$command" Review.spock --model "$model" --ignore-expect --json > "$out/$model.json" || code=$?
  test "$code" = "$expected"
  python3 - "$out/$model.json" "$model" "$4" <<'PY'
import json, sys
path, model, expected = sys.argv[1:]
result = json.loads(open(path).readlines()[-1])
outcome = result["outcome"]
if result["unchecked"] or outcome.get("name", outcome["kind"]) != expected:
    sys.exit(str(result))
print(model, outcome, result.get("distinct", result.get("proved")))
PY
}
check check direct 12 State::screened
check check message 12 State::explicit
check check double 12 State::once
check check fixed 0 ok
check prove safety 0 proved
