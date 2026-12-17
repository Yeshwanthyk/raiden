#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
out=../../work/formal/box
mkdir -p "$out"
chart="${TLA_CHART:-$HOME/.codex/skills/invariants/scripts/tla_chart.py}"
spock="${SPOCK:-$(python3 "$chart" engine --spock)}"
run() {
  python3 "$chart" run Wake.tla --require-rule Probed --require-rule Owned --require-rule Shared --require-rule Protected --require-rule Settles "$@"
}
run --config Early.cfg --fix Wake.cfg --viz chart.viz -o "$out/chart.checked.viz" | tee "$out/check.log"
grep -q 'Probed: broken' "$out/check.log"
for case in Own:Owned Join:Shared Busy:Protected Settle:Settles; do
  switch=${case%:*}
  rule=${case#*:}
  sed "s/$switch = TRUE/$switch = FALSE/" Wake.cfg > "$out/$switch.cfg"
  code=0
  run --config "$out/$switch.cfg" > "$out/$switch.log" || code=$?
  test "$code" = 1
  grep "$rule: broken" "$out/$switch.log"
done
check() {
  local command=$1 model=$2 code=0
  "$spock" "$command" Wake.spock --model "$model" --ignore-expect --json > "$out/$model.json" || code=$?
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
check check early 12 State::probed
check check stale 12 State::owned
check check double 12 State::shared
check check idle 12 State::protected
check check fixed 0 ok
check prove safety 0 proved
