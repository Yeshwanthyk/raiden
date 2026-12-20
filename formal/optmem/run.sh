#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
chart=../feed/tla_chart.py
out=../../work/optmem
mkdir -p "$out"
check() {
  python3 "$chart" run Memory.tla --config "$1" --require-rule Fresh --require-rule NoDerived --require-rule AtMostOnce --require-rule Independent
}
check Memory.cfg
for pair in Fence:Fresh Clear:NoDerived Once:AtMostOnce Gate:Independent; do
  guard=${pair%:*}
  rule=${pair#*:}
  sed "s/$guard = TRUE/$guard = FALSE/" Memory.cfg > "$out/$guard.cfg"
  code=0
  check "$out/$guard.cfg" > "$out/$guard.log" 2>&1 || code=$?
  test "$code" = 1 && grep "$rule: broken" "$out/$guard.log" || { cat "$out/$guard.log"; exit 1; }
done
spock=$(python3 "$chart" engine --spock)
"$spock" check Memory.spock > "$out/spock.log" 2>&1
grep '^ok ' "$out/spock.log"
if [[ ${1:-} == --sessions ]]; then
  rm -f "$out/home.jsonl"
  (cd ../.. && bash scripts/verify-optmem.sh --sessions)
  python3 "$chart" conform "$out/home.jsonl" Memory.tla --config Memory.cfg
fi
