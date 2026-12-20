#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
root="$(cd ../.. && pwd)"
chart="${TLA_CHART:-$root/formal/feed/tla_chart.py}"
out="$root/work/formal-automation"
mkdir -p "$out/negative"

rules=(
  ExplicitDisposition
  FrozenVersionAttribution
  NoBeyondFrozenInputs
  RecordedEvidence
  QuietAfterDelivery
)
run() {
  local args=()
  for rule in "${rules[@]}"; do args+=(--require-rule "$rule"); done
  python3 "$chart" run Evidence.tla --timeout 60 "${args[@]}" --config "$1"
}

run Evidence.cfg | tee "$out/evidence.log"
grep -q '^  deadlock: holds' "$out/evidence.log"
for rule in "${rules[@]}"; do
  grep -q "^  $rule: holds" "$out/evidence.log"
done

for control in \
  "Version:FrozenVersionAttribution RecordedEvidence ExplicitDisposition QuietAfterDelivery" \
  "Inputs:NoBeyondFrozenInputs"; do
  switch=${control%%:*}
  expected=${control#*:}
  cfg="Evidence${switch}.cfg"
  log="$out/negative/Evidence${switch}.log"
  code=0
  run "$cfg" > "$log" 2>&1 || code=$?
  if [ "$code" -ne 1 ] || grep -q ': not checked' "$log"; then
    cat "$log"
    echo "$cfg: expected broken rules (exit 1) with every rule checked, got exit $code" >&2
    exit 1
  fi
  for rule in $expected; do
    if ! grep -q "^  $rule: broken" "$log"; then
      cat "$log"
      echo "$cfg: expected $rule broken" >&2
      exit 1
    fi
  done
  printf '%s off:\n' "$switch"
  grep -E '^  [A-Za-z]+: broken' "$log"
done

echo "formal/automation: evidence checks passed; logs in $out"
