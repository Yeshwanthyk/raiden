#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
out=../../work/formal/crew
mkdir -p "$out"
chart="${TLA_CHART:-$PWD/../feed/tla_chart.py}"
spock="${SPOCK:-$("$chart" engine --spock)}"
run() {
  "$chart" run Review.tla --config "$1" --require-rule Screened --require-rule Explicit --require-rule Once "${@:2}"
}
run Review.before.cfg --fix Review.cfg --viz chart.viz -o "$out/chart.checked.viz" | tee "$out/before.log"
grep -q 'Screened: broken' "$out/before.log"
grep -q 'Explicit: broken' "$out/before.log"
code=0
run Review.double.cfg > "$out/double.log" || code=$?
test "$code" = 1
grep 'Once: broken' "$out/double.log"
spec=Review
check() {
  local command=$1 model=$2 expected=$3 code=0
  "$spock" "$command" "$spec.spock" --model "$model" --ignore-expect --json > "$out/$spec.$model.json" || code=$?
  test "$code" = "$expected"
  python3 - "$out/$spec.$model.json" "$model" "$4" <<'PY'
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

holds() {
  local file=$1 config=$2
  shift 2
  "$chart" run "$file.tla" --config "$file.$config.cfg" "${rules[@]}" "$@"
}
breaks() {
  local code=0
  holds "$spec" "$1" > "$out/$spec.$1.log" || code=$?
  test "$code" = 1
  grep "$2: broken" "$out/$spec.$1.log"
}

spec=Brief
rules=(--require-rule Current --require-rule Same --require-rule Based)
holds Brief before --fix Brief.cfg --viz brief.viz -o "$out/brief.checked.viz" | tee "$out/Brief.before.log"
grep -q 'Current: broken' "$out/Brief.before.log"
breaks retry Same
breaks main Based
check check stale 12 State::current
check check retry 12 State::same_words
check check fallback 12 State::based
check check fixed 0 ok
check prove safety 0 proved

spec=Pulls
rules=(--require-rule Kept --require-rule Woken)
holds Pulls before --fix Pulls.cfg --viz pulls.viz -o "$out/pulls.checked.viz" | tee "$out/Pulls.before.log"
grep -q 'Kept: broken' "$out/Pulls.before.log"
breaks double Woken
check check lost 12 State::kept
check check twice 12 State::woken
check check fixed 0 ok
check prove safety 0 proved
