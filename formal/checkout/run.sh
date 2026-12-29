#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
out=../../work/formal/checkout
mkdir -p "$out"
chart="${TLA_CHART:-$HOME/.codex/skills/invariants/scripts/tla-chart}"
spock="${SPOCK:-$("$chart" engine --spock)}"
rules=()
for rule in Instructed Whole Shared Rest Spared Withdrawn Settles; do
  rules+=(--require-rule "$rule")
done
run() {
  "$chart" run Start.tla "${rules[@]}" "$@"
}
run --config Before.cfg --fix Start.cfg --viz chart.viz -o "$out/chart.checked.viz" | tee "$out/check.log"
grep -q 'Instructed: broken' "$out/check.log"
for case in Fresh:Whole Join:Shared Own:Rest Order:Spared Remember:Withdrawn Settle:Settles; do
  switch=${case%:*}
  rule=${case#*:}
  sed "s/$switch = TRUE/$switch = FALSE/" Start.cfg > "$out/$switch.cfg"
  code=0
  run --config "$out/$switch.cfg" > "$out/$switch.log" || code=$?
  test "$code" = 1
  grep "$rule: broken" "$out/$switch.log"
done
rules=(--require-rule Readable --require-rule History --require-rule Starts)
fetch() {
  "$chart" run Fetch.tla "${rules[@]}" "$@"
}
fetch --config Shallow.cfg --fix Fetch.cfg --viz fetch.viz -o "$out/fetch.checked.viz" | tee "$out/fetch.log"
grep -q 'History: broken' "$out/fetch.log"
for case in Last:Readable Lazy:Starts; do
  switch=${case%:*}
  rule=${case#*:}
  sed "s/$switch = TRUE/$switch = FALSE/" Fetch.cfg > "$out/$switch.cfg"
  code=0
  fetch --config "$out/$switch.cfg" > "$out/$switch.log" || code=$?
  test "$code" = 1
  grep "$rule: broken" "$out/$switch.log"
done
check() {
  local command=$1 model=$2 file=${5:-Start} code=0
  "$spock" "$command" "$file.spock" --model "$model" --ignore-expect --json > "$out/$model.json" || code=$?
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
check check unknown 12 State::instructed
check check stale 12 State::seen
check check double 12 State::shared
check check late 12 State::rest
check check overlap 12 State::spared
check check forgot 12 State::withdrawn
check check fixed 0 ok
check prove safety 0 proved
check check half 12 Fetch::readable Fetch
check check shallow 12 Fetch::history Fetch
check check stuck 11 deadlock Fetch
check check joined 0 ok Fetch
check prove fetched 0 proved Fetch
