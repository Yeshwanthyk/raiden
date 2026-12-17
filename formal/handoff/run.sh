#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
out=../../work/formal/handoff
mkdir -p "$out"
chart="${TLA_CHART:-$HOME/.codex/skills/invariants/scripts/tla_chart.py}"
spock="${SPOCK:-$(python3 "$chart" engine --spock)}"
rules=(Stable Direct Current Once Available Bounded)
run() {
  python3 "$chart" run Handoff.tla --config "$1" --require-rule Stable --require-rule Direct --require-rule Current --require-rule Once --require-rule Available --require-rule Bounded --require-rule Returns "${@:2}"
}
run Handoff.before.cfg --fix Handoff.cfg --viz chart.viz -o "$out/chart.checked.viz" | tee "$out/check.log"
for rule in "${rules[@]}"; do
  grep -q "$rule: broken" "$out/check.log"
done
code=0
run Handoff.lost.cfg > "$out/lost.log" || code=$?
test "$code" = 1
grep 'Returns: broken' "$out/lost.log"
check() {
  local command=$1 model=$2 code=0
  "$spock" "$command" Handoff.spock --model "$model" --ignore-expect --no-cache --json > "$out/$model.json" || code=$?
  test "$code" = "$3"
  python3 - "$out/$model.json" "$model" "$4" <<'PY'
import json, sys
path, model, expected = sys.argv[1:]
result = json.loads(open(path).readlines()[-1])
outcome = result["outcome"]
if result["unchecked"] or outcome.get("name", outcome["kind"]) != expected:
    sys.exit(str(result))
if expected == "proved" and not (0 < result["proved"] == result["obligations"]):
    sys.exit("Missing proof obligations")
print(model, outcome, result.get("distinct", result.get("proved")))
PY
}
check check repeated 12 State::bounded
check check replay 12 State::stable
check check mixed 12 State::direct
check check stale 12 State::current
check check duplicate 12 State::once
check check blocking 12 State::available
check check fixed 0 ok
check prove safety 0 proved
